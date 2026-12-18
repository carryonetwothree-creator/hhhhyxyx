/**
 * group.js — 群聊模块（对齐 GroupScreens.kt）
 * 群列表 + 群聊页 + 创建群 + 群管理（改名/成员/禁言/退出/解散）。
 * 复用私聊的消息渲染防护：头像固定、长串断行、发送防抖、撤回。
 */
import { h, avatar, clear, toast, header, timePart, wrapLongWords, actionSheet, confirmBox, promptBox, empty } from '../ui.js';
import { api, unit, silent } from '../api.js';
import { Session } from '../config.js';
import { chatSocket } from '../ws.js';
import { router } from '../router.js';
import { store, DestroyMode } from '../store.js';
import { compressImage, prepareVideo, uploadMedia, VoiceRecorder, openMediaViewer } from '../media.js';
import { refreshBaseData } from './login.js';

/** 群列表页 */
export function renderGroupList() {
  const page = h('div', { class: 'page' });
  async function draw() {
    clear(page);
    page.appendChild(header('群聊', () => router.pop(),
      h('button', { class: 'icon-btn', onclick: () => router.navigate('createGroup') }, '+')
    ));
    const body = h('div', { style: { flex: 1, overflowY: 'auto' } });
    page.appendChild(body);
    const groups = await silent(() => api.groups()) || [];
    if (!groups.length) { body.appendChild(empty('还没有群聊，点右上角创建')); return; }
    // 会话里的群未读
    const unread = store.get('unread') || {};
    groups.forEach(g => {
      const cnt = Number(unread['g:' + g.id] || 0);
      body.appendChild(h('div', { class: 'list-row', onclick: () => router.navigate('groupChat', { groupId: g.id, name: g.name }) },
        h('div', { class: 'avatar', style: { background: '#E3F7EF' } }, '👥'),
        h('div', { class: 'list-main' },
          h('div', { class: 'list-title' }, g.name),
          h('div', { class: 'list-sub' }, g.memberCount + ' 位成员' + (g.muted ? ' · 已免打扰' : ''))
        ),
        cnt > 0 ? h('span', { class: 'badge' }, cnt > 99 ? '99+' : String(cnt)) : null
      ));
    });
  }
  draw();
  return page;
}

