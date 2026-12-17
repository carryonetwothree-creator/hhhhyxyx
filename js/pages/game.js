/**
 * game.js — 麻将模块（对齐 GameScreens.kt）
 * 大厅 / 房间 / 牌桌 / 结算续局 / 语音报牌。
 * 权威状态全部来自服务端 /api/game/* + /ws/game 事件触发重拉。
 *
 * 牌编码（与 MahjongEngine 一致）：
 *   0-8 万 / 9-17 筒 / 18-26 条 / 27-30 东南西北风 / 31-33 中发白
 * action: DISCARD / CHOW / PUNG / KONG / CONCEALED_KONG / ADDED_KONG / WIN / PASS
 *          DECLARE_TING / TRUST / CANCEL_TRUST / YES / NO / BET / SET_FLOAT
 */

import { h, avatar, clear, toast, header, actionSheet, confirmBox, promptBox, loading, empty } from '../ui.js';
import { api, unit, silent } from '../api.js';
import { Session } from '../config.js';
import { gameSocket, chatSocket } from '../ws.js';
import { router } from '../router.js';
import { store } from '../store.js';
import { gameVoice } from '../gamevoice.js';
import { refreshBaseData } from './login.js';

const CN = ['一', '二', '三', '四', '五', '六', '七', '八', '九'];
export function tileName(t) {
  if (t < 0 || t > 33) return '?';
  if (t <= 8) return CN[t] + '万';
  if (t <= 17) return CN[t - 9] + '筒';
  if (t <= 26) return CN[t - 18] + '条';
  if (t <= 30) return ['东', '南', '西', '北'][t - 27] + '风';
  return ['中', '发', '白'][t - 31];
}
function tileShort(t) {
  if (t < 0 || t > 33) return '?';
  if (t <= 8) return CN[t];
  if (t <= 17) return CN[t - 9];
  if (t <= 26) return CN[t - 18];
  if (t <= 30) return ['东', '南', '西', '北'][t - 27];
  return ['中', '发', '白'][t - 31];
}
function tileColor(t) {
  if (t <= 8) return '#C84E6B';
  if (t <= 17) return '#3D7CBF';
  if (t <= 26) return '#3E9C6B';
  return '#8B5A9E';
}
function tileEl(t, small = false, picked = false, onClick = null, faceDown = false) {
  const props = { class: 'tile' + (small ? ' small' : '') + (faceDown ? ' back' : ''), style: { color: faceDown ? 'transparent' : tileColor(t) } };
  if (picked) props.style.outline = '2px solid #F2789A';
  if (onClick) props.onclick = onClick;
  const el = h(props, faceDown ? '✿' : tileShort(t));
  el.title = tileName(t);
  return el;
}
function sortHand(hand) { return [...(hand || [])].sort((a, b) => a - b); }

// 语音报牌（Web Speech / 降级音效）
let lastSpoken = -1;
function speakTile(t) {
  if (t === lastSpoken) return;
  lastSpoken = t;
  try {
    if ('speechSynthesis' in window) {
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(tileName(t));
      u.lang = 'zh-CN'; u.rate = 1.1; u.volume = 0.9;
      window.speechSynthesis.speak(u);
    }
  } catch (e) {}
}

