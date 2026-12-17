/**
 * config.js — 服务器地址配置 + 会话状态
 * 对应 Kotlin: ServerConfig.kt + ApiClient.kt 的 object Session
 *
 * 关键设计（迁移友好）：
 * - 同源部署时自动用当前 origin（PWA 放在后端 static 目录）。
 * - 独立托管时用户在「服务器设置」里填后端地址，存 localStorage，ws 地址自动推导。
 * - 换服务器无需重装，改完重新登录即可 —— 与 Android 版行为一致。
 */

const LS_SERVER = 'private_space_server';
const LS_SESSION = 'private_space';
const DEFAULT_BASE = ''; // 空 = 用当前 origin（同源部署）

// 动态地址簿：GitHub 公开仓库的 server-url.json。
// APP 启动读取它自动跟随最新隧道地址，无需重装/手改。
// 与 Android 版 BuildConfig.SERVER_BOOK_URL 保持一致。
const SERVER_BOOK_URL = 'https://cdn.jsdelivr.net/gh/carryonetwothree-creator/hhhhyxyx@main/server-url.json';
const SERVER_BOOK_RAW = 'https://raw.githubusercontent.com/carryonetwothree-creator/hhhhyxyx/main/server-url.json';
// 即时源：GitHub Contents API，raw+json 头直接返回文件内容，push 后立即生效（无 CDN 传播延迟）。
// 未认证限 60 次/小时，APP 每次启动只读一次，够用；失败自动回退上面的 CDN/raw。
const SERVER_BOOK_API = 'https://api.github.com/repos/carryonetwothree-creator/hhhhyxyx/contents/server-url.json?ref=main';
const LS_BOOK = 'private_space_server_book'; // 地址簿上次成功读取的地址（离线兜底）

