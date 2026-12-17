/**
 * main.js — PWA 应用入口
 * 职责：初始化配置/会话、注册路由、注册 Service Worker、
 *       挂接全局 WS 事件（单点登录/好友变更/游戏邀请/来电）、恢复会话。
 */

import { Config, Session } from './config.js';
import { setUnauthorizedHandler } from './api.js';
import { store } from './store.js';
import { router } from './router.js';
import { h, toast, confirmBox } from './ui.js';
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

// 切换页面时清理上一页订阅/定时器
router.onChange = () => {};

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
  }
});

// 游戏邀请：全局弹窗（与 Android 的 game_invite 一致）
chatSocket.on('events', async evt => {
  if (!evt.startsWith('game_invite:')) return;
  const roomNo = evt.slice('game_invite:'.length);
  const fromName = '好友';
  const ok = await confirmBox('麻将邀请', fromName + ' 邀请你加入房间 ' + roomNo, { okText: '进入房间' });
  if (ok) {
    if (await import('./api.js').then(m => m.unit(() => m.api.joinGameRoom(roomNo)))) {
      router.navigate('room', { roomNo });
    } else toast('加入失败，房间可能已满');
  }
});

// 来电：全局弹窗（语音/视频）
chatSocket.on('signals', async obj => {
  if (obj.type !== 'call_invite') return;
  const fromUid = Number(obj.from || 0);
  const mode = obj.mode || 'voice';
  const fromName = '好友';
  // 后端信令只带 from=调用方 uid；FriendVO.id 即 uid，用 id 匹配才能显示真实昵称/头像
  const f = (store.get('friends') || []).find(x => String(x.id) === String(fromUid));
  const peer = { id: fromUid, userNo: f?.userNo || '', nickname: f?.remark || f?.nickname || fromName, avatarUrl: f?.avatarUrl };
  const accept = await confirmBox(mode === 'video' ? '视频来电' : '语音来电', (peer.nickname || '好友') + ' 邀请你通话', { okText: '接听' });
  if (accept) router.navigate('call', { peer, video: mode === 'video', outgoing: false });
  else chatSocket.signal('call_hangup', fromUid, {}, { mode });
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
