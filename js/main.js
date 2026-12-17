/**
 * main.js — PWA 应用入口
 * 职责：初始化配置/会话、注册路由、注册 Service Worker、
 *       挂接全局 WS 事件（单点登录/好友变更/游戏邀请/来电）、恢复会话。
 */

import { Config, Session } from './config.js';
import { setUnauthorizedHandler } from './api.js';
import { store } from './store.js';
import { router } from './router.js';
import { h, toast, confirmBox, clear } from './ui.js';
import { chatSocket, gameSocket, connectAll, disconnectAll } from './ws.js';

import { renderLogin, refreshBaseData } from './pages/login.js';
import { renderHome } from './pages/home.js';
import { renderFriends, renderAddFriend } from './pages/friends.js';
import { renderSettings, renderEditProfile } from './pages/settings.js';
import { renderChat } from './pages/chat.js';
import { renderGroupList, renderGroupChat, renderCreateGroup, renderGroupDetail, renderGroupAddMember } from './pages/group.js';
import { renderMoments, renderPublishMoment, renderMomentDetail } from './pages/moments.js';
import { renderGameLobby, renderGameRules, renderCreateRoom, renderRoom, renderTable, renderTableChat } from './pages/game.js';
import { renderCall } from './pages/call.js';

// ===== 注册 Service Worker（iOS 添加到主屏幕 + 离线壳） =====
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  });
}

// ===== 初始化 =====
Config.init();
Session.restore();
store.set('user', Session.user);

// ===== 注册路由 =====
const routes = {
  login: renderLogin,
  home: renderHome,
  friends: renderFriends,
  addFriend: renderAddFriend,
  settings: renderSettings,
  editProfile: renderEditProfile,
  chat: renderChat,
  groupList: renderGroupList,
  groupChat: renderGroupChat,
  createGroup: renderCreateGroup,
  groupDetail: renderGroupDetail,
  groupAddMember: renderGroupAddMember,
  moments: renderMoments,
  publishMoment: renderPublishMoment,
  momentDetail: renderMomentDetail,
  gameLobby: renderGameLobby,
  gameRules: renderGameRules,
  createRoom: renderCreateRoom,
  room: renderRoom,
  table: renderTable,
  tableChat: renderTableChat,
  call: renderCall
};
Object.entries(routes).forEach(([name, fn]) => router.register(name, fn));

// ===== 底部主导航（五个主页面常驻，对齐安卓底部Tab） =====
const TAB_ROUTES = ['home', 'friends', 'moments', 'gameLobby', 'settings'];
const TABS = [
  { route: 'home', ico: '🏠', label: '首页' },
  { route: 'friends', ico: '👥', label: '好友' },
  { route: 'moments', ico: '💫', label: '动态' },
  { route: 'gameLobby', ico: '🀄', label: '游戏' },
  { route: 'settings', ico: '🙂', label: '我的' }
];
function badgeFor(route) {
  if (route === 'friends') {
    // 对齐安卓：底部"好友/消息"入口角标 = 未读消息数。
    // 历史 BUG：曾把"好友申请数(requestCount)"也加进来，导致没有未读消息时仍显示红点 N，
    // 用户误以为"有消息却看不到"。好友申请数在好友页"申请"tab 内单独显示(N)，语义清晰。
    return Object.values(store.get('unread') || {}).reduce((a, b) => a + (Number(b) || 0), 0);
  }
  return 0;
}
function renderTabbar(current) {
  const bar = document.getElementById('tabbar');
  if (!bar) return;
  const app = document.getElementById('app');
  if (!TAB_ROUTES.includes(current)) { bar.classList.remove('show'); app?.classList.remove('with-tabbar'); return; }
  bar.classList.add('show'); app?.classList.add('with-tabbar');
  clear(bar);
  TABS.forEach(t => {
    const btn = h('button', { class: 'tab-item' + (current === t.route ? ' active' : ''),
      onclick: () => { if (current !== t.route) router.reset(t.route); } },
      h('span', { class: 'tab-ico' }, t.ico), h('span', {}, t.label));
    const n = badgeFor(t.route);
    if (n > 0) btn.appendChild(h('span', { class: 'tab-dot' }, n > 99 ? '99+' : String(n)));
    bar.appendChild(btn);
  });
}
router.onChange = name => renderTabbar(name);
// 徽标变化时刷新底部导航小红点
store.subscribe('badges', () => renderTabbar(router.current()?.name));
store.subscribe('requestCount', () => renderTabbar(router.current()?.name));
store.subscribe('unread', () => renderTabbar(router.current()?.name));

// ===== 全局 WS 事件 =====
// 单点登录：被踢 -> 清会话、断连、退回登录页
setUnauthorizedHandler(() => {
  disconnectAll();
  store.patch({ friends: [], conversations: [], unread: {}, blacklist: [] });
  router.reset('login');
  toast('登录已失效，请重新登录');
});

chatSocket.on('kicked', () => {
  Session.clear();
  disconnectAll();
  router.reset('login');
  toast('此账号已在其他设备登录');
});