// ===================== 大厅 =====================
export function renderGameLobby() {
  const page = h('div', { class: 'page' });
  const listBox = h('div', { style: { flex: 1, overflowY: 'auto' } });

  page.appendChild(header('麻将大厅', () => router.pop(),
    h('button', { class: 'icon-btn', onclick: () => router.navigate('createRoom') }, '＋')
  ));
  // 积分 + 可重新加入的对局
  const topBox = h('div', { class: 'moment-card' });
  page.appendChild(topBox);

  async function drawTop() {
    clear(topBox);
    topBox.appendChild(h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center' } },
      h('div', {}, h('div', { style: { fontSize: '13px', color: '#9A8A8A' } }, '我的积分'),
        h('div', { style: { fontSize: '24px', fontWeight: '800', color: '#F2789A' } }, String(store.get('points') || 10000))),
      h('button', { class: 'btn ghost', onclick: () => router.navigate('gameRules') }, '玩法说明')
    ));
    const rejoin = await silent(() => api.rejoinableRounds()) || [];
    if (rejoin.length) {
      const box = h('div', { style: { marginTop: '10px' } }, h('div', { class: 'list-sub' }, '进行中的对局：'));
      rejoin.forEach(r => box.appendChild(h('div', { class: 'list-row', style: { borderRadius: '10px' }, onclick: async () => {
        const rid = await silent(() => api.rejoinRound(r.roundId));
        if (rid) router.navigate('table', { roundId: rid });
        else toast('重新加入失败');
      } }, h('div', { class: 'list-main' }, h('div', { class: 'list-title' }, r.roomNo + ' · ' + (r.modeLabel || '推倒胡')),
        h('div', { class: 'list-sub' }, r.hostName + ' · 第' + r.roundIndex + '/' + r.totalRounds + '局')))));
      topBox.appendChild(box);
    }
  }

  async function drawRooms() {
    clear(listBox);
    const rooms = await silent(() => api.gameRooms()) || [];
    listBox.appendChild(h('div', { style: { padding: '8px 16px', color: '#9A8A8A', fontSize: '13px' } }, '房间列表 (' + rooms.length + ')'));
    if (!rooms.length) { listBox.appendChild(empty('暂无房间，点右上角创建')); return; }
    rooms.forEach(r => {
      listBox.appendChild(h('div', { class: 'list-row', onclick: () => router.navigate('room', { roomNo: r.roomNo }) },
        h('div', { style: { fontSize: '26px' } }, '🀄'),
        h('div', { class: 'list-main' },
          h('div', { class: 'list-title' }, r.roomNo + ' · ' + r.hostName + ' 的房间'),
          h('div', { class: 'list-sub' }, (r.modeLabel || '推倒胡') + ' · ' + (r.aiLevelLabel || '') + ' · ' + r.rulesDesc)
        ),
        h('div', { style: { textAlign: 'right' } },
          h('div', { class: 'chip' }, r.playerCount + '/4 人'),
          h('div', { class: 'list-sub' }, r.status === 'PLAYING' ? '对局中' : (r.status === 'READY' ? '准备中' : r.status))
        )
      ));
    });
  }

  // 搜索加入
  const searchInput = h('input', { class: 'input', placeholder: '输入6位房间号加入', maxlength: '6' });
  const joinBtn = h('button', { class: 'btn primary', onclick: async () => {
    const no = searchInput.value.trim();
    if (no.length < 4) { toast('请输入房间号'); return; }
    if (await unit(() => api.joinGameRoom(no))) router.navigate('room', { roomNo: no });
    else toast('加入失败，请确认房间号');
  } }, '加入');
  page.appendChild(h('div', { style: { display: 'flex', gap: '8px', padding: '12px 16px' } }, searchInput, joinBtn));
  page.appendChild(listBox);

  drawTop(); drawRooms();
  let timer = setInterval(() => { if (router.current()?.name === 'gameLobby') drawRooms(); }, 4000);
  page._cleanup = () => clearInterval(timer);
  return page;
}

/** 玩法说明（静态） */
export function renderGameRules() {
  const page = h('div', { class: 'page' });
  page.appendChild(header('玩法说明', () => router.pop()));
  page.appendChild(h('div', { class: 'moment-card' },
    h('h3', {}, '推倒胡'),
    h('p', { style: { color: '#9A8A8A', fontSize: '14px', lineHeight: '1.8' } },
      '108 张（万筒条），禁吃，可碰杠胡，可过。支持七对、十三幺、清一色等番种。\n',
      '杠分独立结算，支持一炮多响、抢杠胡、报听、飘分、押注、买马等规则，建房时可自由自定义。\n',
      '至少 2 名真人即可开局，不足 4 人由 AI 补齐。\n',
      '胡牌者下局做庄，庄家连胡连庄；流局轮庄。每局结束可选择继续或退出。'),
    h('div', { style: { marginTop: '12px' } },
      h('span', { class: 'chip' }, '0-8 万'), h('span', { class: 'chip' }, '9-17 筒'),
      h('span', { class: 'chip' }, '18-26 条'), h('span', { class: 'chip' }, '27-33 风箭')
    )
  ));
  return page;
}

