/**
 * router.js — 轻量 SPA 路由（对应 Navigation Compose）
 * 单页容器 #app，页面为 render(params) => HTMLElement。
 * 支持 navigate/pop/replace/reset，浏览器返回键。
 */

import { clear, h } from './ui.js';

class Router {
  constructor() {
    this.root = null;
    this.stack = [];          // [{name, render, params, el}]
    this.onChange = null;
    this._popStateBound = false;
    this._mounted = null;     // 当前挂载的页面元素（用于切页时调用 _cleanup 清理订阅/定时器）
    this._skipPop = false;    // pop() 主动触发 history.back() 时，避免 popstate 重复弹栈
  }

  init(rootId = 'app') {
    this.root = document.getElementById(rootId);
    if (!this._popStateBound) {
      window.addEventListener('popstate', () => {
        // 若是页面内返回按钮触发的 history.back()，pop() 已自行弹栈+渲染，这里跳过
        if (this._skipPop) {
          this._skipPop = false;
          if (this._skipTimer) { clearTimeout(this._skipTimer); this._skipTimer = null; }
          return;
        }
        // 用户按浏览器/IOS 返回键：弹栈并渲染
        if (this.stack.length > 1) { this.stack.pop(); this._renderTop(false); }
      });
      this._popStateBound = true;
    }
  }

  register(name, renderFn) {
    this._pages = this._pages || {};
    this._pages[name] = renderFn;
  }

  /** 入栈。singleTop=true 时若栈顶同名则替换，避免 HTTP+WS 双路径重复入栈（历史踩坑） */
  navigate(name, params = {}, opts = {}) {
    const render = this._pages[name];
    if (!render) { console.error('未注册页面: ' + name); return; }
    if (opts.reset) this.stack = [];
    if (opts.singleTop && this.stack.length && this.stack[this.stack.length - 1].name === name) {
      this.stack.pop();
    }
    this.stack.push({ name, render, params });
    history.pushState({ depth: this.stack.length }, '');
    this._renderTop(true);
  }

  /** 回退到上一页（页面内返回按钮用） */
  pop() {
    if (this.stack.length <= 1) {
      // 栈底：用 replaceState 回到首页，避免 history 与栈错位
      if (this.stack.length === 1) this._renderTop(false);
      return false;
    }
    this.stack.pop();
    this._renderTop(false);       // 只渲染一次
    // 同步浏览器历史，但屏蔽随之而来的 popstate（防止二次弹栈）
    this._skipPop = true;
    try { history.back(); } catch (e) {}
    if (this._skipTimer) clearTimeout(this._skipTimer);
    this._skipTimer = setTimeout(() => { this._skipPop = false; }, 500); // 兜底：无历史时自动清标志
    return true;
  }

  /** 清栈并进入（退出登录/被踢/退出牌桌回大厅用） */
  reset(name, params = {}) {
    this.navigate(name, params, { reset: true });
    // 重置 history 深度标记
    history.replaceState({ depth: 1 }, '');
  }

  /** 替换当前页（不留返回） */
  replace(name, params = {}) {
    const render = this._pages[name];
    if (!render) return;
    if (this.stack.length) this.stack.pop();
    this.stack.push({ name, render, params });
    history.replaceState({ depth: this.stack.length }, '');
    this._renderTop(false);
  }

  current() { return this.stack.length ? this.stack[this.stack.length - 1] : null; }

  _renderTop(scrollTop = true) {
    if (!this.root) return;
    const top = this.current();
    if (!top) return;
    // 关键：先清理旧页的 WS 订阅/定时器，防止多次进出页面后订阅累积、消息重复处理
    if (this._mounted && typeof this._mounted._cleanup === 'function') {
      try { this._mounted._cleanup(); } catch (e) { console.error('清理页面失败', e); }
    }
    this._mounted = null;
    clear(this.root);
    let el;
    try { el = top.render(top.params); } catch (e) {
      console.error('渲染页面失败', top.name, e);
      el = h('div', { class: 'empty-state' }, h('p', {}, '页面加载失败: ' + (e.message || e)));
    }
    top.el = el;
    this._mounted = el;
    this.root.appendChild(el);
    if (scrollTop) this.root.scrollTop = 0;
    if (typeof this.onChange === 'function') this.onChange(top.name, top.params);
  }
}

export const router = new Router();
