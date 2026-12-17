/**
 * login.js — 登录 / 注册页（对齐 LoginScreen.kt + RegisterScreen.kt）
 * 功能：记住账号密码自动填充、登录防抖、单点登录由全局处理。
 */
import { h, toast, clear } from '../ui.js';
import { Session, Config } from '../config.js';
import { api, resetUnauthorizedGate } from '../api.js';
import { store } from '../store.js';
import { router } from '../router.js';
import { connectAll } from '../ws.js';

/** 登录成功后统一处理：存会话、连 WS、拉基础数据、进首页 */
export async function onLoginSuccess(auth) {
  resetUnauthorizedGate();
  Session.save(auth.token, auth.user);
  store.set('user', auth.user);
  connectAll(auth.token);
  // 异步拉取基础数据（失败不影响进入主页）
  refreshBaseData();
  router.reset('home');
}

export async function refreshBaseData() {
  const reqAt = Date.now();
  const [friends, reqCount, convs, unread, points, blacklist] = await Promise.all([
    api.friends().catch(() => []),
    api.friendRequestCount().catch(() => 0),
    api.conversations().catch(() => []),
    api.unread().catch(() => ({})),
    api.gamePoints().catch(() => 10000),
    api.blacklist().catch(() => [])
  ]);
  store.patch({
    friends: friends || [],
    requestCount: Number(reqCount || 0),
    conversations: convs || [],
    points: Number(points || 10000),
    blacklist: blacklist || []
  });
  // 未读单独合并：避免"刚已读的会话数字被旧快照复活"
  store.mergeUnread(unread, reqAt);
}

export function renderLogin() {
  let mode = 'login';
  const page = h('div', { class: 'page auth-page' });

  function draw() {
    clear(page);
    const isLogin = mode === 'login';
    const accountInput = h('input', { class: 'input', type: 'text', placeholder: '账号', value: isLogin ? Session.savedAccount : '', autocomplete: 'username' });
    const passInput = h('input', { class: 'input', type: 'password', placeholder: '密码', value: isLogin ? Session.savedPassword : '', autocomplete: isLogin ? 'current-password' : 'new-password' });
    let nicknameInput, genderSel;
    const submitBtn = h('button', { class: 'btn primary block', style: { marginTop: '18px' } }, isLogin ? '登录' : '注册');
    let busy = false;

    submitBtn.addEventListener('click', async () => {
      if (busy) return;
      const account = accountInput.value.trim();
      const password = passInput.value;
      if (!account || !password) { toast('请填写账号和密码'); return; }
      busy = true; submitBtn.disabled = true;
      submitBtn.textContent = isLogin ? '登录中…' : '注册中…';
      try {
        if (isLogin) {
          const auth = await api.login({ account, password });
          Session.rememberCredentials(account, password);
          toast('登录成功');
          await onLoginSuccess(auth);
        } else {
          const nickname = nicknameInput.value.trim();
          if (!nickname) { toast('请填写昵称'); busy = false; submitBtn.disabled = false; submitBtn.textContent = '注册'; return; }
          await api.register({ account, password, nickname, gender: genderSel.value });
          Session.rememberCredentials(account, password);
          toast('注册成功，请登录');
          mode = 'login'; draw();
        }
      } catch (e) {
        toast(e.message || '操作失败');
        busy = false; submitBtn.disabled = false; submitBtn.textContent = isLogin ? '登录' : '注册';
      }
    });

    const cardChildren = [
      h('label', { class: 'field' }, '账号'),
      accountInput,
      h('label', { class: 'field' }, '密码'),
      passInput
    ];
    if (!isLogin) {
      nicknameInput = h('input', { class: 'input', type: 'text', placeholder: '昵称' });
      // 显示中文，提交后端枚举值 MALE/FEMALE（与 RegisterScreen.kt 一致）
      genderSel = h('select', { class: 'input' }, h('option', { value: 'FEMALE' }, '女'), h('option', { value: 'MALE' }, '男'));
      cardChildren.push(h('label', { class: 'field' }, '昵称'), nicknameInput, h('label', { class: 'field' }, '性别'), genderSel);
    }
    cardChildren.push(submitBtn);

    page.appendChild(h('img', { class: 'auth-logo', src: 'icons/icon-192.png', alt: '' }));
    page.appendChild(h('h1', { class: 'auth-title' }, '私人空间'));
    page.appendChild(h('p', { class: 'auth-sub' }, '好友 · 动态 · 麻将，一处安放'));
    page.appendChild(h('div', { class: 'auth-card' }, ...cardChildren));
    page.appendChild(h('div', {
      class: 'auth-switch',
      onclick: () => { mode = isLogin ? 'register' : 'login'; draw(); }
    }, isLogin ? '还没有账号？点此注册' : '已有账号？点此登录'));
    page.appendChild(h('div', {
      style: { textAlign: 'center', marginTop: '20px', fontSize: '12px', color: '#9A8A8A' },
      onclick: () => router.navigate('settings', { fromLogin: true })
    }, '服务器设置：' + Config.display()));
  }
  draw();
  return page;
}
