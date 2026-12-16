/**
 * home.js — 首页四宫格（对齐 HomeScreen.kt）
 * 顺序固定：好友 | 动态空间 / 游戏 | 我的（用户此前明确要求）
 */
import { h, avatar, clear } from '../ui.js';
import { store } from '../store.js';
import { router } from '../router.js';
import { Session } from '../config.js';

export function renderHome() {
  const page = h('div', { class: 'page' });

  function draw() {
    clear(page);
    const user = Session.user || {};
    const reqCount = store.get('requestCount') || 0;
    const unread = store.get('unread') || {};
    const chatUnread = Object.values(unread).reduce((a, b) => a + (Number(b) || 0), 0);

    // 顶栏：头像 + 昵称 + 设置入口
    page.appendChild(h('div', { class: 'page-header' },
      avatar(user.avatarUrl, user.nickname || '我', 36),
      h('div', { class: 'page-title', style: { textAlign: 'left', paddingLeft: '8px' } }, '你好，' + (user.nickname || '朋友')),
      h('button', { class: 'icon-btn', onclick: () => router.navigate('settings') }, '⚙')
    ));

    const tile = (cls, emoji, label, badge, go) => h('div', { class: 'tile-wrap' },
      h('button', { class: 'home-tile ' + cls, onclick: go },
        h('span', { class: 'emoji' }, emoji),
        h('span', { class: 'label' }, label)
      ),
      badge > 0 ? h('span', { class: 'home-badge' }, badge > 99 ? '99+' : String(badge)) : null
    );

    page.appendChild(h('div', { class: 'home-grid' },
      tile('t1', '👥', '好友', reqCount, () => router.navigate('friends')),
      tile('t2', '💫', '动态空间', 0, () => router.navigate('moments')),
      tile('t3', '🀄', '游戏', 0, () => router.navigate('gameLobby')),
      tile('t4', '🙂', '我的', 0, () => router.navigate('settings'))
    ));

    // 积分展示
    page.appendChild(h('div', { style: { textAlign: 'center', marginTop: '8px', color: '#9A8A8A', fontSize: '13px' } },
      '当前积分：' + (store.get('points') || 10000)));
  }

  draw();
  // 订阅徽标变化实时刷新
  const off = store.subscribe('badges', draw);
  const off2 = store.subscribe('requestCount', draw);
  const off3 = store.subscribe('unread', draw);
  page._cleanup = () => { off(); off2(); off3(); };
  return page;
}
