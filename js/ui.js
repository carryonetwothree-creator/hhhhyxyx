/**
 * ui.js — 通用 UI 工具与组件
 * 对应 Kotlin: Common.kt + 各处时间格式化/头像/气泡逻辑
 */

import { Session } from './config.js';
import { api } from './api.js';

/** 快捷 DOM 构建：h(tag, props, ...children) */
export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'html') el.innerHTML = v;
    else if (k === 'ref') { /* 由调用方持有 */ }
    else if (k === 'value') el.value = v;
    else if (k === 'checked') el.checked = !!v;
    else if (k === 'disabled') el.disabled = !!v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  const append = c => {
    if (c == null || c === false) return;
    if (Array.isArray(c)) { c.forEach(append); return; }
    el.appendChild(c instanceof Node ? c : document.createTextNode(String(c)));
  };
  children.forEach(append);
  return el;
}

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
export function clear(el) { while (el && el.firstChild) el.removeChild(el.firstChild); return el; }

/** 头像：固定圆形，不因长文本挤压（历史 BUG 防护） */
export function avatar(url, name = '', size = 40) {
  const wrap = h('div', { class: 'avatar', style: { width: size + 'px', height: size + 'px', flex: '0 0 ' + size + 'px' } });
  const ch = (name || '?').trim().charAt(0).toUpperCase();
  if (url && api.fileUrl) {
    const img = h('img', { src: api.fileUrl(url), alt: '', loading: 'lazy' });
    img.onerror = () => { img.remove(); wrap.appendChild(h('span', {}, ch)); };
    wrap.appendChild(img);
  } else {
    wrap.appendChild(h('span', {}, ch));
  }
  return wrap;
}

/** 时间格式化：归一化 ISO，与 Kotlin 的 .replace('T',' ').substringBefore('.') 一致 */
export function timePart(raw) {
  if (!raw) return '';
  let s = String(raw).replace('T', ' ').replace(/\..*$/, '').trim();
  if (s.length < 16) return s;
  return s.slice(5, 16); // MM-dd HH:mm
}
export function fullTime(raw) {
  if (!raw) return '';
  return String(raw).replace('T', ' ').replace(/\..*$/, '').trim();
}

/** 长串断行：连续 >20 字符插入零宽空格（与 Android wrapLongWords 一致） */
export function wrapLongWords(text) {
  const s = String(text ?? '');
  if (s.length < 20) return s;
  let out = '', run = 0;
  for (const ch of s) {
    if (/\s/.test(ch)) { run = 0; out += ch; }
    else {
      run++;
      if (run > 20) { out += '\u200B'; run = 1; }
      out += ch;
    }
  }
  return out;
}

/** Toast：轻量提示 */
let toastTimer = null;
export function toast(msg, ms = 2200) {
  let box = $('#toast-box');
  if (!box) { box = h('div', { id: 'toast-box', class: 'toast-box' }); document.body.appendChild(box); }
  box.textContent = msg;
  box.classList.add('show');
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => box.classList.remove('show'), ms);
}

/** 确认弹窗：返回 Promise<boolean> */
export function confirmBox(title, message, opts = {}) {
  return new Promise(resolve => {
    const mask = h('div', { class: 'modal-mask' });
    const card = h('div', { class: 'modal-card' },
      h('h3', {}, title || '提示'),
      h('p', {}, message || ''),
      h('div', { class: 'modal-actions' },
        h('button', { class: 'btn ghost', onclick: () => { mask.remove(); resolve(false); } }, opts.cancelText || '取消'),
        h('button', { class: 'btn danger', onclick: () => { mask.remove(); resolve(true); } }, opts.okText || '确定')
      )
    );
    mask.appendChild(card);
    mask.addEventListener('click', e => { if (e.target === mask) { mask.remove(); resolve(false); } });
    document.body.appendChild(mask);
  });
}

/** 通用输入弹窗：返回 Promise<string|null> */
export function promptBox(title, defaultValue = '', opts = {}) {
  return new Promise(resolve => {
    const mask = h('div', { class: 'modal-mask' });
    const input = h('input', { class: 'input', type: opts.type || 'text', value: defaultValue, placeholder: opts.placeholder || '' });
    const done = val => { mask.remove(); resolve(val); };
    const card = h('div', { class: 'modal-card' },
      h('h3', {}, title || ''),
      input,
      h('div', { class: 'modal-actions' },
        h('button', { class: 'btn ghost', onclick: () => done(null) }, '取消'),
        h('button', { class: 'btn primary', onclick: () => done(input.value) }, opts.okText || '确定')
      )
    );
    mask.appendChild(card);
    setTimeout(() => input.focus(), 50);
    document.body.appendChild(mask);
  });
}

/** 底部操作单选项弹窗：返回 Promise<string|null>（value） */
export function actionSheet(title, items) {
  return new Promise(resolve => {
    const mask = h('div', { class: 'modal-mask sheet-mask' });
    const sheet = h('div', { class: 'action-sheet' }, h('div', { class: 'sheet-title' }, title || ''));
    items.forEach(it => {
      sheet.appendChild(h('button', {
        class: 'sheet-item' + (it.danger ? ' danger' : ''),
        onclick: () => { mask.remove(); resolve(it.value); }
      }, it.label));
    });
    sheet.appendChild(h('button', { class: 'sheet-item cancel', onclick: () => { mask.remove(); resolve(null); } }, '取消'));
    mask.appendChild(sheet);
    mask.addEventListener('click', e => { if (e.target === mask) { mask.remove(); resolve(null); } });
    document.body.appendChild(mask);
  });
}

/** 页面容器头部 */
export function header(title, backFn, right) {
  return h('div', { class: 'page-header' },
    backFn ? h('button', { class: 'icon-btn back', onclick: backFn }, '‹') : h('span', { style: { width: '32px' } }),
    h('div', { class: 'page-title' }, title),
    right || h('span', { style: { width: '32px' } })
  );
}

/** 空状态 */
export function empty(text) {
  return h('div', { class: 'empty-state' }, h('div', { class: 'empty-emoji' }, '最长'), h('p', {}, text || '暂无内容'));
}

/** 加载中 */
export function loading(text = '加载中…') {
  return h('div', { class: 'loading-state' }, h('div', { class: 'spinner' }), h('span', {}, text));
}

/** 防抖 */
export function debounce(fn, ms = 300) {
  let t;
  return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
}
