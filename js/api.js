/**
 * api.js — REST 客户端，覆盖 ApiService.kt 全部接口
 * 统一处理：Bearer token、ApiResult{code,message,data} 解析、401 掉登录。
 */

import { Config, Session } from './config.js';

/** 业务异常：code != 0 时抛出，携带后端 message */
export class ApiError extends Error {
  constructor(code, message) {
    super(message || '请求失败');
    this.code = code;
  }
}

/** 被踢下线回调（单点登录），由 main 注册 */
let onUnauthorized = () => {};
export function setUnauthorizedHandler(fn) { onUnauthorized = fn; }

let refreshingKicked = false;

/**
 * 通用请求。method/path/body(可选)/opts(可选)
 * 返回 data；code!=0 抛 ApiError。
 */
async function request(method, path, body, opts = {}) {
  const headers = { 'Accept': 'application/json' };
  if (Session.token) headers['Authorization'] = 'Bearer ' + Session.token;
  let payload;
  if (body !== undefined && body !== null) {
    if (body instanceof FormData) {
      payload = body; // 让浏览器自动加 boundary
    } else {
      headers['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }
  }
  let resp;
  try {
    resp = await fetch(Config.getBaseUrl() + path.replace(/^\//, ''), {
      method, headers, body: payload,
      signal: opts.signal
    });
  } catch (e) {
    throw new ApiError(-1, '网络异常，请检查服务器地址与网络');
  }
  let json;
  try { json = await resp.json(); } catch (e) {
    throw new ApiError(resp.status, '服务器返回异常(' + resp.status + ')');
  }
  if (resp.status === 401 || json.code === 401) {
    // token 失效：清会话并通知 UI 退回登录页（只触发一次）
    Session.clear();
    if (!refreshingKicked) { refreshingKicked = true; onUnauthorized(); }
    throw new ApiError(401, '登录已失效，请重新登录');
  }
  if (json.code !== 0) throw new ApiError(json.code, json.message || '请求失败');
  return json.data;
}

// 让外部（登录成功后）重置 401 一次性闸门
export function resetUnauthorizedGate() { refreshingKicked = false; }

const get = (p, o) => request('GET', p, undefined, o);
const post = (p, b, o) => request('POST', p, b, o);
const put = (p, b, o) => request('PUT', p, b, o);
const del = (p, o) => request('DELETE', p, undefined, o);

/** 静默调用：失败返回 null，不抛异常（对应 callSilent） */
export async function silent(promiseFactory) {
  try { return await promiseFactory(); } catch (e) { return null; }
}

/** 只判成功与否（对应 callUnit：data=null 也视为成功） */
export async function unit(promiseFactory) {
  try { await promiseFactory(); return true; } catch (e) { return false; }
}

export const api = {
  // ===== 认证 / 用户 =====
  register: b => post('api/auth/register', b),
  login: b => post('api/auth/login', b),
  turnConfig: () => get('api/rtc/turn'),
  profile: () => get('api/user/profile'),
  findByNo: no => get('api/user/byNo/' + encodeURIComponent(no)),
  updateProfile: b => put('api/user/profile', b),
  clearMedia: () => post('api/user/media/clear'),

  // ===== 好友 =====
  friends: () => get('api/friend/list'),
  addFriend: b => post('api/friend/add', b),
  friendRequests: () => get('api/friend/requests'),
  friendRequestCount: () => get('api/friend/requests/count'),
  acceptFriend: id => post('api/friend/requests/' + id + '/accept'),
  rejectFriend: id => post('api/friend/requests/' + id + '/reject'),
  setRemark: b => put('api/friend/remark', b),
  removeFriend: b => post('api/friend/remove', b),
  blacklist: () => get('api/friend/blacklist'),
  blockFriend: b => post('api/friend/block', b),
  unblockFriend: b => post('api/friend/unblock', b),

  // ===== 聊天 =====
  history: (peerNo, limit = 300) => get('api/chat/history?peerNo=' + encodeURIComponent(peerNo) + '&limit=' + limit),
  send: b => post('api/chat/send', b),
  destroyedIds: peerNo => get('api/chat/destroyed-ids?peerNo=' + encodeURIComponent(peerNo)),
  conversations: () => get('api/chat/conversations'),
  unread: () => get('api/chat/unread'),
  scheduleDestroy: b => post('api/chat/schedule-destroy', b),
  destroyMessage: b => post('api/chat/destroy', b),
  recallMessage: b => post('api/chat/recall', b),
  pinConversation: b => post('api/chat/pin', b),
  markRead: b => post('api/chat/read', b),
  markAllRead: () => post('api/chat/read/all'),
  clearConversation: b => post('api/chat/clear', b),
  upload: fd => post('api/files/upload', fd),

  // ===== 群聊 =====
  createGroup: b => post('api/group/create', b),
  groups: () => get('api/group/list'),
  groupDetail: id => get('api/group/' + id + '/detail'),
  renameGroup: (id, b) => put('api/group/' + id + '/name', b),
  addGroupMembers: (id, b) => post('api/group/' + id + '/members', b),
  removeGroupMember: (id, userNo) => del('api/group/' + id + '/members/' + encodeURIComponent(userNo)),
  muteGroupMember: (id, userNo, b) => put('api/group/' + id + '/members/' + encodeURIComponent(userNo) + '/mute', b),
  quitGroup: id => post('api/group/' + id + '/quit'),
  dissolveGroup: id => del('api/group/' + id),
  sendGroup: b => post('api/group/send', b),
  groupHistory: (id, limit = 300) => get('api/group/' + id + '/history?limit=' + limit),
  groupDestroyedIds: id => get('api/group/' + id + '/destroyed-ids'),
  scheduleGroupDestroy: (id, b) => post('api/group/' + id + '/schedule-destroy', b),
  destroyGroupMessage: (id, b) => post('api/group/' + id + '/destroy', b),
  recallGroupMessage: (id, b) => post('api/group/' + id + '/recall', b),

  // ===== 动态 =====
  publishMoment: b => post('api/moment/publish', b),
  moments: (page = 0, size = 5) => get('api/moment/list?page=' + page + '&size=' + size),
  myMoments: (page = 0, size = 50) => get('api/moment/mine?page=' + page + '&size=' + size),
  deleteMoment: id => del('api/moment/' + id),
  likeMoment: id => post('api/moment/' + id + '/like'),
  commentMoment: (id, b) => post('api/moment/' + id + '/comment', b),
  momentComments: id => get('api/moment/' + id + '/comments'),

  // ===== 麻将 =====
  gamePoints: () => get('api/game/points'),
  createGameRoom: b => post('api/game/room', b),
  gameRooms: () => get('api/game/rooms'),
  gameRoom: no => get('api/game/room/' + encodeURIComponent(no)),
  joinGameRoom: no => post('api/game/room/' + encodeURIComponent(no) + '/join'),
  leaveGameRoom: no => post('api/game/room/' + encodeURIComponent(no) + '/leave'),
  dissolveGameRoom: no => post('api/game/room/' + encodeURIComponent(no) + '/dissolve'),
  inviteGameFriend: (no, b) => post('api/game/room/' + encodeURIComponent(no) + '/invite', b),
  readyGameRoom: (no, b) => post('api/game/room/' + encodeURIComponent(no) + '/ready', b),
  startGameRoom: no => post('api/game/room/' + encodeURIComponent(no) + '/start'),
  gameRound: id => get('api/game/round/' + id),
  gameAction: (id, b) => post('api/game/round/' + id + '/action', b),
  gameChat: (id, b) => post('api/game/round/' + id + '/chat', b),
  gameContinue: (id, b) => post('api/game/round/' + id + '/continue', b),
  gameVoice: (id, b) => post('api/game/round/' + id + '/voice', b),
  rejoinableRounds: () => get('api/game/rejoinable'),
  rejoinRound: id => post('api/game/round/' + id + '/rejoin'),

  /** 媒体文件完整 URL：后端 /files/** 静态映射 */
  fileUrl: name => {
    if (!name) return '';
    if (/^https?:\/\//i.test(name)) return name; // 已是完整 URL
    return Config.getBaseUrl() + 'files/' + String(name).replace(/^\//, '');
  }
};
