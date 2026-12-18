/**
 * ws.js — 双通道 WebSocket（/ws/chat + /ws/game）
 * 对应 Kotlin: ChatSocket.kt + GameSocket.kt
 *
 * 关键防护（历史踩坑，必须保留）：
 * - 单例 + 连接代次(generation)：旧连接迟到的消息不得当当前会话处理，
 *   否则「登录后偶发掉登录」。
 * - 心跳 ping -> pong，指数退避重连防高频重试。
 * - token 变更/切服务器时主动断开旧连接。
 */

import { Config, Session } from './config.js';

class SocketChannel {
  constructor(path, label) {
    this.path = path;            // '/ws/chat' 或 '/ws/game'
    this.label = label;
    this.ws = null;
    this.token = '';
    this.url = '';
    this.opened = false;
    this.generation = 0;         // 连接代次
    this.retryTimer = null;
    this.heartbeatTimer = null;
    this.attempt = 0;
    this.onMessage = null;       // (obj|string) => void
    this.pendingSends = [];      // 未连接时排队的消息（通话信令等关键消息不能丢）
    // 注意：不要在此定义 onEvent 实例属性，否则会遮蔽 GameSocket 子类的 onEvent() 方法
  }

  connect(token = Session.token) {
    if (!token) return;
    const wantUrl = this._buildUrl(token);
    // 【致命 BUG 修复】旧逻辑只看内存标志 opened：iOS 切后台时 WS 被系统冻结/关闭，
    // onclose 未必触发，opened 仍是 true，回来后这里直接 return，永远不重连 —— 僵尸连接。
    // 必须同时校验底层 readyState 确实处在 OPEN，并且就是期望的 URL，才算已连接。
    if (this.opened && this.token === token && this.url === wantUrl
        && this.ws && this.ws.readyState === 1) return;
    this.token = token;
    this._clearRetry();
    this._open(token);
  }

  /** 前台/网络恢复时探活：连接不健康就立刻重建，健康则保持不动（避免无谓抖动） */
  resume() {
    if (!this.token) return;
    if (this.opened && this.ws && this.ws.readyState === 1) return;
    this._clearRetry();
    this._open(this.token);
  }

  _buildUrl(token) {
    // 用当前 ws 基址，把路径替换成本通道路径（配置里默认存 /ws/chat）
    const base = Config.getWsUrl();
    const u = new URL(base);
    u.pathname = this.path;
    u.search = '';
    u.searchParams.set('token', token);
    return u.toString();
  }

  _open(token) {
    const url = this._buildUrl(token);
    this.url = url;
    this.opened = false;
    const gen = ++this.generation;
    try { if (this.ws) this.ws.close(); } catch (e) {}

    let ws;
    try { ws = new WebSocket(url); } catch (e) { this._scheduleRetry(token); return; }
    this.ws = ws;

    ws.onopen = () => {
      if (gen !== this.generation) { try { ws.close(); } catch (e) {} return; }
      this.opened = true;
      this.attempt = 0;
      this._clearRetry();
      ws.send('ping');
      this._startHeartbeat(gen);
      // 连接刚就绪：把断线期间排队的通话信令补发出去，避免"点了呼叫对方毫无反应"。
      this._flushPending();
    };

    ws.onmessage = ev => {
      // 防串话：只接受当前代、当前 socket 的消息
      if (gen !== this.generation || ws !== this.ws) return;
      const text = ev.data;
      if (!text || text === 'pong' || String(text).includes('"pong"')) return;
      let obj = text;
      try { obj = JSON.parse(text); } catch (e) { /* 保留原始字符串 */ }
      if (typeof this.onMessage === 'function') this.onMessage(obj, text);
    };

    const lost = () => {
      if (gen !== this.generation) return;
      this.opened = false;
      this._stopHeartbeat();
      if (this.token === token) this._scheduleRetry(token);
    };
    ws.onclose = lost;
    ws.onerror = () => { /* onclose 会跟进，统一在那里重连 */ };
  }

  _startHeartbeat(gen) {
    this._stopHeartbeat();
    this.heartbeatTimer = setInterval(() => {
      if (gen !== this.generation) return;
      // 心跳必须探活：连接已关闭/半开时不能只是跳过，而要主动重建，
      // 否则后台被系统掐断的连接会一直是僵尸态（flag=true 但 readyState!=1）。
      if (!this.opened || !this.ws || this.ws.readyState !== 1) {
        if (this.token) { this._clearRetry(); this._open(this.token); }
        return;
      }
      try { this.ws.send('ping'); } catch (e) {
        this.opened = false;
        if (this.token) { this._clearRetry(); this._open(this.token); }
      }
    }, 25000);
  }
  _stopHeartbeat() {
    if (this.heartbeatTimer) { clearInterval(this.heartbeatTimer); this.heartbeatTimer = null; }
  }
  _scheduleRetry(token) {
    this._clearRetry();
    this.retryTimer = setTimeout(() => {
      if (this.token && this.token === token && !this.opened) this._open(token);
    }, Math.min(2000 * Math.pow(2, Math.min(this.attempt++, 3)), 15000));
  }
  _clearRetry() {
    if (this.retryTimer) { clearTimeout(this.retryTimer); this.retryTimer = null; }
  }