/** 群聊页 */
export function renderGroupChat(params = {}) {
  const groupId = Number(params.groupId || 0);
  const groupName = params.name || '群聊';
  const page = h('div', { class: 'page chat-page' });
  const myId = Number((Session.user || {}).id || 0);
  let messages = [], destroyedIds = new Set();
  let voiceMode = false, sending = false, muted = false;
  let destroyMode = DestroyMode.isOn('g', groupId);
  const DESTROY_TTL = 30; // 群聊 30 秒，与安卓 DestroyedStore.GROUP_DESTROY_MS 一致
  const destroyTimers = new Map();
  const recorder = new VoiceRecorder();
  let holding = false;

  const msgList = h('div', { class: 'msg-list' });
  const inputBar = h('div', { class: 'input-bar' });
  let textArea, voiceBox, sendBtn;

  page.appendChild(header(groupName, () => router.pop(),
    h('button', { class: 'icon-btn', style: { fontSize: '18px' }, onclick: showGroupMenu }, '···')
  ));
  page.appendChild(msgList);
  page.appendChild(inputBar);

  function buildMsg(msg) {
    const mine = msg.mine || Number(msg.senderId) === myId;
    const row = h('div', { class: 'msg-row' + (mine ? ' mine' : '') });
    const av = avatar(null, msg.nickname || (mine ? (Session.user || {}).nickname : '成员'), 40);
    const body = h('div', { class: 'msg-body', style: { flex: '1', minWidth: '0', maxWidth: '72%' } });
    body.appendChild(h('div', { style: { display: 'flex', gap: '6px', maxWidth: '100%' } },
      h('span', { class: 'msg-name', style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, msg.nickname || (mine ? '我' : '成员')),
      h('span', { class: 'msg-time', style: { flexShrink: '0' } }, timePart(msg.createdAt))
    ));
    const bubble = h('div', { class: 'bubble' });
    const type = (msg.type || 'TEXT').toUpperCase();
    if (type === 'TEXT') bubble.appendChild(h('span', {}, wrapLongWords(msg.content || '')));
    else if (type === 'IMAGE') {
      bubble.classList.add('media');
      const img = h('img', { src: api.fileUrl(msg.mediaUrl || msg.fileName), loading: 'lazy' });
      img.onclick = () => openMediaViewer({ type: 'IMAGE', name: msg.mediaUrl || msg.fileName }, api);
      bubble.appendChild(img);
    } else if (type === 'VIDEO') {
      bubble.classList.add('media');
      bubble.appendChild(h('video', { src: api.fileUrl(msg.mediaUrl || msg.fileName), controls: true, playsinline: true }));
    } else if (type === 'VOICE') {
      bubble.classList.add('voice');
      const sec = Math.max(1, Math.round((Number(msg.durationMs) || 0) / 1000));
      bubble.appendChild(h('span', { style: { fontSize: '20px' } }, '▶'), h('span', {}, ' ' + sec + '″'));
      bubble.onclick = () => new Audio(api.fileUrl(msg.mediaUrl || msg.fileName)).play().catch(() => toast('播放失败'));
    } else if (type === 'STICKER') {
      // 对齐安卓：贴纸以大号 emoji 展示消息内容（content 存的是 emoji 本身）
      bubble.appendChild(h('span', { style: { fontSize: '40px', lineHeight: '1.2' } }, msg.content || '表情'));
    } else bubble.appendChild(h('span', {}, '[' + type + ']'));

    if (mine) {
      let t = null;
      bubble.addEventListener('touchstart', () => { t = setTimeout(() => onRecall(msg), 650); }, { passive: true });
      const c = () => { if (t) { clearTimeout(t); t = null; } };
      bubble.addEventListener('touchend', c); bubble.addEventListener('touchmove', c);
      bubble.addEventListener('contextmenu', e => { e.preventDefault(); onRecall(msg); });
    }
    body.appendChild(bubble);
    row.appendChild(av); row.appendChild(body);
    return row;
  }

  /** 与私聊一致：真正滚动的是 #app，必须同步滚它才能停在最新消息 */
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
    if (!visible.length) msgList.appendChild(h('div', { class: 'empty-state' }, '群里还没消息～'));
    visible.forEach(m => msgList.appendChild(buildMsg(m)));
    scrollChatToBottom();
  }

  async function onRecall(msg) {
    if (!await confirmBox('撤回消息', '撤回后全体成员都看不到。')) return;
    if (await unit(() => api.recallGroupMessage(groupId, { messageId: Number(msg.id) }))) {
      destroyedIds.add(Number(msg.id)); drawList(); toast('已撤回');
    } else toast('撤回失败');
  }

  /** 群消息阅后销毁本地兜底：服务端到点广播 destroy，本地定时器防 WS 偶发丢失 */
  function scheduleLocalDestroy(msg) {
    if (!msg) return;
    const id = Number(msg.id);
    if (!id || destroyedIds.has(id) || destroyTimers.has(id)) return;
    if (!DestroyMode.isAfterStart(msg.createdAt, DestroyMode.since('g', groupId))) return;
    const age = msg.createdAt ? (Date.now() - (typeof msg.createdAt === 'number' ? msg.createdAt : Date.parse(String(msg.createdAt).replace(' ', 'T')))) : 0;
    const delay = Math.max(1000, DESTROY_TTL * 1000 - (isFinite(age) ? age : 0) + 800);
    destroyTimers.set(id, setTimeout(() => {
      destroyedIds.add(id); destroyTimers.delete(id); drawList();
    }, delay));
  }

  function afterSentRegisterDestroy(sent) {
    if (!destroyMode || !sent) return;
    const id = Number(sent.id);
    if (!id) return;
    // 服务端权威定时（不改动任何麻将/游戏规则，仅登记消息销毁时间）
    unit(() => api.scheduleGroupDestroy(groupId, { messageId: id, ttlSeconds: DESTROY_TTL }));
    scheduleLocalDestroy(sent);
  }

  async function load() {
    const [list, ids, detail] = await Promise.all([
      silent(() => api.groupHistory(groupId)) || [],
      silent(() => api.groupDestroyedIds(groupId)) || [],
      silent(() => api.groupDetail(groupId))
    ]);
    messages = Array.isArray(list) ? list : [];
    destroyedIds = new Set((ids || []).map(Number));
    if (detail && detail.group) muted = !!detail.group.muted;
    if (destroyMode) messages.forEach(scheduleLocalDestroy);
    drawList();
    buildInputBar();
    store.markUnreadRead('g:' + groupId);
    await unit(() => api.markRead({ convKey: 'g:' + groupId }));
    refreshBaseData();
  }

  function buildInputBar() {
    clear(inputBar);
    textArea = h('textarea', { rows: 1, placeholder: muted ? '已被禁言' : '说点什么…', disabled: muted });
    textArea.disabled = muted;
    voiceBox = h('div', { class: 'voice-box' }, '按住 说话');
    sendBtn = h('button', { class: 'icon-btn', style: { fontSize: '22px' }, disabled: muted }, '➤');
    const micBtn = h('button', { class: 'icon-btn', disabled: muted, onclick: () => { voiceMode = !voiceMode; buildInputBar(); } }, voiceMode ? '⌨' : '🎤');
    const imgBtn = h('button', { class: 'icon-btn', disabled: muted, onclick: () => fi.click() }, '🖼');
    const vidBtn = h('button', { class: 'icon-btn', disabled: muted, onclick: () => vi.click() }, '🎬');
    const fi = h('input', { type: 'file', accept: 'image/*', style: { display: 'none' } });
    const vi = h('input', { type: 'file', accept: 'video/*', style: { display: 'none' } });
    fi.onchange = () => { if (fi.files[0]) sendMedia(fi.files[0], 'IMAGE'); fi.value = ''; };
    vi.onchange = () => { if (vi.files[0]) sendMedia(vi.files[0], 'VIDEO'); vi.value = ''; };
    sendBtn.onclick = doSend;
    textArea.oninput = autoGrow;

    if (voiceMode && !muted) {
      bindVoice(voiceBox);
      inputBar.append(micBtn, voiceBox, imgBtn, vidBtn);
    } else {
      inputBar.append(micBtn, textArea, imgBtn, vidBtn, sendBtn);
      autoGrow();
    }
  }
  function autoGrow() { if (textArea) { textArea.style.height = 'auto'; textArea.style.height = Math.min(140, Math.max(44, textArea.scrollHeight)) + 'px'; } }

  async function doSend() {
    if (sending || muted) return;
    const content = textArea.value.trim();
    if (!content) return;
    sending = true; sendBtn.disabled = true;
    const toSend = content; textArea.value = ''; autoGrow();
    try {
      const body = { groupId, type: 'TEXT', content: toSend };
      if (destroyMode) body.destroyTtlSeconds = DESTROY_TTL;
      const sent = await api.sendGroup(body);
      if (sent && !messages.some(m => Number(m.id) === Number(sent.id))) { messages.push(sent); afterSentRegisterDestroy(sent); drawList(); }
    } catch (e) { textArea.value = toSend; autoGrow(); toast(e.message || '发送失败'); }
    finally { sending = false; if (sendBtn) sendBtn.disabled = muted; }
  }

  async function sendMedia(file, type) {
    try {
      toast('处理中…');
      const blob = type === 'IMAGE' ? await compressImage(file) : await prepareVideo(file);
      const info = await uploadMedia(api, blob, file.name || 'm', type);
      const body = { groupId, type, ...info };
      if (destroyMode) body.destroyTtlSeconds = DESTROY_TTL;
      const sent = await api.sendGroup(body);
      if (sent) { messages.push(sent); afterSentRegisterDestroy(sent); drawList(); }
    } catch (e) { toast(e.message || '发送失败'); }
  }

  function bindVoice(box) {
    box.addEventListener('touchstart', async e => {
      e.preventDefault(); holding = true; box.classList.add('recording'); box.textContent = '松开发送…';
      try { await recorder.start(); } catch (err) { toast(err.message); holding = false; }
    }, { passive: false });
    box.addEventListener('touchend', async e => {
      e.preventDefault(); if (!holding) return; holding = false;
      box.classList.remove('recording'); box.textContent = '按住 说话';
      const res = await recorder.stop(); if (!res) return;
      try {
        const info = await uploadMedia(api, res.blob, 'voice.' + res.ext, 'VOICE');
        info.durationMs = res.durationMs;
        const body = { groupId, type: 'VOICE', ...info };
        if (destroyMode) body.destroyTtlSeconds = DESTROY_TTL;
        const sent = await api.sendGroup(body);
        if (sent) { messages.push(sent); afterSentRegisterDestroy(sent); drawList(); }
      } catch (e) { toast(e.message || '发送失败'); }
    });
  }

  async function showGroupMenu() {
    const choice = await actionSheet('群聊设置', [
      { label: destroyMode ? '🔒 关闭阅后销毁' : '🔓 开启阅后销毁（30秒）', value: 'destroy' },
      { label: '查看群资料', value: 'detail' },
      { label: '修改群名', value: 'rename' },
      { label: '添加成员', value: 'add' },
      { label: '退出群聊', value: 'quit', danger: true },
      { label: '解散群聊', value: 'dissolve', danger: true }
    ]);
    if (choice === 'destroy') {
      destroyMode = !destroyMode;
      DestroyMode.set('g', groupId, destroyMode);
      if (destroyMode) DestroyMode.since('g', groupId);
      toast(destroyMode ? '群阅后销毁已开启：新消息 30 秒后全体消失' : '群阅后销毁已关闭');
    } else if (choice === 'detail') router.navigate('groupDetail', { groupId, name: groupName });
    else if (choice === 'rename') {
      const name = await promptBox('修改群名', groupName);
      if (name && name.trim() && await unit(() => api.renameGroup(groupId, { name: name.trim() }))) { toast('已修改'); router.replace('groupChat', { groupId, name: name.trim() }); }
    } else if (choice === 'add') router.navigate('groupAddMember', { groupId });
    else if (choice === 'quit') {
      if (await confirmBox('退出群聊', '确定退出该群？')) {
        if (await unit(() => api.quitGroup(groupId))) { toast('已退出'); router.pop(); }
        else toast('群主需先解散群聊');
      }
    } else if (choice === 'dissolve') {
      if (await confirmBox('解散群聊', '解散后所有成员将无法进入，确定？')) {
        if (await unit(() => api.dissolveGroup(groupId))) { toast('已解散'); router.pop(); }
        else toast('仅群主可解散');
      }
    }
  }

  const offIncoming = v => {
    if (!v || Number(v.groupId) !== groupId) return;
    messages = messages.filter(m => Number(m.id) !== Number(v.id)); messages.push(v);
    if (destroyMode) scheduleLocalDestroy(v);
    drawList();
    store.markUnreadRead('g:' + groupId);
    unit(() => api.markRead({ convKey: 'g:' + groupId })); refreshBaseData();
  };
  const offDestroyed = id => { destroyedIds.add(Number(id)); drawList(); };
  chatSocket.on('incoming', offIncoming);
  chatSocket.on('destroyed', offDestroyed);

  load();
  page._cleanup = () => {
    chatSocket.subs.incoming = chatSocket.subs.incoming.filter(fn => fn !== offIncoming);
    chatSocket.subs.destroyed = chatSocket.subs.destroyed.filter(fn => fn !== offDestroyed);
    destroyTimers.forEach(t => clearTimeout(t)); destroyTimers.clear();
    recorder.cancel();
  };
  return page;
}

