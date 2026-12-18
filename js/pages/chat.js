/**
 * chat.js — 私聊页（对齐 ChatScreen.kt）
 * 功能：消息收发(WS实时)、图片/视频/语音、撤回、阅后销毁、发送防抖、长URL断行、头像不挤压。
 *
 * 历史踩坑防护（务必保留）：
 * - 发送防抖：点击立即取走文本并清空，发送中禁用按钮，失败恢复原文。
 * - 头像固定占位：msg-body 用 flex:1 min-width:0，长文本不挤走头像。
 * - 昵称行 maxLines=1 省略号；时间不换行。
 * - 阅后销毁：本地定时器 + destroyed-ids 权威同步兜底。
 */
import { h, avatar, clear, toast, header, timePart, fullTime, wrapLongWords, actionSheet, confirmBox } from '../ui.js';
import { api, unit, silent } from '../api.js';
import { Session } from '../config.js';
import { chatSocket } from '../ws.js';
import { router } from '../router.js';
import { store, DestroyMode } from '../store.js';
import { compressImage, prepareVideo, uploadMedia, VoiceRecorder, openMediaViewer } from '../media.js';
import { refreshBaseData } from './login.js';

export function renderChat(params = {}) {
  const peer = params.peer || { userNo: '', nickname: '聊天', avatarUrl: '' };
  const page = h('div', { class: 'page chat-page' });
  const myId = Number((Session.user || {}).id || 0);
  let messages = [];
  let destroyedIds = new Set();
  let destroyTimers = new Map();
  let voiceMode = false;
  let sending = false;
  let destroyMode = DestroyMode.isOn('p', peer.userNo);
  const DESTROY_TTL = 60; // 私聊 60 秒，与安卓 DestroyedStore.DESTROY_MS 一致
  const recorder = new VoiceRecorder();
  let holding = false;

  const msgList = h('div', { class: 'msg-list' });
  const inputBar = h('div', { class: 'input-bar' });
  let textArea, voiceBox, sendBtn;

  page.appendChild(header(peer.nickname || '聊天', () => router.pop(),
    h('button', { class: 'icon-btn', style: { fontSize: '18px' }, onclick: showChatMenu }, '···')
  ));
  page.appendChild(msgList);
  // 历史 BUG：inputBar 创建后从未挂载到页面，导致聊天页没有任何输入/发送/语音/图片功能。
  page.appendChild(inputBar);

  function typeLabel(t) { return ({ IMAGE: '图片', VIDEO: '视频', VOICE: '语音', STICKER: '表情' })[t] || '消息'; }

  /** 渲染单条消息（头像 + 气泡，头像是固定占位不被挤压） */
  function buildMsg(msg) {
    const mine = msg.mine || Number(msg.senderId) === myId;
    const row = h('div', { class: 'msg-row' + (mine ? ' mine' : '') });
    const av = avatar(mine ? (Session.user || {}).avatarUrl : peer.avatarUrl, mine ? (Session.user || {}).nickname : peer.nickname, 40);
    const body = h('div', { class: 'msg-body', style: { flex: '1', minWidth: '0', maxWidth: '72%' } });

    // 昵称行 + 时间：昵称 maxLines=1 省略，时间不换行
    const nameLine = h('div', { style: { display: 'flex', alignItems: 'center', gap: '6px', maxWidth: '100%' } },
      h('span', { class: 'msg-name', style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
        mine ? ((Session.user || {}).nickname || '我') : (msg.senderNo || peer.nickname || '用户')),
      h('span', { class: 'msg-time', style: { flexShrink: '0' } }, timePart(msg.createdAt))
    );
    if (mine || true) body.appendChild(nameLine);

    const bubble = h('div', { class: 'bubble' });
    const type = (msg.type || 'TEXT').toUpperCase();
    if (type === 'TEXT') {
      bubble.appendChild(h('span', {}, wrapLongWords(msg.content || '')));
    } else if (type === 'IMAGE') {
      bubble.classList.add('media');
      const img = h('img', { src: api.fileUrl(msg.mediaUrl || msg.fileName), alt: '图片', loading: 'lazy' });
      img.onclick = () => openMediaViewer({ type: 'IMAGE', name: msg.mediaUrl || msg.fileName }, api);
      bubble.appendChild(img);
    } else if (type === 'VIDEO') {
      bubble.classList.add('media');
      const v = h('video', { src: api.fileUrl(msg.mediaUrl || msg.fileName), controls: true, playsinline: true });
      bubble.appendChild(v);
    } else if (type === 'VOICE') {
      bubble.classList.add('voice');
      const sec = Math.max(1, Math.round((Number(msg.durationMs) || 0) / 1000));
      bubble.appendChild(h('span', { style: { fontSize: '20px' } }, '▶'), h('span', {}, ' ' + sec + '″ 语音'));
      bubble.onclick = () => { const a = new Audio(api.fileUrl(msg.mediaUrl || msg.fileName)); a.play().catch(() => toast('播放失败')); };
    } else if (type === 'STICKER') {
      // 对齐安卓：贴纸以大号 emoji 展示消息内容（content 存的是 emoji 本身）
      bubble.appendChild(h('span', { style: { fontSize: '40px', lineHeight: '1.2' } }, msg.content || '表情'));
    } else {
      bubble.appendChild(h('span', {}, '[' + typeLabel(type) + ']'));
    }

    // 长按自己的消息 -> 撤回
    let longTimer = null;
    bubble.addEventListener('touchstart', () => { if (mine) longTimer = setTimeout(() => onRecall(msg), 650); }, { passive: true });
    const cancelLong = () => { if (longTimer) { clearTimeout(longTimer); longTimer = null; } };
    bubble.addEventListener('touchend', cancelLong);
    bubble.addEventListener('touchmove', cancelLong);
    bubble.addEventListener('contextmenu', e => { if (mine) { e.preventDefault(); onRecall(msg); } });

    body.appendChild(bubble);
    row.appendChild(av); row.appendChild(body);
    return row;
  }

  /** 进入聊天页默认停在最新消息：真正滚动的是 #app，.msg-list 高度随内容撑开并不滚动 */
  function scrollChatToBottom() {
    const doScroll = () => {
      const app = document.getElementById('app');
      if (app) app.scrollTop = app.scrollHeight;
      msgList.scrollTop = msgList.scrollHeight;
    };
    requestAnimationFrame(() => requestAnimationFrame(doScroll));
  }

  function drawList() {
    clear(msgList);
    const visible = messages.filter(m => !destroyedIds.has(Number(m.id)));
    if (!visible.length) { msgList.appendChild(h('div', { class: 'empty-state' }, '打个招呼吧～')); scrollChatToBottom(); return; }
    visible.forEach(m => msgList.appendChild(buildMsg(m)));
    scrollChatToBottom();
  }

  async function onRecall(msg) {
    const okConfirm = await confirmBox('撤回消息', '确定撤回这条消息？撤回后双方都看不到。');
    if (!okConfirm) return;
    const ok = await unit(() => api.recallMessage({ messageId: Number(msg.id) }));
    if (ok) { destroyedIds.add(Number(msg.id)); drawList(); toast('已撤回'); }
    else toast('撤回失败（仅可撤回自己发送的消息）');
  }

  /** 阅后销毁本地兜底：服务端到点会广播 destroy，本地定时器仅防止 WS 偶发丢失。 */
  function scheduleLocalDestroy(msg) {
    if (!msg) return;
    const id = Number(msg.id);
    if (!id || destroyedIds.has(id)) return;
    // 只处理开启开关后产生、且尚未过期的消息，避免误伤历史
    if (!DestroyMode.isAfterStart(msg.createdAt, DestroyMode.since('p', peer.userNo))) return;
    if (destroyTimers.has(id)) return;
    const age = msg.createdAt ? (Date.now() - (typeof msg.createdAt === 'number' ? msg.createdAt : Date.parse(String(msg.createdAt).replace(' ', 'T')))) : 0;
    const delay = Math.max(1000, DESTROY_TTL * 1000 - (isFinite(age) ? age : 0) + 800);
    destroyTimers.set(id, setTimeout(() => {
      destroyedIds.add(id); destroyTimers.delete(id); drawList();
    }, delay));
  }

  /** 发送成功后登记销毁：服务端权威调度 + 本地兜底 */
  function afterSentRegisterDestroy(sent) {
    if (!destroyMode || !sent) return;
    const id = Number(sent.id);
    if (!id) return;
    // 服务端权威定时（不影响好友/麻将规则，仅登记销毁时间）
    unit(() => api.scheduleDestroy({ messageId: id, ttlSeconds: DESTROY_TTL }));
    scheduleLocalDestroy(sent);
  }

  async function loadHistory() {
    const [list, ids] = await Promise.all([
      silent(() => api.history(peer.userNo)) || [],
      silent(() => api.destroyedIds(peer.userNo)) || []
    ]);
    messages = Array.isArray(list) ? list : [];
    destroyedIds = new Set((ids || []).map(Number));
    // 过滤早于 mediaClearedAt 的媒体（简化：内容保留，媒体 URL 由 fileUrl 返回，本地不缓存）
    messages.forEach(scheduleLocalDestroy);
    drawList();
    store.markUnreadRead('p:' + String(peer.userNo || '').trim().toLowerCase());
    await unit(() => api.markRead({ convKey: 'p:' + String(peer.userNo || '').trim().toLowerCase() }));
    refreshBaseData();
  }

  function buildInputBar() {
    clear(inputBar);
    textArea = h('textarea', { rows: 1, placeholder: '说点什么…', maxlength: '2000' });
    voiceBox = h('div', { class: 'voice-box' }, '按住 说话');
    sendBtn = h('button', { class: 'icon-btn', style: { fontSize: '22px' } }, '➤');

    const micBtn = h('button', { class: 'icon-btn', onclick: () => { voiceMode = !voiceMode; buildInputBar(); toast(voiceMode ? '按住输入框说话，松手发送' : '已切回文字输入'); } }, voiceMode ? '⌨' : '🎤');
    const emojiBtn = h('button', { class: 'icon-btn', onclick: () => insertSticker(), }, '😊');
    const imgBtn = h('button', { class: 'icon-btn', onclick: () => fileInput.click() }, '🖼');
    const vidBtn = h('button', { class: 'icon-btn', onclick: () => videoInput.click() }, '🎬');
    const fileInput = h('input', { type: 'file', accept: 'image/*', style: { display: 'none' } });
    const videoInput = h('input', { type: 'file', accept: 'video/*', style: { display: 'none' } });
    fileInput.addEventListener('change', () => { const f = fileInput.files[0]; if (f) sendMediaFile(f, 'IMAGE'); fileInput.value = ''; });
    videoInput.addEventListener('change', () => { const f = videoInput.files[0]; if (f) sendMediaFile(f, 'VIDEO'); videoInput.value = ''; });

    sendBtn.addEventListener('click', doSend);
    textArea.addEventListener('input', autoGrow);
    textArea.addEventListener('keydown', e => {
      // 多行输入：Enter 换行，符合 Android 版设计（不改）
    });

    if (voiceMode) {
      inputBar.appendChild(micBtn);
      bindVoice(voiceBox);
      inputBar.appendChild(voiceBox);
      inputBar.appendChild(emojiBtn); inputBar.appendChild(imgBtn); inputBar.appendChild(vidBtn);
    } else {
      inputBar.appendChild(micBtn);
      inputBar.appendChild(textArea);
      inputBar.appendChild(emojiBtn); inputBar.appendChild(imgBtn); inputBar.appendChild(vidBtn);
      inputBar.appendChild(sendBtn);
      autoGrow();
    }
  }

  function autoGrow() {
    if (!textArea) return;
    textArea.style.height = 'auto';
    textArea.style.height = Math.min(140, Math.max(44, textArea.scrollHeight)) + 'px';
  }

  function insertSticker() {
    const stickers = ['😀', '🥰', '😍', '😂', '👍', '🎉', '❤️', '🌹', '🙈', '🍀'];
    const pick = stickers[Math.floor(Math.random() * stickers.length)];
    textArea.value += pick; autoGrow(); textArea.focus();
  }

  async function doSend() {
    if (sending) return;
    const content = textArea.value.trim();
    if (!content) return;
    sending = true;
    sendBtn.disabled = true;
    const toSend = content;
    textArea.value = ''; autoGrow(); // 立即清空，防重复
    try {
      const body = { receiverNo: peer.userNo, type: 'TEXT', content: toSend };
      if (destroyMode) body.destroyTtlSeconds = DESTROY_TTL;
      const sent = await api.send(body);
      if (sent && !messages.some(m => Number(m.id) === Number(sent.id))) messages.push(sent);
      afterSentRegisterDestroy(sent);
      drawList();
    } catch (e) {
      textArea.value = toSend; autoGrow(); // 失败恢复原文
      toast(e.message || '发送失败');
    } finally { sending = false; if (sendBtn) sendBtn.disabled = false; }
  }

  async function sendMediaFile(file, type) {
    try {
      toast('处理中…');
      let blob = file;
      if (type === 'IMAGE') blob = await compressImage(file);
      else blob = await prepareVideo(file);
      const info = await uploadMedia(api, blob, file.name || ('m.' + (type === 'IMAGE' ? 'jpg' : 'mp4')), type);
      const body = { receiverNo: peer.userNo, type, ...info };
      if (destroyMode) body.destroyTtlSeconds = DESTROY_TTL;
      const sent = await api.send(body);
      if (sent) { messages.push(sent); afterSentRegisterDestroy(sent); drawList(); }
    } catch (e) { toast(e.message || '发送失败'); }
  }

  function bindVoice(box) {
    const cancelLong = () => { holding = false; };
    box.addEventListener('touchstart', async e => {
      e.preventDefault(); holding = true; box.classList.add('recording'); box.textContent = '松开发送…';
      try { await recorder.start(); } catch (err) { toast(err.message); holding = false; box.classList.remove('recording'); box.textContent = '按住 说话'; }
    }, { passive: false });
    const finish = async () => {
      if (!holding) return; holding = false;
      box.classList.remove('recording'); box.textContent = '按住 说话';
      const res = await recorder.stop();
      if (!res) return;
      try {
        const info = await uploadMedia(api, res.blob, 'voice.' + res.ext, 'VOICE');
        info.durationMs = res.durationMs;
        const body = { receiverNo: peer.userNo, type: 'VOICE', ...info };
        if (destroyMode) body.destroyTtlSeconds = DESTROY_TTL;
        const sent = await api.send(body);
        if (sent) { messages.push(sent); afterSentRegisterDestroy(sent); drawList(); }
      } catch (e) { toast(e.message || '发送失败'); }
    };
    box.addEventListener('touchend', e => { e.preventDefault(); finish(); });
    box.addEventListener('touchcancel', () => { holding = false; recorder.cancel(); box.classList.remove('recording'); box.textContent = '按住 说话'; });
  }

  async function showChatMenu() {
    const choice = await actionSheet('聊天设置', [
      { label: destroyMode ? '🔒 关闭阅后销毁' : '🔓 开启阅后销毁（60秒）', value: 'destroy' },
      { label: store.get('conversations').some(c => c.peerNo === peer.userNo && c.pinned) ? '取消置顶' : '置顶会话', value: 'pin' },
      { label: '语音通话', value: 'voice' },
      { label: '视频通话', value: 'video' },
      { label: '清除聊天记录', value: 'clear', danger: true }
    ]);
    if (choice === 'destroy') {
      destroyMode = !destroyMode;
      DestroyMode.set('p', peer.userNo, destroyMode);
      if (destroyMode) DestroyMode.since('p', peer.userNo); // 记录开启时刻，只隐藏之后的消息
      toast(destroyMode ? '阅后销毁已开启：新消息 60 秒后双方自动消失' : '阅后销毁已关闭');
    } else if (choice === 'pin') {
      const conv = store.get('conversations').find(c => c.peerNo === peer.userNo);
      const pinned = !(conv && conv.pinned);
      if (await unit(() => api.pinConversation({ peerNo: peer.userNo, pinned }))) { toast(pinned ? '已置顶' : '已取消置顶'); refreshBaseData(); }
    } else if (choice === 'voice' || choice === 'video') {
      router.navigate('call', { peer, video: choice === 'video', outgoing: true });
    } else if (choice === 'clear') {
      if (await confirmBox('清除聊天记录', '只清除你这边，对方不受影响。')) {
        if (await unit(() => api.clearConversation({ peerNo: peer.userNo }))) { messages = []; drawList(); toast('已清除'); refreshBaseData(); }
      }
    }
  }

  // ===== WS 实时订阅 =====
  const offIncoming = v => {
    if (!v) return;
    // 只接收与当前 peer 相关的消息
    const related = v.receiverNo === peer.userNo || v.senderNo === peer.userNo || (v.groupId && v.groupId > 0);
    if (!related || v.groupId) return;
    messages = messages.filter(m => Number(m.id) !== Number(v.id));
    messages.push(v);
    // 收到开启销毁期间的新消息也启动本地兜底计时（服务端同样会广播 destroy）
    if (destroyMode) scheduleLocalDestroy(v);
    drawList();
    store.markUnreadRead('p:' + String(peer.userNo || '').trim().toLowerCase());
    unit(() => api.markRead({ convKey: 'p:' + String(peer.userNo || '').trim().toLowerCase() }));
    refreshBaseData();
  };
  const offDestroyed = id => { if (destroyedIds.has(Number(id))) return; destroyedIds.add(Number(id)); drawList(); };
  chatSocket.on('incoming', offIncoming);
  chatSocket.on('destroyed', offDestroyed);

  buildInputBar();
  loadHistory();

  page._cleanup = () => {
    const subs = chatSocket.subs;
    subs.incoming = subs.incoming.filter(fn => fn !== offIncoming);
    subs.destroyed = subs.destroyed.filter(fn => fn !== offDestroyed);
    destroyTimers.forEach(t => clearTimeout(t)); destroyTimers.clear();
    recorder.cancel();
  };
  return page;
}