// ===================== 创建房间 =====================
export function renderCreateRoom() {
  const page = h('div', { class: 'page' });
  let themeIndex = null, aiLevel = 'NORMAL';
  const rules = {
    allowChow: false, allowPung: true, allowKong: true, allowPass: true,
    robKong: true, multiWin: true, withWinds: false, scoringMode: 'FIXED',
    baseScore: 1, capScore: 18, totalRounds: 4, turnTimeoutSec: 60,
    multiWinMode: 'ALL', priorityRules: true, drawDealerKeeps: true, trustEnabled: true,
    wildMode: 'NONE', declareTing: false, selfDrawOnly: false, missingOneSuit: false,
    kongKeepsTing: false, floatingScore: 0, freeFloat: false, allowBet: false,
    buyHorse: false, dealerExtra: false, drawKongScore: false, chowAnySeat: false,
    minFan: 1, randomWildTile: -1
  };
  const aiLevels = [['NORMAL', '中等'], ['SKILLED', '熟练'], ['MASTER', '大师']];

  const aiSeg = h('div', { class: 'seg' });
  aiLevels.forEach(([code, label]) => aiSeg.appendChild(h('button', {
    class: 'btn ' + (aiLevel === code ? 'primary' : 'ghost'),
    onclick: e => { aiLevel = code; [...aiSeg.children].forEach(c => c.className = 'btn ghost'); e.target.className = 'btn primary'; }
  }, label)));

  // 规则开关面板（关键项，与 GameRules 对应）
  const ruleBox = h('div', { class: 'moment-card' });
  const toggles = [
    ['allowPung', '可碰'], ['allowKong', '可杠'], ['allowPass', '可过'],
    ['robKong', '抢杠胡'], ['multiWin', '一炮多响'], ['withWinds', '136张(含风箭)'],
    ['declareTing', '报听'], ['selfDrawOnly', '只自摸'], ['missingOneSuit', '缺一门'],
    ['allowBet', '押注'], ['buyHorse', '买马'], ['dealerExtra', '庄分'],
    ['drawDealerKeeps', '荒庄连庄'], ['drawKongScore', '流局计杠'], ['trustEnabled', '允许托管']
  ];
  toggles.forEach(([key, label]) => {
    const btn = h('button', { class: 'btn ' + (rules[key] ? 'primary' : 'ghost'), style: { padding: '6px 12px', fontSize: '12px' } }, (rules[key] ? '✓ ' : '') + label);
    btn.onclick = () => { rules[key] = !rules[key]; btn.className = 'btn ' + (rules[key] ? 'primary' : 'ghost'); btn.textContent = (rules[key] ? '✓ ' : '') + label; };
    ruleBox.appendChild(btn);
  });
  // 局数
  const roundsSeg = h('div', { class: 'seg' });
  [2, 4, 8, 16].forEach(n => roundsSeg.appendChild(h('button', {
    class: 'btn ' + (rules.totalRounds === n ? 'primary' : 'ghost'),
    onclick: e => { rules.totalRounds = n; [...roundsSeg.children].forEach(c => c.className = 'btn ghost'); e.target.className = 'btn primary'; }
  }, n + ' 局')));

  const createBtn = h('button', { class: 'btn primary block', style: { marginTop: '18px' } }, '创建房间');
  let busy = false;
  createBtn.onclick = async () => {
    if (busy) return; busy = true; createBtn.disabled = true;
    const body = { themeIndex, mode: 'TUDAO_HU', aiLevel, rules };
    const no = await silent(() => api.createGameRoom(body));
    if (no) { toast('创建成功'); refreshBaseData(); router.replace('room', { roomNo: no }); }
    else { toast('创建失败'); busy = false; createBtn.disabled = false; }
  };

  page.appendChild(header('创建房间', () => router.pop()));
  page.appendChild(h('div', { style: { padding: '16px', flex: 1, overflowY: 'auto' } },
    h('label', { class: 'field' }, 'AI 难度'), aiSeg,
    h('label', { class: 'field' }, '局数'), roundsSeg,
    h('label', { class: 'field' }, '玩法规则（点击切换）'), ruleBox,
    createBtn
  ));
  return page;
}