/** 创建群聊页 */
export function renderCreateGroup() {
  const page = h('div', { class: 'page' });
  const friends = store.get('friends') || [];
  const nameInput = h('input', { class: 'input', placeholder: '群名称' });
  const selected = new Set();
  const listBox = h('div', { style: { flex: 1, overflowY: 'auto' } });

  function drawList() {
    clear(listBox);
    friends.forEach(f => {
      const check = h('span', {}, selected.has(f.userNo) ? '✅' : '⬜');
      const row = h('div', { class: 'list-row', onclick: () => {
        if (selected.has(f.userNo)) selected.delete(f.userNo); else selected.add(f.userNo);
        drawList();
      } }, check, avatar(f.avatarUrl, f.nickname, 40), h('div', { class: 'list-main' }, h('div', { class: 'list-title' }, f.remark || f.nickname)));
      listBox.appendChild(row);
    });
  }
  const createBtn = h('button', { class: 'btn primary block', style: { margin: '12px 16px' } }, '创建群聊');
  let busy = false;
  createBtn.onclick = async () => {
    if (busy) return;
    const name = nameInput.value.trim();
    if (!name) { toast('请填写群名称'); return; }
    if (!selected.size) { toast('请至少选择一位成员'); return; }
    busy = true; createBtn.disabled = true;
    try {
      const g = await api.createGroup({ name, memberNos: [...selected] });
      toast('创建成功'); refreshBaseData();
      router.replace('groupChat', { groupId: g.id, name: g.name });
    } catch (e) { toast(e.message || '创建失败'); busy = false; createBtn.disabled = false; }
  };

  page.appendChild(header('创建群聊', () => router.pop()));
  page.appendChild(h('div', { style: { padding: '12px 16px' } }, h('label', { class: 'field' }, '群名称'), nameInput,
    h('label', { class: 'field' }, '选择成员（至少1位）')));
  page.appendChild(listBox);
  page.appendChild(createBtn);
  drawList();
  return page;
}

