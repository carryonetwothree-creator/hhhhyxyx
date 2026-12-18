/**
 * gamevoice.js — 牌桌语音（WebRTC 音频 mesh），对齐安卓 RtcManager 的牌桌语音。
 *
 * 信令经 /ws/chat 的 rtc_signal 转发（后端 canSignal 允许同房间非AI玩家）。
 * - 每个 voiceUsers 成员一个 RTCPeerConnection（双向音频）。
 * - 由 uid 较小的一方发起 offer，避免双方同时 offer 碰撞（与安卓一致）。
 * - voiceUsers 由服务端权威下发（gameRound），关闭语音者会被其他玩家断开。
 * - 只做音频，不涉及画面；iOS PWA 切后台可能被系统挂起，属已知限制。
 */
import { chatSocket } from './ws.js';
import { api } from './api.js';

class GameVoiceMesh {
  constructor() {
    this.active = false;       // 本人语音是否开启
    this.roundId = 0;
    this.myUid = 0;
    this.localStream = null;
    this.peers = new Map();    // uid -> { pc, offerer }
    // 与安卓 RtcManager 对齐：补公共 TURN，纯 STUN 在跨网（流量/WiFi）下无法穿透对称 NAT。
    this.iceConfig = [
      { urls: ['stun:stun.miwifi.com:3478', 'stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
      {
        urls: ['turn:openrelay.metered.ca:80', 'turn:openrelay.metered.ca:443?transport=tcp'],
        username: 'openrelayproject',
        credential: 'openrelayproject'
      }
    ];
    this.onSignalRef = null;
    this.remoteAudio = null;
  }

  async _ensureIce() {
    try {
      const cfg = await api.turnConfig();
      if (cfg && cfg.enabled && cfg.urls && cfg.urls.length) {
        this.iceConfig = [{ urls: cfg.urls, username: cfg.username, credential: cfg.credential }];
      }
    } catch (e) {}
  }

  async start(roundId, myUid) {
    if (this.active) return true;
    this.roundId = roundId; this.myUid = Number(myUid || 0);
    try {
      await this._ensureIce();
      this.localStream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (e) {
      throw new Error(e.message || '麦克风权限被拒绝');
    }
    this.active = true;
    // 注册到服务端权威语音名单
    api.gameVoice(roundId, { enabled: true }).catch(() => {});
    // 订阅信令（只处理来自牌桌玩家的 rtc_signal）
    this.onSignalRef = obj => { if (obj.type === 'rtc_signal') this._onSignal(obj); };
    chatSocket.on('signals', this.onSignalRef);
    return true;
  }

  /** 用服务端 voiceUsers 名单同步连接（每次拉到权威状态后调用） */
  sync(voiceUsers) {
    if (!this.active) return;
    const wanted = new Set((voiceUsers || []).map(Number).filter(u => u > 0 && u !== this.myUid));
    // 关闭/离桌的玩家：断开
    for (const [uid, p] of this.peers) {
      if (!wanted.has(uid)) { this._closePeer(uid, p); }
    }
    // 新加入的玩家：uid 小的一方发起 offer，避免碰撞
    for (const uid of wanted) {
      if (this.peers.has(uid)) continue;
      const offerer = this.myUid < uid;
      const p = this._createPeer(uid, offerer);
      this.peers.set(uid, p);
      if (offerer) this._makeOffer(uid, p);
    }
  }

  _createPeer(uid) {
    const pc = new RTCPeerConnection({ iceServers: this.iceConfig });
    const entry = { pc };
    pc.onicecandidate = e => {
      if (e.candidate) chatSocket.signal('rtc_signal', uid, {
        kind: 'candidate', sdpMid: e.candidate.sdpMid,
        sdpMLineIndex: e.candidate.sdpMLineIndex, sdp: e.candidate.sdp
      });
    };
    pc.ontrack = e => {
      if (!e.streams || !e.streams[0]) return;
      if (!this.remoteAudio) {
        this.remoteAudio = document.createElement('audio');
        this.remoteAudio.id = 'game-voice-audio';
        this.remoteAudio.autoplay = true;
        document.body.appendChild(this.remoteAudio);
      }
      // 多个 peer 的音频轨合并播放（浏览器支持多 track 同 stream）
      this.remoteAudio.srcObject = e.streams[0];
    };
    if (this.localStream) this.localStream.getTracks().forEach(t => pc.addTrack(t, this.localStream));
    return entry;
  }

  async _makeOffer(uid, entry) {
    try {
      const offer = await entry.pc.createOffer();
      await entry.pc.setLocalDescription(offer);
      chatSocket.signal('rtc_signal', uid, { kind: 'offer', sdp: offer.sdp });
    } catch (e) { console.error('game voice offer', e); }
  }

  async _onSignal(obj) {
    if (!this.active) return;
    const from = Number(obj.from || 0);
    if (!(from > 0)) return;
    const data = obj.data || {};
    let entry = this.peers.get(from);
    if (!entry) {
      // 对方发起：创建被动连接
      entry = this._createPeer(from);
      this.peers.set(from, entry);
    }
    try {
      const kind = data.kind;
      if (kind === 'offer') {
        await entry.pc.setRemoteDescription({ type: 'offer', sdp: data.sdp });
        const answer = await entry.pc.createAnswer();
        await entry.pc.setLocalDescription(answer);
        chatSocket.signal('rtc_signal', from, { kind: 'answer', sdp: answer.sdp });
      } else if (kind === 'answer') {
        if (entry.pc.signalingState === 'have-local-offer') {
          await entry.pc.setRemoteDescription({ type: 'answer', sdp: data.sdp });
        }
      } else if (kind === 'candidate') {
        if (data.sdp) await entry.pc.addIceCandidate({ candidate: data.sdp, sdpMid: data.sdpMid, sdpMLineIndex: data.sdpMLineIndex }).catch(() => {});
      }
    } catch (e) { console.error('game voice signal', e); }
  }

  _closePeer(uid, entry) {
    try { entry.pc.close(); } catch (e) {}
    this.peers.delete(uid);
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    api.gameVoice(this.roundId, { enabled: false }).catch(() => {});
    if (this.onSignalRef) {
      chatSocket.subs.signals = chatSocket.subs.signals.filter(fn => fn !== this.onSignalRef);
      this.onSignalRef = null;
    }
    for (const [uid, p] of this.peers) this._closePeer(uid, p);
    if (this.localStream) { this.localStream.getTracks().forEach(t => t.stop()); this.localStream = null; }
    if (this.remoteAudio) { this.remoteAudio.srcObject = null; this.remoteAudio.remove(); this.remoteAudio = null; }
    this.roundId = 0;
  }
}

export const gameVoice = new GameVoiceMesh();