// ===================== 房间 =====================
export function renderRoom(params = {}) {
  const roomNo = params.roomNo || '';
  const page = h('div', { class: 'page' });
  let detail = null, polling = null;

  async function load() {
    const d = await silent(() => api.gameRoom(roomNo));
    if (!d) { clear(page); page.appendChild(empty('房间不存在或已解散')); return; }
    detail = d;
    draw();
    // 对局已开始 -> 进牌桌
    if (d.roundId && d.roundId > 0) { clearInterval(polling); router.replace('table', { roundId: d.roundId }); }
  }

  function draw() {
    clear(page);
    if (!detail) { page.appendChild(loading()); return; }
    page.appendChild(header('房间 ' + roomNo, () => leaveAndBack()));
    const box = h('div', { style: { padding: '16px', flex: 1, overflowY: 'auto' } });
    box.appendChild(h('div', { class: 'room-code' }, roomNo));
    box.appendChild(h('div', { style: { textAlign: 'center', color: '#9A8A8A', fontSize: '13px', marginBottom: '16px' } },
      detail.modeLabel + ' · ' + detail.aiLevelLabel + ' · ' + (detail.rulesDesc || '')));
    // 玩家席位
    const seats = h('div', { class: 'moment-card' });
    for (let i = 0; i < 4; i++) {
      const p = (detail.players || []).find(x => x.seat === i);
      seats.appendChild(h('div', { class: 'list-row', style: { borderBottom: '1px solid #F3E9E4' } },
        h('div', { style: { fontSize: '24px' } }, p ? (p.ai ? '🤖' : '🙂') : '⬜'),
        h('div', { class: 'list-main' },
          h('div', { class: 'list-title' }, p ? (p.nickname + (p.seat === 0 && detail.mineHost ? '（我·房主）' : (p.nickname === (Session.user || {}).nickname ? '（我）' : ''))) : '空位'),
          h('div', { class: 'list-sub' }, p ? (p.ready ? '已准备' : (p.ai ? 'AI' : '未准备')) : '等待加入')),
        p && p.ready ? h('span', { class: 'chip' }, '✓') : null
      ));
    }
    box.appendChild(seats);
    // 操作
    const actions = h('div', { style: { marginTop: '16px', display: 'flex', flexDirection: 'column', gap: '10px' } });
    actions.appendChild(h('button', { class: 'btn primary block', onclick: async () => {
      if (detail.mineReady) { if (await unit(() => api.readyGameRoom(roomNo, { ready: false }))) { toast('已取消准备'); load(); } }
      else { if (await unit(() => api.readyGameRoom(roomNo, { ready: true }))) { toast('已准备'); load(); } }
    } }, detail.mineReady ? '取消准备' : '准备'));
    actions.appendChild(h('button', { class: 'btn ghost block', onclick: async () => {
      const picked = await inviteFriendPicker();
      if (picked) { if (await unit(() => api.inviteGameFriend(roomNo, { userNo: picked }))) toast('已邀请'); else toast('邀请失败'); }
    } }, '邀请好友'));
    if (detail.mineHost) {
      actions.appendChild(h('button', { class: 'btn danger block', onclick: async () => {
        if (await confirmBox('解散房间', '确定解散该房间？')) { if (await unit(() => api.dissolveGameRoom(roomNo))) { toast('已解散'); router.pop(); } }
      } }, '解散房间'));
      const readyCount = (detail.players || []).filter(p => p.ready || p.ai).length;
      actions.appendChild(h('button', { class: 'btn mint block', disabled: readyCount < 2, onclick: async () => {
        const rid = await silent(() => api.startGameRoom(roomNo));
        if (rid) router.replace('table', { roundId: rid }); else toast('至少需要2人准备');
      } }, '开始对局'));
    }
    actions.appendChild(h('button', { class: 'btn ghost block', onclick: leaveAndBack }, '退出房间'));
    box.appendChild(actions);
    page.appendChild(box);
  }

  async function leaveAndBack() {
    await unit(() => api.leaveGameRoom(roomNo));
    router.reset('gameLobby'); // 清栈回大厅，避免残留房间页可返回
  }

  async function inviteFriendPicker() {
    const friends = store.get('friends') || [];
    if (!friends.length) { toast('还没有好友'); return null; }
    return new Promise(resolve => {
      const mask = h('div', { class: 'modal-mask' });
      const card = h('div', { class: 'modal-card' }, h('h3', {}, '邀请好友'));
      friends.forEach(f => card.appendChild(h('button', { class: 'sheet-item', onclick: () => { mask.remove(); resolve(f.userNo); } }, f.remark || f.nickname)));
      card.appendChild(h('button', { class: 'btn ghost block', style: { marginTop: '10px' }, onclick: () => { mask.remove(); resolve(null); } }, '取消'));
      mask.appendChild(card); document.body.appendChild(mask);
    });
  }

  // WS 游戏事件 -> 重拉权威状态
  const onEvt = () => { if (router.current()?.name === 'room') load(); };
  gameSocket.onEvent(onEvt);
  load();
  polling = setInterval(() => { if (router.current()?.name === 'room') load(); }, 4000);
  page._cleanup = () => {
    clearInterval(polling);
    gameSocket.listeners = gameSocket.listeners.filter(fn => fn !== onEvt);
  };
  return page;
}