  sendJson(obj) {
    if (this.opened && this.ws && this.ws.readyState === 1) {
      try { this.ws.send(typeof obj === 'string' ? obj : JSON.stringify(obj)); return true; } catch (e) {}
    }
    return false;
  }

  /**
   * 关键信令（通话邀请/应答/SDP/ICE）在 WS 未就绪时不能静默丢弃：排队，连上后补发。
   * 最多保留 20 条，防止极端情况下无限堆积。
   */
  sendJsonWhenReady(obj) {
    if (this.sendJson(obj)) return true;
    if (this.pendingSends.length < 20) this.pendingSends.push(obj);
    // 尚未连接时主动触发一次连接（有 token 才行），加速补发。
    if (!this.opened && this.token) this.resume();
    return false;
  }

  _flushPending() {
    const queue = this.pendingSends.slice();
    this.pendingSends.length = 0;
    for (const obj of queue) this.sendJson(obj);
  }

  disconnect() {
    this.generation++;
    this._clearRetry();
    this._stopHeartbeat();
    this.opened = false;
    this.token = '';
    this.url = '';
    this.pendingSends.length = 0;
    try { if (this.ws) this.ws.close(1000, 'bye'); } catch (e) {}
    this.ws = null;
  }
}

/** 聊天通道：分发聊天消息/业务事件/销毁/踢下线/通话信令 */
export class ChatSocket extends SocketChannel {
  constructor() {
    super('/ws/chat', 'chat');
    // 事件订阅：{ incoming:[], events:[], destroyed:[], kicked:[], signals:[] }
    this.subs = { incoming: [], events: [], destroyed: [], kicked: [], signals: [] };
    this.onMessage = (obj, text) => this._dispatch(obj);
  }
  on(type, fn) { if (this.subs[type]) this.subs[type].push(fn); }
  _emit(type, v) { (this.subs[type] || []).forEach(fn => { try { fn(v); } catch (e) { console.error(e); } }); }

  _dispatch(obj) {
    if (typeof obj !== 'object' || obj === null) return;
    if (obj.type === 'destroy' && obj.id) { this._emit('destroyed', Number(obj.id)); return; }
    if (obj.type === 'kicked') {
      // 单点登录：先清 token 防自动重连（与 Kotlin 一致）
      this.token = '';
      this._emit('kicked', null);
      return;
    }
    if (['rtc_signal', 'call_invite', 'call_answer', 'call_hangup'].includes(obj.type)) {
      this._emit('signals', obj);
      return;
    }
    if (obj.event) { this._emit('events', String(obj.event)); return; }
    // 普通聊天消息：必须有 id>0
    if (Number(obj.id) > 0) this._emit('incoming', obj);
  }

  /** 发送 WebRTC 信令（SDP/ICE/呼叫控制）：WS 未就绪时排队补发，绝不静默丢弃 */
  signal(type, to, data, extra = {}) {
    return this.sendJsonWhenReady({ type, to, data, ...extra });
  }
}

/** 游戏通道：推送只有事件标识，收到后重新拉权威状态 */
export class GameSocket extends SocketChannel {
  constructor() {
    super('/ws/game', 'game');
    this.listeners = [];
    this.onMessage = (obj, text) => {
      const value = (obj && typeof obj === 'object') ? obj : { raw: text };
      this.listeners.forEach(fn => { try { fn(value); } catch (e) { console.error(e); } });
    };
  }
  onEvent(fn) { this.listeners.push(fn); }
}

export const chatSocket = new ChatSocket();
export const gameSocket = new GameSocket();

/** 统一连接/断开（登录成功/退出时调用） */
export function connectAll(token = Session.token) {
  chatSocket.connect(token);
  gameSocket.connect(token);
}
export function disconnectAll() {
  chatSocket.disconnect();
  gameSocket.disconnect();
}

/**
 * 前台/网络恢复时统一探活重连。
 * iOS 从后台切回时 WebSocket 常被系统静默掐断且不会触发 onclose，
 * 必须靠 visibilitychange / pageshow / online 主动触发健康检查。
 * 只在已登录时动作；用 token 当前值，避免用到退出后残留的旧 token。
 */
export function resumeAll() {
  if (!Session.token) return;
  chatSocket.resume();
  gameSocket.resume();
}

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) resumeAll();
  });
  window.addEventListener('pageshow', () => { if (!document.hidden) resumeAll(); });
  window.addEventListener('online', resumeAll);
}
