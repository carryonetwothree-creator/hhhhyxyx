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