// ===================== 牌桌 =====================
export function renderTable(params = {}) {
  const roundId = Number(params.roundId || 0);
  const page = h('div', { class: 'game-table' });
  let state = null, polling = null, lastV = -1, lastFrom = -1, busy = false;

  async function load(playSound = true) {
    const s = await silent(() => api.gameRound(roundId));
    if (!s) { toast('获取牌局失败'); return; }
    state = s;
    draw();
    // 牌桌语音：按服务端权威名单同步连接（开启时才生效）
    if (gameVoice.active && gameVoice.roundId === roundId) gameVoice.sync(s.voiceUsers || []);
    if (playSound && s.lastTile >= 0 && (s.lastTile !== lastV || s.lastFromSeat !== lastFrom)) {
      lastV = s.lastTile; lastFrom = s.lastFromSeat; speakTile(s.lastTile);
    }
    // 结算/续局
    if (s.phase === 'FINISHED' && s.result) showResult(s);
  }

  function draw() {
    if (!state) { page.appendChild(loading()); return; }
    clear(page);
    const s = state;
    // 顶栏
    page.appendChild(h('div', { class: 'table-top' },
      h('span', {}, '第 ' + (s.roundIndex || 1) + '/' + (s.totalRounds || 4) + ' 局 · 余 ' + (s.wallLeft || 0) + ' 张'),
      h('span', {}, '庄：' + (s.dealerSeat === s.selfSeat ? '我' : (s.players?.[s.dealerSeat]?.nickname || '-')) + ((s.dealerStreak || 1) > 1 ? ' 连' + s.dealerStreak : '')),
      h('button', { class: 'btn ghost', style: { padding: '3px 10px', fontSize: '12px' }, onclick: () => showTableMenu() }, '菜单')
    ));
    // 四家牌河
    const board = h('div', { class: 'river-board' });
    const discards = s.discards || [];
    for (let seat = 0; seat < 4; seat++) {
      const side = h('div', { class: 'river-side' });
      (discards[seat] || []).forEach((t, idx) => {
        const isLast = seat === s.lastFromSeat && idx === (discards[seat] || []).length - 1;
        side.appendChild(tileEl(t, true, isLast, null, false));
      });
      board.appendChild(side);
    }
    page.appendChild(h('div', { class: 'table-center' }, board));
    // 四家信息 + 副露
    (s.players || []).forEach((p, seat) => {
      const info = h('div', { class: 'seat-info s' + ((seat - s.selfSeat + 4) % 4) },
        h('div', {}, (p.ai ? '🤖 ' : '') + p.nickname + (seat === s.selfSeat ? '（我）' : '')),
        h('div', {}, '🀄' + (p.handCount || 0) + ' · ' + p.score),
        seat === s.turnSeat ? h('div', { style: { color: '#FFD54F' } }, '● 出牌中') : null,
        (s.declaredTing && s.declaredTing[seat]) ? h('div', { style: { color: '#A8E6CF' } }, '报听') : null
      );
      page.appendChild(info);
    });
    // 自己的手牌
    const hand = sortHand(s.myHand);
    const handBar = h('div', { class: 'hand-bar' });
    hand.forEach(t => handBar.appendChild(tileEl(t, false, false, () => onTileClick(t))));
    if (s.myDrawnTile >= 0 && s.myDrawnTile !== hand[hand.length - 1]) {
      handBar.appendChild(h('span', { style: { color: '#FFD54F', fontSize: '12px' } }, '新摸'));
    }
    page.appendChild(handBar);
    // 操作按钮
    drawActions(s);
  }

  function drawActions(s) {
    const acts = (s.myActions || []).filter(a => a.action !== 'DRAW');
    if (!acts.length && !s.canSelfWin && !s.canDeclareTing && !s.bettingOpen) return;
    const bar = h('div', { class: 'action-bar' });
    acts.forEach(a => {
      const label = actionLabel(a, s);
      bar.appendChild(h('button', { class: 'btn ' + (a.action === 'WIN' ? 'danger' : 'primary'), disabled: busy, onclick: () => doAction(a) }, label));
    });
    if (s.canSelfWin) bar.appendChild(h('button', { class: 'btn danger', disabled: busy, onclick: () => doAction({ action: 'WIN', tile: s.myDrawnTile }) }, '自摸 ' + (s.selfWinFan || 1) + '番'));
    if (s.canDeclareTing) bar.appendChild(h('button', { class: 'btn ghost', disabled: busy, onclick: () => doAction({ action: 'DECLARE_TING' }) }, '报听'));
    bar.appendChild(h('button', { class: 'btn ghost', onclick: () => router.navigate('tableChat', { roundId }) }, '💬 聊天'));
    page.appendChild(bar);
    // 倒计时提示
    const sec = s.actionSecondsLeft || s.turnSecondsLeft || 0;
    if (sec > 0) page.appendChild(h('div', { style: { position: 'fixed', top: '36px', left: '10px', color: sec <= 5 ? '#E57373' : '#fff', fontWeight: '700', zIndex: '7' } }, '⏱ ' + sec + 's'));
  }

  function actionLabel(a, s) {
    const map = {
      PASS: '过', WIN: '胡', PUNG: '碰', KONG: '杠', CONCEALED_KONG: '暗杠', ADDED_KONG: '补杠',
      CHOW: '吃', DECLARE_TING: '报听', TRUST: '托管', CANCEL_TRUST: '取消托管', YES: '同意', NO: '拒绝'
    };
    let label = map[a.action] || a.action;
    if (a.action === 'CHOW' && a.options && a.options.length) label = '吃 ' + a.options.map(tileName).join('');
    return label;
  }

  async function doAction(a) {
    if (busy) return;
    busy = true;
    const body = { action: a.action };
    if (a.tile !== undefined && a.tile !== null) body.tile = a.tile;
    if (a.useTiles) body.useTiles = a.useTiles;
    const ok = await unit(() => api.gameAction(roundId, body));
    busy = false;
    if (!ok) toast('操作失败');
    await load(false);
  }

  function onTileClick(t) {
    const s = state;
    if (!s) return;
    // 若处于吃牌选择等，tile 用于带参 action；否则默认打牌
    const chowAction = (s.myActions || []).find(a => a.action === 'CHOW' && a.options && a.options.includes(t));
    if (chowAction && s.phase === 'REACT') { doAction({ ...chowAction, tile: t }); return; }
    doAction({ action: 'DISCARD', tile: t });
  }

  async function showResult(s) {
    const r = s.result || {};
    const deltas = r.deltas || {};
    const lines = Object.entries(deltas).map(([seat, d]) => {
      const name = Number(seat) === s.selfSeat ? '我' : (s.players?.[Number(seat)]?.nickname || ('座位' + seat));
      return name + '：' + (Number(d) >= 0 ? '+' : '') + d;
    });
    const body = r.draw ? '流局' : (r.winnerName || '玩家') + ' 胡牌 · ' + (r.fan || 1) + '番' + (r.fanNames ? '（' + r.fanNames + '）' : '');
    const confirmed = await new Promise(resolve => {
      const mask = h('div', { class: 'modal-mask' });
      const card = h('div', { class: 'modal-card' },
        h('h3', {}, '本局结算'),
        h('p', {}, body),
        h('div', { style: { fontSize: '14px' } }, ...lines.map(l => h('div', {}, l))),
        r.scoreDetail ? h('p', { style: { fontSize: '12px', marginTop: '8px' } }, r.scoreDetail) : null,
        h('div', { class: 'modal-actions' },
          h('button', { class: 'btn ghost', onclick: () => { mask.remove(); resolve(false); } }, '退出'),
          h('button', { class: 'btn primary', onclick: () => { mask.remove(); resolve(true); } }, '继续下一局')
        )
      );
      mask.appendChild(card); document.body.appendChild(mask);
    });
    await unit(() => api.gameContinue(roundId, { agree: confirmed }));
    if (confirmed) {
      // 若有下一局，等服务端推进后跳转
      const next = await silent(() => api.gameRound(roundId));
      if (next && next.nextRoundId) router.replace('table', { roundId: next.nextRoundId });
      else { lastV = -1; lastFrom = -1; load(false); }
    } else router.reset('gameLobby');
  }

  async function showTableMenu() {
    const choice = await actionSheet('牌桌操作', [
      { label: gameVoice.active ? '🎙 关闭语音聊天' : '🎙 开启语音聊天（实时对话）', value: 'mic' },
      { label: '语音报牌：开/关', value: 'voice' },
      { label: '托管 / 取消托管', value: 'trust' },
      { label: '退出本场（转为AI）', value: 'quit', danger: true }
    ]);
    if (choice === 'mic') {
      if (gameVoice.active) { gameVoice.stop(); toast('语音聊天已关闭'); }
      else {
        try {
          const myUid = Number((Session.user || {}).id || 0);
          await gameVoice.start(roundId, myUid);
          gameVoice.sync(state?.voiceUsers || []);
          toast('语音聊天已开启，可与其他玩家实时对话');
        } catch (e) { toast(e.message || '无法开启语音：请允许麦克风权限'); }
      }
    } else if (choice === 'trust') {
      const t = (state.myActions || []).find(a => a.action === 'TRUST' || a.action === 'CANCEL_TRUST');
      if (t) doAction(t); else toast('当前不可托管');
    } else if (choice === 'quit') {
      if (await confirmBox('退出本场', '退出后本场由AI接管，积分按当前结算。确定？')) {
        gameVoice.stop();
        await unit(() => api.leaveGameRoom(state.roomNo));
        router.reset('gameLobby');
      }
    } else if (choice === 'voice') toast('语音报牌已按系统设置开启');
  }

  // WS 事件 -> 重拉权威状态（不重复弹结算）
  const onEvt = () => { if (router.current()?.name === 'table') load(true); };
  gameSocket.onEvent(onEvt);
  load(true);
  polling = setInterval(() => { if (router.current()?.name === 'table' && state?.phase !== 'FINISHED') load(true); }, 2000);
  page._cleanup = () => {
    clearInterval(polling);
    gameVoice.stop();
    gameSocket.listeners = gameSocket.listeners.filter(fn => fn !== onEvt);
    try { window.speechSynthesis?.cancel(); } catch (e) {}
  };
  return page;
}

