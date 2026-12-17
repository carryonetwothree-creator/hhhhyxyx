/**
 * home.js — 首页（对齐 HomeScreen.kt）
 * 顶部：头像 + 你好昵称 + 用户号(点击复制) + 宠物插画
 * 主体：我的小空间 标题 + 2x2 大圆角模块卡片（彩色图标块 + 标题 + 副标题 + 右上宠物）
 * 底部：积分胶囊。顺序固定：好友 | 动态空间 / 游戏 | 我的
 * 仅 UI 呈现，不改动任何好友/麻将业务逻辑。
 */
import { h, avatar, clear } from '../ui.js';
import { store } from '../store.js';
import { router } from '../router.js';
import { Session } from '../config.js';
import { toast } from '../ui.js';
import { petEl } from '../pet.js';

const MODULES = [
  { key: 'friends', title: '消息', sub: '聊天与好友', ico: '💬', tone: 'pink',     badge: 'req',  go: 'friends' },
  { key: 'moments', title: '动态空间', sub: '记录可爱瞬间', ico: '💗', tone: 'lavender', badge: '', go: 'moments' },
  { key: 'games',   title: '游戏', sub: '一起来打麻将', ico: '🀄', tone: 'mint',     badge: '', go: 'gameLobby' },
  { key: 'mine',    title: '我的', sub: '资料与设置', ico: '🙂', tone: 'butter',   badge: '', go: 'settings' }
];

export function renderHome() {
  const page = h('div', { class: 'page home-page' });

  function draw() {
    clear(page);
    const user = Session.user || {};
    const reqCount = store.get('requestCount') || 0;
    const unread = store.get('unread') || {};
    const chatUnread = Object.values(unread).reduce((a, b) => a + (Number(b) || 0), 0);
    const petA = (user.nickname || '').length % 20;
    const petB = (petA + 7) % 20;

    // 顶部：头像 + 你好 + 用户号(点击复制) + 宠物
    const copyNo = async () => {
      const no = user.userNo;
      if (!no) { toast('暂无用户号'); return; }
      try {
        if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(String(no));
        else {
          const ta = document.createElement('textarea');
          ta.value = String(no); document.body.appendChild(ta); ta.select();
          document.execCommand('copy'); ta.remove();
        }
        toast('用户号已复制：' + no);
      } catch (e) { toast('复制失败，用户号：' + no); }
    };
    const head = h('div', { class: 'home-head' },
      avatar(user.avatarUrl, user.nickname || '我', 52),
      h('div', { class: 'home-head-info' },
        h('div', { class: 'home-hello' }, '你好，' + (user.nickname || '小伙伴')),
        h('button', { class: 'home-userno', onclick: copyNo },
          h('span', {}, '用户号 ' + (user.userNo || '------')),
          h('span', { class: 'copy-hint' }, '点击复制')
        )
      ),
      petEl(petA, 'home-head-pet')
    );
    page.appendChild(head);

    // 标题区
    page.appendChild(h('div', { class: 'home-section-title' },
      h('div', { class: 'hst-main' }, '我的小空间'),
      h('div', { class: 'hst-sub' }, '选一个角落逛逛吧')
    ));

    // 2x2 大卡片，撑满剩余空间
    const grid = h('div', { class: 'home-cards' });
    MODULES.forEach((m, idx) => {
      const badge = m.badge === 'req' ? reqCount : 0;
      const card = h('button', { class: 'home-card tone-' + m.tone, onclick: () => router.navigate(m.go) },
        petEl(idx % 2 === 0 ? petA : petB, 'home-card-pet'),
        h('div', { class: 'home-card-body' },
          h('div', { class: 'home-card-ico' }, m.ico),
          h('div', { class: 'home-card-title' }, m.title),
          h('div', { class: 'home-card-sub' }, m.sub)
        ),
        badge > 0 ? h('span', { class: 'home-card-badge' }, badge > 99 ? '99+' : String(badge)) : null
      );
      grid.appendChild(card);
    });
    page.appendChild(grid);

    // 积分胶囊（对齐安卓底部积分展示）
    page.appendChild(h('div', { class: 'home-points' },
      h('span', { class: 'home-points-ico' }, '⭐'),
      h('span', {}, '当前积分 ' + (store.get('points') || 10000))
    ));
  }

  draw();
  const off = store.subscribe('badges', draw);
  const off2 = store.subscribe('requestCount', draw);
  const off3 = store.subscribe('unread', draw);
  const off4 = store.subscribe('points', draw);
  page._cleanup = () => { off(); off2(); off3(); off4(); };
  return page;
}