// 好友类业务事件 -> 刷新基础数据
const FRIEND_EVENTS = ['friend_changed', 'friend_request', 'friend_accepted', 'friend_removed', 'blacklist_changed'];
chatSocket.on('events', evt => {
  if (FRIEND_EVENTS.some(e => evt === e || evt.startsWith(e + ':'))) {
    refreshBaseData();
    store.refreshBadges();
  } else if (evt.startsWith('game_join:')) {
    // 好友进入麻将房间提示：不打断操作，用轻 toast（对齐安卓，不改变游戏规则）
    const rest = evt.slice('game_join:'.length);
    const sep = rest.indexOf(':');
    const from = (sep < 0 ? '' : rest.slice(sep + 1)).trim();
    if (from) toast(from + ' 进入了麻将房间');
  }
});

// 全局消息监听：即使不在聊天页，收到新消息也 timely 刷新会话列表与角标。
// 历史 BUG：PWA 只在聊天页内处理 incoming，离开聊天页后新消息不会刷新未读数，
// 导致"消息提示不及时"。与安卓 AppViewModel 的全局 ChatSocket.incoming.collect 对齐。
let lastUnreadRefreshMs = 0;
chatSocket.on('incoming', () => {
  const now = Date.now();
  if (now - lastUnreadRefreshMs < 1200) return; // 1.2 秒节流，避免高频消息刷屏式请求
  lastUnreadRefreshMs = now;
  refreshBaseData();
});

// 游戏邀请：全局弹窗（与 Android 的 game_invite 一致）
let lastPwaInviteRoom = '', lastPwaInviteAt = 0;
let pwaInviteOpen = false;
chatSocket.on('events', async evt => {
  if (!evt.startsWith('game_invite:')) return;
  // 后端格式：game_invite:<6位房间号>:<邀请人昵称>（昵称由用户填写，可能含冒号）。
  // 历史 BUG：直接 slice 整段当房间号，导致点"进入房间"时 joinGameRoom("ABC123:张三") 必定失败。
  // 与安卓 AppViewModel 的 split(":", limit=3) 对齐：第 2 段=房间号，剩余整体=昵称。
  const rest = evt.slice('game_invite:'.length);
  const sep = rest.indexOf(':');
  const roomNo = (sep < 0 ? rest : rest.slice(0, sep)).trim();
  const fromName = (sep < 0 ? '' : rest.slice(sep + 1)) || '好友';
  if (roomNo.length !== 6) return; // 房间号为 6 位（与安卓 no.length==6 对齐），异常格式忽略
  // 与安卓 onGameInvite 对齐：3 秒内同房间重复推送只弹一次；且同时只允许一个邀请弹窗
  const now = Date.now();
  if (pwaInviteOpen) return;
  if (roomNo === lastPwaInviteRoom && now - lastPwaInviteAt < 3000) return;
  lastPwaInviteRoom = roomNo; lastPwaInviteAt = now;
  pwaInviteOpen = true;
  let ok = false;
  try {
    ok = await confirmBox('麻将邀请', fromName + ' 邀请你加入房间 ' + roomNo, { okText: '进入房间' });
  } finally {
    pwaInviteOpen = false;
  }
  if (ok) {
    if (await import('./api.js').then(m => m.unit(() => m.api.joinGameRoom(roomNo)))) {
      router.navigate('room', { roomNo });
    } else toast('加入失败，房间可能已满');
  }
});

// 来电：全局弹窗（语音/视频）
let pwaCallPromptOpen = false;
chatSocket.on('signals', async obj => {
  if (obj.type !== 'call_invite') return;
  const fromUid = Number(obj.from || 0);
  const mode = obj.mode || 'voice';
  // 忙线保护（对齐安卓 callBusy）：通话中/来电弹窗中/正发起呼叫时，第二路来电直接拒接，
  // 避免两个 confirmBox 叠加、两个 call 页互相踩踏单例 RTCPeerConnection。
  if (store._callBusy || pwaCallPromptOpen) {
    chatSocket.signal('call_hangup', fromUid, {}, { mode });
    return;
  }
  const fromName = '好友';
  // 后端信令只带 from=调用方 uid；FriendVO.id 即 uid，用 id 匹配才能显示真实昵称/头像
  const f = (store.get('friends') || []).find(x => String(x.id) === String(fromUid));
  const peer = { id: fromUid, userNo: f?.userNo || '', nickname: f?.remark || f?.nickname || fromName, avatarUrl: f?.avatarUrl };
  pwaCallPromptOpen = true;
  store._callBusy = true;
  let accept = false;
  try {
    accept = await confirmBox(mode === 'video' ? '视频来电' : '语音来电', (peer.nickname || '好友') + ' 邀请你通话', { okText: '接听' });
  } finally {
    pwaCallPromptOpen = false;
  }
  if (accept) router.navigate('call', { peer, video: mode === 'video', outgoing: false });
  else {
    store._callBusy = false;
    chatSocket.signal('call_hangup', fromUid, {}, { mode });
  }
});

// 游戏 WS 事件 — 各页面自行订阅并拉权威状态，这里仅做兜底刷新积分
gameSocket.onEvent(() => {
  import('./api.js').then(m => m.api.gamePoints().then(p => store.set('points', Number(p) || 10000)).catch(() => {}));
});

// ===== 启动：恢复会话 =====
async function boot() {
  // 先刷新动态地址簿：隧道地址变化后自动跟随最新地址，无需重装。
  // 失败不阻塞启动（Config.init() 已加载上次地址/origin）。
  await Config.refreshFromBook();
  router.init('app');
  if (Session.isLoggedIn) {
    connectAll(Session.token);
    router.reset('home');
    await refreshBaseData();
  } else {
    router.reset('login');
  }
}
boot();
