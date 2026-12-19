/**
 * call.js — WebRTC 语音/视频通话（对齐 CallScreen.kt + RtcManager.kt）
 * 信令经 /ws/chat 转发，与 Android 端互通：
 *   呼叫: call_invite {to, mode:'voice'|'video', accept:false}
 *   应答: call_answer {to, mode, accept:true/false}
 *   挂断: call_hangup {to, mode}
 *   SDP/ICE: rtc_signal {to, data:{kind:'offer'|'answer'|'candidate', sdp, sdpMid, sdpMLineIndex}}
 * 服务端转发时补 from 字段。
 *
 * iOS PWA 限制（风险已知）：切后台/锁屏后 WebRTC 与 WebSocket 可能被系统挂起，通话不稳定。
 */
import { h, toast, header, avatar } from '../ui.js';
import { api } from '../api.js';
import { Session } from '../config.js';
import { chatSocket } from '../ws.js';
import { router } from '../router.js';
import { store } from '../store.js';

// 与安卓 RtcManager.publicIceServers 对齐：纯 STUN 无法穿透两端不同网络（如一端手机流量、
// 一端 WiFi）的对称 NAT，会停在"正在呼叫/正在连接"而拨不通。补上公共 TURN 中继兜底；
// 后端配置了专属 TURN 时会被 ensureIce() 覆盖为更高优先级的中继。
const ICE_FALLBACK = [
  { urls: ['stun:stun.miwifi.com:3478', 'stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302', 'stun:stun.qq.com:3478'] },
  {
    // 同一 TURN 列出 UDP/TCP/TLS 多种传输：受限网络常封 UDP，443 TLS 通常仍能通。
    // 某一条不可用时浏览器会自动尝试下一条，不会被单点故障卡住。
    urls: [
      'turn:openrelay.metered.ca:80',
      'turn:openrelay.metered.ca:443',
      'turn:openrelay.metered.ca:80?transport=tcp',
      'turn:openrelay.metered.ca:443?transport=tcp',
      'turns:openrelay.metered.ca:443?transport=tcp'
    ],
    username: 'openrelayproject',
    credential: 'openrelayproject'
  }
];