export const Config = {
  _base: '',
  _ws: '',

  /** 启动早期调用，加载已保存地址 */
  init() {
    const p = this._read(LS_SERVER, {});
    if (p.base) {
      // 用户手动设置过：最高优先级
      this._base = p.base;
      this._ws = p.ws || '';
    } else {
      // 未手动设置：优先用地址簿上次成功读取的地址（离线也能用），否则用 origin
      const b = this._read(LS_BOOK, {});
      this._base = b.base || DEFAULT_BASE;
      this._ws = b.ws || '';
    }
    this._recompute();
  },

  /**
   * 从动态地址簿拉取最新地址。仅当未手动设置时生效。
   * 读取顺序（越靠前越即时）：
   *   1) GitHub Contents API（raw+json，push 后立即生效；未认证 60 次/小时）
   *   2) jsDelivr CDN（分钟级传播延迟但常年可用）
   *   3) GitHub raw（最后兜底）
   * 任一源成功即停止；全部失败静默忽略（用现有地址）。
   */
  async refreshFromBook() {
    if (this.isCustomized()) return false;
    // 同源部署（非 github.io 静态站）：当前 origin 就是后端，直接用它，不被地址簿覆盖。
    // 这样从 IPv6 直连地址 / 局域网地址打开时，能保持国内高速线路而不是被切回 Cloudflare。
    // github.io 静态站没有后端，才必须从地址簿读取。
    if (!this._isStaticHost() && this._base) return false;
    const sources = [
      { url: SERVER_BOOK_API, api: true },
      { url: SERVER_BOOK_URL, api: false },
      { url: SERVER_BOOK_RAW, api: false },
    ];
    for (const src of sources) {
      try {
        // cache-buster 绕开任意中间缓存
        const sep = src.url.includes('?') ? '&' : '?';
        const url = src.url + sep + '_t=' + Date.now();
        const ctl = new AbortController();
        const timer = setTimeout(() => ctl.abort(), 8000);
        const opts = { cache: 'no-store', signal: ctl.signal };
        if (src.api) opts.headers = { 'Accept': 'application/vnd.github.raw+json' };
        let resp;
        try {
          resp = await fetch(url, opts);
        } finally {
          clearTimeout(timer);
        }
        if (!resp.ok) continue;
        const j = await resp.json();
        const base = String(j.base || '').trim().replace(/\/+$/, '');
        if (!base) continue;
        const ws = String(j.ws || '').trim() ||
          (base.startsWith('https') ? 'wss://' : 'ws://') + new URL(base).host + '/ws/chat';
        const normalizedBase = base + '/';
        this._write(LS_BOOK, { base: normalizedBase, ws });
        this._base = normalizedBase;
        this._ws = ws;
        this._recompute();
        return true;
      } catch (e) {
        // 尝试下一个地址源
      }
    }
    return false;
  },

  /** 同源部署默认地址：当前协议+主机。ws 推导 http->ws, https->wss */
  originBase() {
    const proto = location.protocol === 'https:' ? 'https' : 'http';
    return `${proto}://${location.host}/`;
  },

  /** 是否为 GitHub Pages 静态托管（该域名下没有后端，不能作为 API 地址） */
  _isStaticHost() {
    return /(^|\.)github\.io$/i.test(location.hostname);
  },

  _recompute() {
    // 未自定义 base：同源部署时当前 origin 就是后端，可直接用。
    // 但部署到 GitHub Pages（github.io）时，origin 是静态站、没有后端，
    // 绝不能当 API 地址兜底——那会把所有请求打到静态站导致全面失败。
    // 此时保持空，等待 refreshFromBook 从地址簿拿到真实隧道地址。
    if (!this._base && !this._isStaticHost()) this._base = this.originBase();
    // 静态站且地址簿暂未读到：base 仍为空，跳过推导，等 refreshFromBook 写入。
    if (!this._base) return;
    // 确保末尾斜杠
    if (!this._base.endsWith('/')) this._base += '/';
    // 未自定义 ws：从 base 推导 /ws/chat
    if (!this._ws) {
      const u = new URL(this._base);
      const wsProto = u.protocol === 'https:' ? 'wss:' : 'ws:';
      this._ws = `${wsProto}//${u.host}/ws/chat`;
    }
  },

  getBaseUrl() { this._recompute(); return this._base; },
  getWsUrl() { this._recompute(); return this._ws; },

  isCustomized() {
    const p = this._read(LS_SERVER, {});
    return !!(p.base && p.base.trim());
  },

  /**
   * 保存服务器地址。接受多种写法：
   *   192.168.1.5:8080 / http://192.168.1.5:8080 / https://chat.example.com
   * 同时推导 ws 地址（http->ws, https->wss），与 ServerConfig.save 一致。
   */
  save(input) {
    let host = String(input || '').trim().replace(/\/+$/, '');
    if (!host) throw new Error('服务器地址不能为空');
    if (!/:\/\//.test(host)) host = 'http://' + host;
    const u = new URL(host);
    if (!u.host) throw new Error('服务器地址格式不正确');
    const base = u.origin + '/';
    const wsProto = u.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = `${wsProto}//${u.host}/ws/chat`;
    this._write(LS_SERVER, { base, ws });
    this._base = base;
    this._ws = ws;
    return { base, ws };
  },

  resetToDefault() {
    // 清除手动设置与地址簿缓存，恢复为 origin / 下次启动重新拉取地址簿
    this._remove(LS_SERVER);
    this._remove(LS_BOOK);
    this._base = DEFAULT_BASE;
    this._ws = '';
    this._recompute();
  },

  display() { return this.getBaseUrl().replace(/\/$/, ''); },

  _read(k, def) {
    try { return JSON.parse(localStorage.getItem(k)) || def; } catch (e) { return def; }
  },
  _write(k, v) { localStorage.setItem(k, JSON.stringify(v)); },
  _remove(k) { localStorage.removeItem(k); }
};

/**
 * 会话状态：内存 + localStorage 持久化
 * 对应 Kotlin object Session（token/user/savedAccount/savedPassword）
 */
export const Session = {
  token: '',
  user: null,
  savedAccount: '',
  savedPassword: '',

  get isLoggedIn() { return !!this.token; },

  restore() {
    const p = this._read(LS_SESSION, {});
    this.token = p.token || '';
    this.user = p.user || null;
    if (!this.token) this.user = null;
    this.savedAccount = p.savedAccount || '';
    this.savedPassword = p.savedPassword || '';
  },

  save(token, user) {
    this.token = token;
    this.user = user;
    this._merge({ token, user });
  },

  updateUser(user) {
    this.user = user;
    this._merge({ user });
  },

  rememberCredentials(account, password) {
    this.savedAccount = account;
    this.savedPassword = password;
    this._merge({ savedAccount: account, savedPassword: password });
  },

  clear() {
    this.token = '';
    this.user = null;
    // 退出登录只清会话，保留已记住的账号密码（与 Android 一致）
    const p = this._read(LS_SESSION, {});
    delete p.token;
    delete p.user;
    localStorage.setItem(LS_SESSION, JSON.stringify(p));
  },

  _merge(patch) {
    const p = this._read(LS_SESSION, {});
    Object.assign(p, patch);
    localStorage.setItem(LS_SESSION, JSON.stringify(p));
  },
  _read(k, def) {
    try { return JSON.parse(localStorage.getItem(k)) || def; } catch (e) { return def; }
  }
};