/** 群资料 / 成员管理页 */
export function renderGroupDetail(params = {}) {
  const groupId = Number(params.groupId || 0);
  const page = h('div', { class: 'page' });
  async function draw() {
    clear(page);
    page.appendChild(header(params.name || '群资料', () => router.pop()));
    const detail = await silent(() => api.groupDetail(groupId));
    if (!detail) { page.appendChild(empty('加载失败')); return; }
    const me = Session.user || {};
    const isOwner = Number(detail.group.ownerId) === Number(me.id);
    page.appendChild(h('div', { class: 'moment-card' },
      h('div', { style: { fontSize: '18px', fontWeight: '700' } }, detail.group.name),
      h('div', { class: 'list-sub' }, detail.group.memberCount + ' 位成员 · 群号 ' + detail.group.id)
    ));
    const memberBox = h('div', { class: 'moment-card', style: { padding: 0 } });
    (detail.members || []).forEach(m => {
      const isMe = Number(m.userId) === Number(me.id);
      const row = h('div', { class: 'list-row' },
        avatar(m.avatarUrl, m.nickname, 40),
        h('div', { class: 'list-main' }, h('div', { class: 'list-title' }, m.nickname + (m.owner ? '（群主）' : '') + (isMe ? '（我）' : ''))),
        (isOwner && !m.owner && !isMe) ? h('div', { style: { display: 'flex', gap: '6px' } },
          h('button', { class: 'btn ghost', style: { padding: '6px 10px', fontSize: '12px' }, onclick: async () => {
            if (await unit(() => api.muteGroupMember(groupId, m.userNo, { muted: !m.muted }))) { toast(m.muted ? '已取消禁言' : '已禁言'); draw(); }
          } }, m.muted ? '解除禁言' : '禁言'),
          h('button', { class: 'btn danger', style: { padding: '6px 10px', fontSize: '12px' }, onclick: async () => {
            if (await confirmBox('移出成员', '确定将 ' + m.nickname + ' 移出群聊？')) {
              if (await unit(() => api.removeGroupMember(groupId, m.userNo))) { toast('已移出'); draw(); }
              else toast('移出失败');
            }
          } }, '移出')
        ) : null
      );
      memberBox.appendChild(row);
    });
    page.appendChild(memberBox);
    page.appendChild(h('div', { style: { padding: '16px' } },
      h('button', { class: 'btn ghost block', onclick: () => router.navigate('groupAddMember', { groupId }) }, '添加成员')
    ));
  }
  draw();
  return page;
}

