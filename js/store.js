/**
 * store.js — 全局状态中枢（对应 AppViewModel 的核心状态）
 * 极简发布订阅：组件订阅 key，状态变更时通知。
 */

import { Session } from './config.js';

class Store {
  constructor() {
    this.state = {
      user: null,
      friends: [],
      requests: [],
      requestCount: 0,
      conversations: [],
      unread: {},
      blacklist: [],
      points: 10000,
      // 全局弹窗状态
      gameInvite: null,     // {roomNo, fromName}
      callPrompt: null,     // {fromUid, fromNo, fromName, video}
      // 当前服务器显示
      serverDisplay: ''
    };
    this.subs = new Map();
  }

  get(k) { return this.state[k]; }
  set(k, v) {
    this.state[k] = v;
    if (k === 'user') Session.updateUser(v);
    this._notify(k, v);
  }
  patch(obj) { for (const [k, v] of Object.entries(obj)) this.set(k, v); }

  subscribe(key, fn) {
    if (!this.subs.has(key)) this.subs.set(key, new Set());
    this.subs.get(key).add(fn);
    return () => this.subs.get(key)?.delete(fn);
  }

  _notify(key, v) {
    (this.subs.get(key) || []).forEach(fn => { try { fn(v); } catch (e) { console.error(e); } });
    (this.subs.get('*') || []).forEach(fn => { try { fn(key, v); } catch (e) { console.error(e); } });
  }

  /** 刷新会话/未读/好友的便捷聚合（收到 friend_changed 等事件时调用） */
  refreshBadges() {
    this._notify('badges', null);
  }
}

export const store = new Store();

/**
 * 阅后销毁开关：按会话持久化（对齐安卓 DestroyedStore）。
 * key 形如 destroy:p:<peerNo> / destroy:g:<groupId>。
 * 开启时间 since 用于只隐藏"开启后产生"的新消息，避免误伤历史。
 */
export const DestroyMode = {
  _key(scope, id) { return 'private_space_destroy_' + scope + '_' + id; },
  isOn(scope, id) { try { return localStorage.getItem(this._key(scope, id)) === '1'; } catch (e) { return false; } },
  set(scope, id, on) {
    try { if (on) localStorage.setItem(this._key(scope, id), '1'); else localStorage.removeItem(this._key(scope, id)); } catch (e) {}
  },
  since(scope, id) {
    const k = this._key(scope, id) + '_since';
    let v = 0;
    try { v = Number(localStorage.getItem(k) || 0); } catch (e) {}
    if (!v || !isFinite(v)) { v = Date.now(); try { localStorage.setItem(k, String(v)); } catch (e) {} }
    return v;
  },
  /** 消息是否在开关开启之后产生（createdAt 兼容 ISO 字符串与毫秒) */
  isAfterStart(raw, since) {
    if (!raw) return true;
    const t = typeof raw === 'number' ? raw : Date.parse(String(raw).replace(' ', 'T'));
    return !isFinite(t) || t >= since - 1000;
  }
};
