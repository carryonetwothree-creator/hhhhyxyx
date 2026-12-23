/**
 * moments.js — 动态空间（对齐 MomentScreens.kt）
 * 功能：匿名发布(文字/图片/视频/语音)、点赞、评论回复、分页加载、删除自己的动态、
 *       媒体点击才入内存查看(不落盘)。
 */
import { h, avatar, clear, toast, header, timePart, actionSheet, confirmBox, loading, empty } from '../ui.js';
import { api, unit } from '../api.js';
import { Session } from '../config.js';
import { router } from '../router.js';
import { compressImage, prepareVideo, uploadMedia, VoiceRecorder, openMediaViewer } from '../media.js';

/**
 * 媒体缩略图（动态卡片 / 评论通用）。
 * 慢链路上图片可能超时或 404，破图看起来像"点不动"——这里换成明确失败占位，
 * 点击可重试（加随机参数绕开浏览器的失败缓存）。
 */
function buildMediaThumb(mm) {
  const thumb = h('div', { class: 'thumb' });
  const rawUrl = api.fileUrl(mm.name || mm.mediaUrl);
  const type = (mm.type || 'IMAGE').toUpperCase();
  let attempt = 0;
  const urlWithRetry = () => attempt ? rawUrl + (rawUrl.includes('?') ? '&' : '?') + '_retry=' + attempt : rawUrl;

  function render() {
    clear(thumb);
    const url = urlWithRetry();
    if (type === 'VIDEO') {
      const v = h('video', { src: url, muted: true, playsinline: true, preload: 'metadata' });
      v.addEventListener('error', onFail);
      thumb.appendChild(v);
      thumb.appendChild(h('span', { style: { position: 'absolute', fontSize: '24px' } }, '▶'));
      thumb.onclick = () => openMediaViewer(mm, api);
    } else if (type === 'VOICE') {
      thumb.style.aspectRatio = 'auto'; thumb.style.height = '48px';
      thumb.appendChild(h('div', { style: { padding: '12px', textAlign: 'center' } }, '▶ 语音 ' + Math.max(1, Math.round((mm.durationMs || 0) / 1000)) + '″'));
      thumb.onclick = () => new Audio(url).play().catch(() => toast('播放失败，请重试'));
    } else {
      const img = h('img', { src: url, loading: 'lazy' });
      img.addEventListener('error', onFail);
      thumb.appendChild(img);
      thumb.onclick = () => openMediaViewer(mm, api);
    }
  }
  function onFail() {
    clear(thumb);
    thumb.appendChild(h('div', {
      style: { display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%', minHeight: '52px', padding: '8px', fontSize: '12px', color: '#B0A0A0', textAlign: 'center', lineHeight: '1.5', whiteSpace: 'pre-line' }
    }, '⚠️ 媒体加载失败\n点击重试'));
    thumb.onclick = e => { e.stopPropagation(); attempt++; render(); };
  }
  render();
  return thumb;
}

export function renderMoments() {
  const page = h('div', { class: 'page' });
  let items = [], pageNo = 0, hasMore = true, loadingMore = false;
  let tab = 'all'; // all | mine

  page.appendChild(header('动态空间', () => router.pop(),
    h('button', { class: 'icon-btn', onclick: () => router.navigate('publishMoment') }, '＋')
  ));
  page.appendChild(h('div', { class: 'seg', style: { padding: '8px 12px', margin: 0 } },
    h('button', { class: 'btn primary', id: 'tab-all', onclick: () => switchTab('all') }, '全部动态'),
    h('button', { class: 'btn ghost', id: 'tab-mine', onclick: () => switchTab('mine') }, '我的动态')
  ));
  const listBox = h('div', { id: 'moment-list', style: { flex: 1, overflowY: 'auto' } });
  page.appendChild(listBox);

  function switchTab(t) {
    tab = t; page.querySelector('#tab-all').className = 'btn ' + (t === 'all' ? 'primary' : 'ghost');
    page.querySelector('#tab-mine').className = 'btn ' + (t === 'mine' ? 'primary' : 'ghost');
    load(true);
  }

  async function load(reset = false) {
    if (loadingMore && !reset) return;
    if (reset) { pageNo = 0; items = []; hasMore = true; }
    loadingMore = true;
    if (reset) { clear(listBox); listBox.appendChild(loading()); }
    let data, failed = false;
    try { data = await (tab === 'all' ? api.moments(pageNo, 5) : api.myMoments(pageNo, 50)); }
    catch (e) { failed = true; data = []; }
    const arr = Array.isArray(data) ? data : [];
    if (reset) { clear(listBox); items = []; }
    // 区分"真的没有动态"和"请求失败"，避免网络/CORS 问题时只显示空白让用户以为没数据
    if (failed && pageNo === 0) {
      const retryBox = h('div', { class: 'empty-state' },
        h('div', { class: 'empty-emoji' }, '⚠️'),
        h('p', {}, '动态加载失败，请检查网络后重试'),
        h('button', { class: 'btn primary', style: { marginTop: '10px' }, onclick: () => load(true) }, '重新加载')
      );
      listBox.appendChild(retryBox);
      hasMore = false; loadingMore = false;
      return;
    }
    if (!arr.length && pageNo === 0) { listBox.appendChild(empty(tab === 'all' ? '还没有动态，点＋发布第一条吧' : '你还没有发布动态')); hasMore = false; }
    arr.forEach(m => { items.push(m); listBox.appendChild(buildCard(m)); });
    pageNo++;
    hasMore = arr.length >= (tab === 'all' ? 5 : 50);
    loadingMore = false;

    // 无限滚动
    if (!listBox._scrollBound) {
      listBox._scrollBound = true;
      listBox.addEventListener('scroll', () => {
        if (hasMore && !loadingMore && listBox.scrollTop + listBox.clientHeight >= listBox.scrollHeight - 80) load(false);
      });
    }
  }

  function buildCard(m) {
    const card = h('div', { class: 'moment-card' });
    card.appendChild(h('div', { class: 'moment-head' },
      avatar(null, m.authorMask || '匿', 36),
      h('div', { class: 'moment-author' }, m.authorMask || '匿名用户'),
      h('div', { class: 'moment-time' }, timePart(m.createdAt)),
      m.mine ? h('button', { class: 'icon-btn', style: { fontSize: '16px', marginLeft: '6px' }, onclick: () => onDelete(m) }, '⋯') : null
    ));
    if (m.title) card.appendChild(h('h3', { class: 'moment-title' }, m.title));
    if (m.content) card.appendChild(h('p', { class: 'moment-content' }, m.content));
    // 媒体四宫格（统一走 buildMediaThumb，加载失败可点击重试）
    const media = m.media || [];
    if (media.length) {
      const grid = h('div', { class: 'moment-grid' });
      media.forEach(mm => grid.appendChild(buildMediaThumb(mm)));
      card.appendChild(grid);
    }
    // 操作栏：乐观更新，先给反馈再等服务端；失败回滚并提示（慢链路上 silent 吞错会导致"点了没反应"）
    const likeSpan = h('span', { class: m.liked ? 'liked' : '', onclick: async () => {
      if (likeSpan._busy) return;
      likeSpan._busy = true;
      const prevLiked = m.liked, prevCount = m.likeCount || 0;
      m.liked = !prevLiked;
      m.likeCount = Math.max(0, prevCount + (m.liked ? 1 : -1));
      refreshLike();
      try {
        const ok = await api.likeMoment(m.id);
        m.liked = !!ok; // 以服务端返回的 toggle 后状态为准，避免多端不一致
        m.likeCount = Math.max(0, prevCount + (ok ? 1 : -1));
        refreshLike();
      } catch (e) {
        m.liked = prevLiked; m.likeCount = prevCount;
        refreshLike();
        toast(e.message || '点赞失败，请重试');
      } finally { likeSpan._busy = false; }
    } }, (m.liked ? '❤️' : '🤍') + ' ');
    const likeCountSpan = h('span', {}, String(m.likeCount || 0));
    likeSpan.appendChild(likeCountSpan);
    card.appendChild(h('div', { class: 'moment-actions' },
      likeSpan,
      h('span', { onclick: () => router.navigate('momentDetail', { moment: m }) }, '💬 ' + (m.commentCount || 0) + ' 评论')
    ));
    function refreshLike() {
      likeSpan.className = m.liked ? 'liked' : '';
      likeSpan.firstChild.textContent = (m.liked ? '❤️' : '🤍') + ' ';
      likeCountSpan.textContent = String(m.likeCount || 0);
    }
    return card;
  }

  async function onDelete(m) {
    const choice = await actionSheet('动态操作', [{ label: '删除这条动态', value: 'delete', danger: true }]);
    if (choice !== 'delete') return;
    if (await confirmBox('删除动态', '确定删除？')) {
      if (await unit(() => api.deleteMoment(m.id))) { toast('已删除'); load(true); }
    }
  }

  load(true);
  return page;
}

/** 发布动态页 */
export function renderPublishMoment() {
  const page = h('div', { class: 'page' });
  const titleInput = h('input', { class: 'input', placeholder: '标题（可选）' });
  const contentInput = h('textarea', { rows: 5, placeholder: '分享点什么…（匿名发布）' });
  const mediaList = [];
  const mediaBox = h('div', { class: 'moment-grid', style: { marginTop: '12px' } });
  const recorder = new VoiceRecorder();

  function drawMedia() {
    clear(mediaBox);
    mediaList.forEach((mm, i) => {
      const t = h('div', { class: 'thumb', style: { position: 'relative' } });
      if (mm.type === 'IMAGE') t.appendChild(h('img', { src: URL.createObjectURL(mm.blob) }));
      else if (mm.type === 'VIDEO') t.appendChild(h('video', { src: URL.createObjectURL(mm.blob), muted: true, playsinline: true }));
      else t.appendChild(h('div', { style: { padding: '14px', textAlign: 'center' } }, '🎤 语音'));
      t.appendChild(h('span', { style: { position: 'absolute', top: '2px', right: '6px', fontSize: '18px', color: '#fff', textShadow: '0 0 4px #000' }, onclick: () => { mediaList.splice(i, 1); drawMedia(); } }, '✕'));
      mediaBox.appendChild(t);
    });
  }

  const fi = h('input', { type: 'file', accept: 'image/*', multiple: true, style: { display: 'none' } });
  fi.onchange = async () => { for (const f of fi.files) { const blob = await compressImage(f); mediaList.push({ type: 'IMAGE', blob, name: f.name }); } drawMedia(); fi.value = ''; };
  const vi = h('input', { type: 'file', accept: 'video/*', style: { display: 'none' } });
  vi.onchange = () => { if (vi.files[0]) { const f = vi.files[0]; mediaList.push({ type: 'VIDEO', blob: f, name: f.name }); drawMedia(); } vi.value = ''; };

  let recording = false;
  const voiceBtn = h('button', { class: 'btn ghost', style: { flex: 1 }, onclick: async () => {
    if (!recording) { try { await recorder.start(); recording = true; voiceBtn.textContent = '⏹ 停止录音'; } catch (e) { toast(e.message); } }
    else { const res = await recorder.stop(); recording = false; voiceBtn.textContent = '🎤 语音'; if (res) { mediaList.push({ type: 'VOICE', blob: res.blob, name: 'voice.' + res.ext, durationMs: res.durationMs }); drawMedia(); } }
  } }, '🎤 语音');

  const publishBtn = h('button', { class: 'btn primary block', style: { marginTop: '18px' } }, '发布');
  let busy = false;
  publishBtn.onclick = async () => {
    if (busy) return;
    const content = contentInput.value.trim();
    const title = titleInput.value.trim();
    if (!content && !mediaList.length) { toast('写点什么或添加媒体'); return; }
    busy = true; publishBtn.disabled = true; publishBtn.textContent = '发布中…';
    try {
      const media = [];
      for (const mm of mediaList) {
        try {
          const blob = mm.type === 'IMAGE' ? await compressImage(mm.blob) : mm.blob;
          const info = await uploadMedia(api, blob, mm.name || 'media', mm.type);
          media.push({ type: mm.type, name: info.mediaUrl || info.fileName, fileName: info.fileName, fileSize: info.fileSize, durationMs: mm.durationMs || 0 });
        } catch (e) { throw new Error('媒体上传失败：' + (e.message || '网络异常，请重试')); }
      }
      await api.publishMoment({ title, content, media });
      toast('发布成功'); router.pop();
    } catch (e) { toast(e.message || '发布失败'); busy = false; publishBtn.disabled = false; publishBtn.textContent = '发布'; }
  };

  page.appendChild(header('发布动态', () => router.pop()));
  page.appendChild(h('div', { style: { padding: '16px', flex: 1, overflowY: 'auto' } },
    titleInput, h('div', { style: { height: '10px' } }), contentInput,
    h('div', { style: { display: 'flex', gap: '10px', marginTop: '10px' } },
      h('button', { class: 'btn ghost', style: { flex: 1 }, onclick: () => fi.click() }, '🖼 图片'),
      h('button', { class: 'btn ghost', style: { flex: 1 }, onclick: () => vi.click() }, '🎬 视频'),
      voiceBtn
    ),
    mediaBox,
    fi, vi,
    publishBtn,
    h('p', { style: { fontSize: '12px', color: '#9A8A8A', textAlign: 'center' } }, '动态对所有用户可见，匿名展示')
  ));
  return page;
}

/** 评论媒体渲染：与动态卡片共用 buildMediaThumb（加载失败可重试） */
function buildCommentMedia(media) {
  const grid = h('div', { class: 'moment-grid', style: { marginTop: '6px' } });
  (media || []).forEach(mm => grid.appendChild(buildMediaThumb(mm)));
  return grid;
}

/** 动态详情/评论页 */
export function renderMomentDetail(params = {}) {
  const m = params.moment || {};
  const page = h('div', { class: 'page' });
  const commentsBox = h('div', { style: { flex: 1, overflowY: 'auto' } });
  const contentInput = h('textarea', { rows: 2, placeholder: '评论或回复…' });
  const sendBtn = h('button', { class: 'btn primary', onclick: doComment }, '发送');
  // 评论可附媒体（对齐安卓 CommentSheet）：图片/语音，上传后随评论一起提交
  const pending = [];
  const pendingBox = h('div', { class: 'moment-grid', style: { marginTop: '6px' } });
  const recorder = new VoiceRecorder();

  function drawPending() {
    clear(pendingBox);
    pending.forEach((p, i) => {
      const t = h('div', { class: 'thumb', style: { position: 'relative' } });
      if (p.type === 'IMAGE') t.appendChild(h('img', { src: URL.createObjectURL(p.blob) }));
      else t.appendChild(h('div', { style: { padding: '12px', textAlign: 'center', fontSize: '13px' } }, '🎤 语音'));
      t.appendChild(h('span', { style: { position: 'absolute', top: '2px', right: '6px', fontSize: '18px', color: '#fff', textShadow: '0 0 4px #000' }, onclick: () => { pending.splice(i, 1); drawPending(); } }, '✕'));
      pendingBox.appendChild(t);
    });
  }

  const ci = h('input', { type: 'file', accept: 'image/*', multiple: true, style: { display: 'none' } });
  ci.onchange = async () => {
    for (const f of ci.files) {
      try { const blob = await compressImage(f); pending.push({ type: 'IMAGE', blob, name: f.name }); } catch (e) {}
    }
    drawPending(); ci.value = '';
  };
  let recording = false;
  const voiceBtn = h('button', { class: 'icon-btn', title: '语音评论', onclick: async () => {
    if (!recording) {
      try { await recorder.start(); recording = true; voiceBtn.textContent = '⏹'; toast('录音中，再点一次结束'); }
      catch (e) { toast(e.message); }
    } else {
      const res = await recorder.stop(); recording = false; voiceBtn.textContent = '🎤';
      if (res) { pending.push({ type: 'VOICE', blob: res.blob, name: 'voice.' + res.ext, durationMs: res.durationMs }); drawPending(); }
    }
  } }, '🎤');

  async function loadComments() {
    clear(commentsBox);
    // 区分"请求失败"和"真的没有评论"：慢链路上 silent 吞错会误报"暂无评论"
    let list;
    try { list = await api.momentComments(m.id); }
    catch (e) {
      commentsBox.appendChild(h('div', { class: 'empty-state' },
        h('div', { class: 'empty-emoji' }, '⚠️'),
        h('p', {}, '评论加载失败，请检查网络后重试'),
        h('button', { class: 'btn primary', style: { marginTop: '10px' }, onclick: () => loadComments() }, '重新加载')
      ));
      return;
    }
    if (!Array.isArray(list)) list = [];
    if (!list.length) commentsBox.appendChild(empty('暂无评论'));
    list.forEach(c => {
      const main = h('div', { class: 'list-main' },
        h('div', { class: 'list-title' }, c.authorMask || '匿名用户'),
        h('div', { class: 'list-sub' }, c.replyToAuthorMask ? ('回复 @' + c.replyToAuthorMask + '：') : '') ,
        h('div', { style: { fontSize: '14px', marginTop: '2px', wordBreak: 'break-word' } }, c.content || '')
      );
      if ((c.media || []).length) main.appendChild(buildCommentMedia(c.media));
      const row = h('div', { class: 'list-row' }, avatar(null, c.authorMask || '匿', 36), main);
      // 对齐安卓：点某条评论 = 回复该评论，直接聚焦输入框让用户打字；
      // 不再弹出无意义的输入框，也不覆盖用户已输入的内容。
      row.addEventListener('click', () => {
        contentInput._replyTo = c.id;
        contentInput.placeholder = '回复 @' + (c.authorMask || '用户') + '…';
        contentInput.focus();
      });
      commentsBox.appendChild(row);
    });
  }
  async function doComment() {
    if (sendBtn.disabled) return;
    const content = contentInput.value.trim();
    if (!content && !pending.length) { toast('请输入评论内容'); return; }
    sendBtn.disabled = true; sendBtn.textContent = '发送中…';
    try {
      const media = [];
      for (const p of pending) {
        try {
          const info = await uploadMedia(api, p.blob, p.name || 'media', p.type);
          media.push({ type: p.type, name: info.mediaUrl || info.fileName, fileName: info.fileName, fileSize: info.fileSize, durationMs: p.durationMs || 0 });
        } catch (e) { throw new Error('媒体上传失败：' + (e.message || '网络异常，请重试')); }
      }
      // 不用 unit 吞错误：超时/失败的具体原因要透传到下面的 toast，用户才知道是网络问题
      await api.commentMoment(m.id, { content, replyToId: contentInput._replyTo || null, media });
      contentInput.value = ''; contentInput._replyTo = null; contentInput.placeholder = '评论或回复…';
      pending.length = 0; drawPending(); loadComments(); toast('评论成功');
    } catch (e) { toast(e.message || '评论失败'); }
    finally { sendBtn.disabled = false; sendBtn.textContent = '发送'; }
  }

  page.appendChild(header('评论', () => router.pop()));
  if (m.content) page.appendChild(h('div', { class: 'moment-card' }, h('div', { style: { fontSize: '15px' } }, m.content)));
  page.appendChild(commentsBox);
  page.appendChild(h('div', { class: 'input-bar' }, voiceBtn, contentInput, ci, sendBtn));
  page.appendChild(pendingBox);
  loadComments();
  return page;
}