/** 群添加成员页 */
export function renderGroupAddMember(params = {}) {
  const groupId = Number(params.groupId || 0);
  const page = h('div', { class: 'page' });
  const friends = store.get('friends') || [];
  const selected = new Set();
  const listBox = h('div', { style: { flex: 1, overflowY: 'auto' } });
  function drawList() {
    clear(listBox);
    friends.forEach(f => {
      listBox.appendChild(h('div', { class: 'list-row', onclick: () => {
        if (selected.has(f.userNo)) selected.delete(f.userNo); else selected.add(f.userNo); drawList();
      } }, h('span', {}, selected.has(f.userNo) ? '✅' : '⬜'), avatar(f.avatarUrl, f.nickname, 40),
        h('div', { class: 'list-main' }, h('div', { class: 'list-title' }, f.remark || f.nickname))));
    });
  }
  const btn = h('button', { class: 'btn primary block', style: { margin: '12px 16px' } }, '添加');
  btn.onclick = async () => {
    if (!selected.size) { toast('请选择成员'); return; }
    if (await unit(() => api.addGroupMembers(groupId, { memberNos: [...selected] }))) { toast('已添加'); router.pop(); }
    else toast('添加失败');
  };
  page.appendChild(header('添加成员', () => router.pop()));
  page.appendChild(listBox); page.appendChild(btn);
  drawList();
  return page;
}