export function renderCall(params = {}) {
  const peer = params.peer || {};
  // 历史 BUG：chat.js 进入聊天页时只传了 userNo 没传 id，导致这里 to=0，呼叫/offer 被服务端静默丢弃。
  // 服务端会话列表已返回 peerId，正常路径 peer.id 会有值；这里再加兜底：缺 id 时用 userNo 解析真实 uid。
  let to = Number(peer.id || 0);
  const isVideo = !!params.video;
  const outgoing = !!params.outgoing;
  const page = h('div', { class: 'call-page' });

  let pc = null, localStream = null, iceConfig = ICE_FALLBACK;
  let established = false, ended = false, offerSent = false, generation = Date.now() % 100000;
  let localVideo, remoteVideo;
  // 占用通话位：来电弹窗/呼叫/通话期间一律忙线，防止第二路来电叠加（对齐安卓 callBusy）
  store._callBusy = true;

  page.appendChild(header(isVideo ? '视频通话' : '语音通话', () => endCall()));
  const avEl = avatar(peer.avatarUrl, peer.nickname || '对方', 96);
  avEl.className = 'call-avatar';
  page.appendChild(avEl);
  page.appendChild(h('div', { class: 'call-name' }, peer.remark || peer.nickname || '对方'));
  const statusEl = h('div', { class: 'call-status' }, outgoing ? '正在呼叫…' : '来电');
  page.appendChild(statusEl);

  if (isVideo) {
    remoteVideo = h('video', { id: 'remote-video', autoplay: true, playsinline: true });
    localVideo = h('video', { id: 'local-video', autoplay: true, playsinline: true, muted: true });
    page.appendChild(remoteVideo);
    page.appendChild(localVideo);
  }

  const actions = h('div', { class: 'call-actions' });
  const hangupBtn = h('button', { class: 'call-btn hangup', onclick: () => endCall() }, '📵');
  actions.appendChild(hangupBtn);
  if (isVideo) actions.appendChild(h('button', { class: 'call-btn', onclick: toggleCamera }, '📷'));
  page.appendChild(actions);

  function setStatus(t) { if (statusEl) statusEl.textContent = t; }

  async function ensureIce() {
    try {
      const cfg = await api.turnConfig();
      if (cfg && cfg.enabled && cfg.urls && cfg.urls.length) {
        iceConfig = [{ urls: cfg.urls, username: cfg.username, credential: cfg.credential }];
      }
    } catch (e) {}
  }

  /** 远端音频播放元素：语音/视频通话统一用它播放音轨，避免只依赖 video 元素导致无声 */
  function ensureRemoteAudio() {
    let a = document.getElementById('remote-audio');
    if (!a) {
      a = document.createElement('audio');
      a.id = 'remote-audio';
      a.autoplay = true;
      a.playsInline = true;
      a.setAttribute('playsinline', '');
      document.body.appendChild(a);
    }
    return a;
  }

  /** iOS Safari 自动播放常被拦：play() 失败时挂一次性用户手势重试 */
  function tryPlay(el) {
    if (!el) return;
    let p;
    try { p = el.play(); } catch (e) { return; }
    if (p && typeof p.catch === 'function') {
      p.catch(() => {
        const retry = () => {
          try { el.play(); } catch (e) {}
          document.removeEventListener('touchend', retry);
          document.removeEventListener('click', retry);
        };
        document.addEventListener('touchend', retry, { once: true });
        document.addEventListener('click', retry, { once: true });
      });
    }
  }

  async function initPeer() {
    if (pc) return; // 防重复创建：answering 与 answer 回调可能并发进入
    await ensureIce();
    pc = new RTCPeerConnection({ iceServers: iceConfig });
    pc.onicecandidate = e => {
      if (e.candidate) {
        chatSocket.signal('rtc_signal', to, {
          kind: 'candidate', sdpMid: e.candidate.sdpMid,
          sdpMLineIndex: e.candidate.sdpMLineIndex, sdp: e.candidate.sdp
        });
      }
    };
    pc.ontrack = e => {
      const track = e.track;
      if (!track) return;
      // 【关键修复】iOS Safari 的 e.streams 经常为空，不能依赖 e.streams[0]；
      // 用 e.track 单独构造 MediaStream，音/视频分轨绑定，否则无声 + 视频黑屏。
      const stream = new MediaStream([track]);
      if (track.kind === 'audio') {
        const a = ensureRemoteAudio();
        a.srcObject = stream;
        tryPlay(a);
      } else if (track.kind === 'video' && remoteVideo) {
        remoteVideo.srcObject = stream;
        tryPlay(remoteVideo);
      }
      if (!established) { established = true; setStatus('通话中'); }
    };
    pc.onconnectionstatechange = () => {
      if (!pc) return;
      if (pc.connectionState === 'failed' || pc.connectionState === 'disconnected') setStatus('连接中断，正在重试…');
    };

    if (isVideo) {
      localStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: true });
      if (localVideo) localVideo.srcObject = localStream;
    } else {
      localStream = await navigator.mediaDevices.getUserMedia({ audio: true });
    }
    localStream.getTracks().forEach(t => pc.addTrack(t, localStream));
  }

  async function makeOffer() {
    if (offerSent || ended) return; // 只发一次 offer，避免 glare
    offerSent = true;
    await initPeer();
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    chatSocket.signal('rtc_signal', to, { kind: 'offer', sdp: offer.sdp });
  }

  async function handleSignal(obj) {
    if (ended) return;
    const from = Number(obj.from || 0);
    if (from !== to) return; // 防串话：只认对方
    const data = obj.data || {};
    const kind = data.kind;
    try {
      if (kind === 'offer') {
        if (!pc) await initPeer();
        await pc.setRemoteDescription({ type: 'offer', sdp: data.sdp });
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        chatSocket.signal('rtc_signal', to, { kind: 'answer', sdp: answer.sdp });
        setStatus('通话中');
      } else if (kind === 'answer') {
        if (pc) await pc.setRemoteDescription({ type: 'answer', sdp: data.sdp });
      } else if (kind === 'candidate') {
        if (pc && data.sdp) {
          await pc.addIceCandidate({ candidate: data.sdp, sdpMid: data.sdpMid, sdpMLineIndex: data.sdpMLineIndex }).catch(() => {});
        }
      }
    } catch (e) { console.error('RTC signal error', e); }
  }

  // 订阅信令（来电应答/挂断/SDP）
  const onSignal = obj => {
    if (ended) return;
    const from = Number(obj.from || 0);
    if (from !== to) return;
    if (obj.type === 'rtc_signal') { handleSignal(obj); return; }
    if (obj.type === 'call_answer') {
      if (obj.accept === false || obj.accept === 'false') { toast('对方拒绝通话'); endCall(); }
      else {
        setStatus('对方已接听，正在连接…');
        // 与安卓 CallScreen 一致：主叫收到接听后才发 offer。
        // 历史 BUG：此处只改文字不发 offer，导致双方一直停在"正在连接"。
        if (!outgoing) return; // 被叫不发 offer，等主叫的 SDP
        makeOffer().catch(e => console.error('makeOffer', e));
      }
      return;
    }
    if (obj.type === 'call_hangup') { toast('对方已挂断'); endCall(); return; }
  };
  chatSocket.on('signals', onSignal);

  function toggleCamera() {
    if (localStream) {
      const v = localStream.getVideoTracks();
      if (v.length) v[0].enabled = !v[0].enabled;
    }
  }

  function endCall() {
    if (ended) return;
    ended = true;
    try { chatSocket.signal('call_hangup', to, {}, { mode: isVideo ? 'video' : 'voice' }); } catch (e) {}
    chatSocket.subs.signals = chatSocket.subs.signals.filter(fn => fn !== onSignal);
    try { if (pc) pc.close(); } catch (e) {}
    if (localStream) localStream.getTracks().forEach(t => t.stop());
    pc = null; localStream = null;
    store._callBusy = false;
    // 移除隐藏远端音频
    const a = document.getElementById('remote-audio'); if (a) a.remove();
    router.pop();
  }

  /** 兜底解析对端 uid：peer.id 缺失时用 userNo 查真实用户（对齐服务端会话列表的 peerId 机制） */
  async function resolveTo() {
    if (to > 0) return;
    // 好友列表 id 字段名兼容 id / userId / uid，避免字段名差异导致 to=0。
    for (const k of ['id', 'userId', 'uid']) {
      const v = Number(peer[k] || 0);
      if (v > 0) { to = v; return; }
    }
    const no = String(peer.userNo || peer.no || '').trim();
    if (!no) return;
    // 短暂重试：网络抖动导致首次查询失败时，隔 400ms 再查一次。
    for (let i = 0; i < 2 && !(to > 0); i++) {
      try {
        const u = await api.findByNo(no);
        if (u && Number(u.id || u.userId || u.uid) > 0) { to = Number(u.id || u.userId || u.uid); return; }
      } catch (e) {}
      if (i === 0) await new Promise(r => setTimeout(r, 400));
    }
  }

  async function start() {
    try {
      await resolveTo();
      if (!to) {
        toast('无法识别对方，请从好友列表重新发起通话');
        setTimeout(() => endCall(), 1500);
        return;
      }
      if (outgoing) {
        await initPeer();
        chatSocket.signal('call_invite', to, {}, { mode: isVideo ? 'video' : 'voice' });
        setStatus('正在呼叫…');
        // 超时：30 秒无应答自动挂断
        setTimeout(() => { if (!ended && !established) { toast('对方未接听'); endCall(); } }, 30000);
      } else {
        // 作为被叫：等主叫的 offer；若需要主动应答
        chatSocket.signal('call_answer', to, {}, { mode: isVideo ? 'video' : 'voice', accept: true });
        setStatus('正在连接…');
      }
    } catch (e) {
      toast('无法访问麦克风/摄像头：' + (e.message || '权限被拒绝'));
      setTimeout(() => endCall(), 1500);
    }
  }
  start();

  page._cleanup = () => {
    // 页面被外部移除时静默清理，不重复 pop
    if (!ended) {
      ended = true;
      chatSocket.subs.signals = chatSocket.subs.signals.filter(fn => fn !== onSignal);
      try { if (pc) pc.close(); } catch (e) {}
      if (localStream) localStream.getTracks().forEach(t => t.stop());
      store._callBusy = false;
      const a = document.getElementById('remote-audio'); if (a) a.remove();
    }
  };
  return page;
}