/** 对局聊天页 */
export function renderTableChat(params = {}) {
  const roundId = Number(params.roundId || 0);
  const page = h('div', { class: 'page chat-page' });
  const msgList = h('div', { class: 'msg-list' });
  const input = h('input', { class: 'input', placeholder: '说点什么…' });
  const sendBtn = h('button', { class: 'btn primary', onclick: doSend }, '发送');
  let chats = [];

  async function load() {
    const s = await silent(() => api.gameRound(roundId));
    chats = s?.chats || [];
    clear(msgList);
    chats.forEach(c => msgList.appendChild(h('div', { class: 'msg-row' + (c.mine ? ' mine' : '') },
      h('div', { class: 'msg-body' }, h('div', { class: 'msg-name' }, c.nickname), h('div', { class: 'bubble' }, c.content)))));
    requestAnimationFrame(() => msgList.scrollTop = msgList.scrollHeight);
  }
  async function doSend() {
    const content = input.value.trim();
    if (!content) return;
    input.value = '';
    if (await unit(() => api.gameChat(roundId, { content }))) load();
  }
  page.appendChild(header('对局聊天', () => router.pop()));
  page.appendChild(msgList);
  page.appendChild(h('div', { class: 'input-bar' }, input, sendBtn));
  const onEvt = () => { if (router.current()?.name === 'tableChat') load(); };
  gameSocket.onEvent(onEvt);
  load();
  const timer = setInterval(() => { if (router.current()?.name === 'tableChat') load(); }, 3000);
  page._cleanup = () => { clearInterval(timer); gameSocket.listeners = gameSocket.listeners.filter(fn => fn !== onEvt); };
  return page;
}
