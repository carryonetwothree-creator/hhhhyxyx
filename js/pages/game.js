/**
 * game.js — 麻将模块（对齐 GameScreens.kt）
 * 大厅 / 房间 / 牌桌 / 结算续局 / 语音报牌。
 * 权威状态全部来自服务端 /api/game/* + /ws/game 事件触发重拉。
 *
 * 牌编码（与 MahjongEngine 一致）：
 *   0-8 万 / 9-17 筒 / 18-26 条 / 27-30 东南西北风 / 31-33 中发白
 * action: DRAW / DISCARD / CHOW / PUNG / KONG / CONCEALED_KONG / ADDED_KONG / WIN / PASS
 *          DECLARE_TING / CANCEL_TRUST / BET / SET_FLOAT
 */

import { h, avatar, clear, toast, header, confirmBox, loading, empty } from '../ui.js';
import { api, unit, silent } from '../api.js';
import { Session } from '../config.js';
import { gameSocket } from '../ws.js';
import { router } from '../router.js';
import { store } from '../store.js';
import { gameVoice } from '../gamevoice.js';
import { refreshBaseData } from './login.js';

/**
 * 退出房间/对局后回大厅：先重置到首页再进入大厅，保证回退栈里一定有首页。
 * 历史 BUG：直接 reset('gameLobby') 会把栈清成 1 层，导致大厅顶栏返回键和浏览器返回键都失效。
 */
function backToLobby() {
  router.reset('home');
  router.navigate('gameLobby');
}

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
function tileSuitMark(t) {
  if (t < 0 || t > 33) return '';
  if (t <= 8) return '万';
  if (t <= 17) return '筒';
  if (t <= 26) return '条';
  return '';
}
function tileColor(t) {
  if (t <= 8) return '#C84E6B';
  if (t <= 17) return '#3D7CBF';
  if (t <= 26) return '#3E9C6B';
  return '#8B5A9E';
}
/** 清晰可爱的麻将牌：主字 + 花色小标（对齐安卓 MahjongTile） */
function tileEl(t, small = false, picked = false, onClick = null, faceDown = false) {
  const props = {
    class: 'tile' + (small ? ' small' : '') + (faceDown ? ' back' : '') + (picked ? ' picked' : ''),
    style: { color: faceDown ? 'transparent' : tileColor(t) }
  };
  if (onClick) props.onclick = onClick;
  const mark = faceDown ? '' : tileSuitMark(t);
  // 注意：h 的签名是 h(tag, props, ...children)，第一个参数必须是标签名。
  // 历史 BUG：曾漏传 'div' 导致 createElement([object Object]) 抛错，牌桌渲染到牌河时崩溃、只剩顶栏。
  const el = h('div', props,
    h('span', { class: 'tile-main' }, faceDown ? '✿' : tileShort(t)),
    mark ? h('span', { class: 'tile-mark' }, mark) : null
  );
  el.title = tileName(t);
  return el;
}
function sortHand(hand) { return [...(hand || [])].sort((a, b) => a - b); }

// ===== 音频：报牌语音 + BGM + 出牌提示音（轻量 WebAudio，无外部资源） =====
let speakEnabled = true;
let lastSpoken = -1;
function speakTile(t) {
  if (!speakEnabled || t === lastSpoken) return;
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
let audioCtx = null;
function tone(freq = 640, dur = 0.07, type = 'sine') {
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    const o = audioCtx.createOscillator(), g = audioCtx.createGain();
    o.type = type; o.frequency.value = freq;
    g.gain.setValueAtTime(0.05, audioCtx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + dur);
    o.connect(g); g.connect(audioCtx.destination);
    o.start(); o.stop(audioCtx.currentTime + dur);
  } catch (e) {}
}
let bgmTimer = null;
function bgmPlaying() { return !!bgmTimer; }
function toggleBgm() {
  if (bgmTimer) { clearInterval(bgmTimer); bgmTimer = null; return false; }
  let i = 0;
  const notes = [523, 587, 659, 784, 659, 587, 523, 440];
  bgmTimer = setInterval(() => { tone(notes[i++ % notes.length], 0.22, 'triangle'); }, 420);
  tone(notes[0], 0.22, 'triangle');
  return true;
}

// ===== 玩法模式 / AI 强度 / 默认规则（对齐安卓 Models.kt） =====
const GAME_MODES = [
  { code: 'TUDAO_HU', label: '推倒胡', desc: '108张·禁吃·碰杠胡·可过·七对十三幺·杠分独立·规则全自定义' }
];
const AI_LEVELS = [
  { code: 'NORMAL', label: '中等', desc: '基础舍牌，节奏轻松' },
  { code: 'SKILLED', label: '熟练', desc: '会算进张，保留搭子' },
  { code: 'MASTER', label: '大师', desc: '争胡避炮，兼顾番数' }
];
function defaultRules() {
  return {
    allowChow: false, allowPung: true, allowKong: true, allowPass: true,
    robKong: true, multiWin: true, withWinds: false, scoringMode: 'FIXED',
    baseScore: 1, capScore: 18, totalRounds: 4, turnTimeoutSec: 60,
    multiWinMode: 'ALL', priorityRules: true, drawDealerKeeps: true, trustEnabled: true,
    minFan: 1, wildMode: 'NONE', randomWildTile: -1, declareTing: false,
    selfDrawOnly: false, kongKeepsTing: false, missingOneSuit: false,
    floatingScore: 0, freeFloat: false, drawKongScore: false, dealerExtra: false,
    allowBet: false, buyHorse: false, chowAnySeat: false
  };
}
function rulesSummary(r) {
  const p = [];
  p.push(r.allowChow ? (r.chowAnySeat ? '吃任意家' : '可吃') : '禁吃');
  p.push(r.allowPung ? '可碰' : '不可碰');
  p.push(r.allowKong ? '可杠' : '不可杠');
  p.push(r.allowPass ? '可过' : '不可过');
  if (r.robKong) p.push('抢杠胡');
  if (r.multiWin) p.push('一炮多响');
  if (r.minFan > 1) p.push(r.minFan + '番起胡');
  p.push(r.withWinds ? '136张' : (r.wildMode === 'RED_JOKER' ? '108张+红中' : '108张'));
  if (r.wildMode === 'RED_JOKER') p.push('红中赖子');
  if (r.wildMode === 'RANDOM') p.push('随机耗子');
  if (r.declareTing) p.push('报听');
  if (r.selfDrawOnly) p.push('只自摸');
  if (r.missingOneSuit) p.push('缺一门');
  if (r.kongKeepsTing) p.push('听口不变杠');
  if (r.freeFloat) p.push('自由飘');
  else if (r.floatingScore > 0) p.push('飘' + r.floatingScore);
  if (r.allowBet) p.push('押注');
  if (r.dealerExtra) p.push('庄分');
  if (r.buyHorse) p.push('买马');
  if (r.drawDealerKeeps) p.push('荒庄连庄');
  if (r.drawKongScore) p.push('流局计杠');
  p.push(r.totalRounds + '局');
  p.push(r.scoringMode === 'MULTIPLIER' ? '倍数封顶' : '固定分');
  return p.join('·');
}

/**
 * 规则编辑器（对齐安卓 RoomConfigPanel）：默认收起，点击展开逐项调整。
 * rules 为可原地修改的对象，onChange 在每次改动后回调（用于刷新摘要）。
 */
function buildRuleEditor(rules, onChange) {
  const wrap = h('div', { class: 'rule-editor' });
  const summary = h('div', { class: 'rule-summary' });
  const body = h('div', { class: 'rule-body', style: { display: 'none' } });
  const arrow = h('span', { class: 'rule-arrow' }, '展开 ▼');
  const head = h('div', { class: 'rule-head' },
    h('div', { class: 'rule-head-text' },
      h('div', { class: 'rule-head-title' }, '玩法规则设置（可展开逐项调整）'),
      summary
    ), arrow
  );
  head.onclick = () => {
    const open = body.style.display === 'none';
    body.style.display = open ? '' : 'none';
    arrow.textContent = open ? '收起 ▲' : '展开 ▼';
  };
  wrap.appendChild(head);
  wrap.appendChild(body);

  const changed = () => { summary.textContent = rulesSummary(rules); if (onChange) onChange(rules); };
  const group = title => body.appendChild(h('div', { class: 'rule-group-title' }, title));

  function toggle(label, key) {
    const btn = h('button', { class: 'rule-toggle' + (rules[key] ? ' on' : '') },
      h('span', { class: 'rt-dot' }, rules[key] ? '✓' : ''), label);
    btn.onclick = () => { rules[key] = !rules[key]; btn.classList.toggle('on', rules[key]); btn.querySelector('.rt-dot').textContent = rules[key] ? '✓' : ''; changed(); };
    body.appendChild(btn);
  }
  function choice(label, key, options) {
    const row = h('div', { class: 'rule-choice' }, h('div', { class: 'rc-label' }, label));
    const seg = h('div', { class: 'rc-seg' });
    const btns = [];
    options.forEach(([code, text]) => {
      const b = h('button', { class: 'rc-btn' + (String(rules[key]) === String(code) ? ' active' : '') }, text);
      b.onclick = () => {
        rules[key] = code;
        if (key === 'multiWinMode') rules.multiWin = code === 'ALL';
        btns.forEach(x => x.classList.remove('active'));
        b.classList.add('active');
        changed();
      };
      btns.push(b); seg.appendChild(b);
    });
    row.appendChild(seg); body.appendChild(row);
  }
  function stepper(label, key, min, max, step) {
    const val = h('span', { class: 'rs-val' }, String(rules[key]));
    const dec = h('button', { class: 'rs-btn' }, '−');
    const inc = h('button', { class: 'rs-btn' }, '+');
    dec.onclick = () => { let v = rules[key] - step; if (v < min) v = max; rules[key] = v; val.textContent = String(v); changed(); };
    inc.onclick = () => { let v = rules[key] + step; if (v > max) v = min; rules[key] = v; val.textContent = String(v); changed(); };
    body.appendChild(h('div', { class: 'rule-stepper' },
      h('span', { class: 'rs-label' }, label), dec, val, inc));
  }

  group('基础');
  choice('局数', 'totalRounds', [['1', '1局'], ['4', '4局'], ['8', '8局']]);
  choice('计分', 'scoringMode', [['FIXED', '固定分'], ['MULTIPLIER', '倍数封顶']]);
  choice('底分', 'baseScore', [['1', '1分'], ['2', '2分'], ['5', '5分']]);
  choice('封顶', 'capScore', [['9', '9'], ['12', '12'], ['18', '18']]);
  choice('牌库', 'withWinds', [['false', '108张'], ['true', '136张带风']]);
  choice('万能牌', 'wildMode', [['NONE', '无'], ['RED_JOKER', '红中赖子'], ['RANDOM', '随机耗子']]);
  stepper('出牌秒数', 'turnTimeoutSec', 10, 120, 10);
  body.appendChild(h('div', { class: 'rule-note' }, '出牌默认 60 秒，最后 10 秒倒计时提醒，超时自动摸打；响应窗口固定 10 秒'));

  group('胡牌');
  toggle('可过', 'allowPass');
  toggle('报听才能胡', 'declareTing');
  toggle('只可自摸', 'selfDrawOnly');
  toggle('必须缺一门', 'missingOneSuit');
  toggle('听口不变才能杠', 'kongKeepsTing');
  toggle('抢杠胡', 'robKong');
  choice('一炮多响', 'multiWinMode', [['ALL', '全响'], ['FIRST', '最先'], ['NEAREST', '最近']]);
  stepper('起胡番数', 'minFan', 1, 8, 1);

  group('鸣牌');
  toggle('可吃', 'allowChow');
  toggle('吃任意一家', 'chowAnySeat');
  toggle('可碰', 'allowPung');
  toggle('可杠', 'allowKong');

  group('杠分与附加');
  toggle('荒庄连庄', 'drawDealerKeeps');
  toggle('流局计杠', 'drawKongScore');
  toggle('庄家加收庄分', 'dealerExtra');
  toggle('允许押注', 'allowBet');
  toggle('连庄买马', 'buyHorse');
  toggle('超时托管', 'trustEnabled');
  toggle('自由飘', 'freeFloat');
  stepper('定飘', 'floatingScore', 0, 4, 1);

  summary.textContent = rulesSummary(rules);
  return wrap;
}

/** 模式 + AI 选择器（大厅与建房页共用），onChange({mode, aiLevel}) */
function buildModeAi(config, onChange) {
  const box = h('div', { class: 'mode-ai-box' });
  box.appendChild(h('div', { class: 'form-label' }, '玩法模式'));
  GAME_MODES.forEach(m => {
    box.appendChild(h('div', { class: 'mode-card selected' },
      h('div', { class: 'mode-row' },
        h('span', { class: 'mode-name' }, m.label),
        h('span', { class: 'mode-rec' }, '推荐')
      ),
      h('div', { class: 'mode-desc' }, m.desc)
    ));
  });
  box.appendChild(h('div', { class: 'form-label' }, 'AI 强度'));
  const seg = h('div', { class: 'ai-seg' });
  const btns = [];
  AI_LEVELS.forEach(lv => {
    const b = h('button', { class: 'ai-btn' + (config.aiLevel === lv.code ? ' active' : '') }, lv.label);
    b.onclick = () => {
      config.aiLevel = lv.code;
      btns.forEach(x => x.classList.remove('active'));
      b.classList.add('active');
      desc.textContent = lv.desc;
      if (onChange) onChange(config);
    };
    btns.push(b); seg.appendChild(b);
  });
  box.appendChild(seg);
  const cur = AI_LEVELS.find(l => l.code === config.aiLevel) || AI_LEVELS[0];
  const desc = h('div', { class: 'ai-desc' }, cur.desc);
  box.appendChild(desc);
  return box;
}

// ===================== 大厅 =====================
export function renderGameLobby() {
  const page = h('div', { class: 'page game-lobby' });
  page.appendChild(header('麻将游戏', () => { if (!router.pop()) router.reset('home'); },
    h('button', { class: 'icon-btn', title: '玩法说明', onclick: () => router.navigate('gameRules') }, '？')
  ));
  const scroll = h('div', { class: 'game-lobby-scroll' });
  page.appendChild(scroll);

  const config = { mode: GAME_MODES[0].code, aiLevel: AI_LEVELS[0].code };
  const rules = defaultRules();
  let busy = false;

  // 顶部积分
  const pointsCard = h('div', { class: 'moment-card lobby-points' });
  pointsCard.appendChild(h('div', { class: 'lp-row' },
    h('div', {},
      h('div', { class: 'list-sub' }, '我的积分'),
      h('div', { class: 'lp-num', id: 'lobby-points-num' }, String(store.get('points') || 10000))
    ),
    h('div', { class: 'lp-tip' }, h('div', {}, '起始积分 10000'), h('div', {}, '每天自动补充 1000（最多补到 10000）'))
  ));
  scroll.appendChild(pointsCard);

  // 搜索加入 + 创建（对齐安卓首屏）
  const joinCard = h('div', { class: 'moment-card' });
  joinCard.appendChild(h('div', { class: 'card-title' }, '一起打麻将'));
  const roomInput = h('input', { class: 'input', placeholder: '输入 6 位房间号', maxlength: '6', inputmode: 'numeric' });
  roomInput.addEventListener('input', () => { roomInput.value = roomInput.value.replace(/\D/g, '').slice(0, 6); });
  const joinBtn = h('button', { class: 'btn primary', onclick: doJoin }, '加入');
  joinCard.appendChild(h('div', { class: 'join-row' }, roomInput, joinBtn));
  joinCard.appendChild(buildModeAi(config, null));
  const ruleEditor = buildRuleEditor(rules, null);
  joinCard.appendChild(ruleEditor);
  const createBtn = h('button', { class: 'btn primary block create-room-btn', onclick: doCreate }, '＋ 创建房间');
  joinCard.appendChild(createBtn);
  scroll.appendChild(joinCard);

  // 继续对局
  const rejoinBox = h('div', { class: 'rejoin-box' });
  scroll.appendChild(rejoinBox);
  // 房间列表
  const listHead = h('div', { class: 'list-head' },
    h('span', { class: 'card-title' }, '房间列表'),
    h('button', { class: 'btn ghost', style: { padding: '5px 12px', fontSize: '12px' }, onclick: () => { drawRooms(); } }, '刷新')
  );
  scroll.appendChild(listHead);
  const listBox = h('div', { class: 'lobby-rooms' });
  scroll.appendChild(listBox);

  async function doJoin() {
    const no = roomInput.value.trim();
    if (!/^\d{6}$/.test(no)) { toast('请输入 6 位房间号'); return; }
    if (busy) return; busy = true;
    const ok = await unit(() => api.joinGameRoom(no));
    busy = false;
    if (ok) router.navigate('room', { roomNo: no });
    else toast('加入失败，请确认房间号');
  }
  async function doCreate() {
    if (busy) return; busy = true; createBtn.disabled = true;
    const body = { themeIndex: null, mode: config.mode, aiLevel: config.aiLevel, rules };
    const no = await silent(() => api.createGameRoom(body));
    busy = false; createBtn.disabled = false;
    if (no) { toast('创建成功'); refreshBaseData(); router.navigate('room', { roomNo: no }); }
    else toast('创建失败，请重试');
  }
  async function drawPoints() {
    const p = await silent(() => api.gamePoints());
    const el = document.getElementById('lobby-points-num');
    if (el && p != null) el.textContent = String(Number(p) || 0);
  }
  async function drawRejoin() {
    const list = await silent(() => api.rejoinableRounds()) || [];
    clear(rejoinBox);
    if (!list.length) return;
    rejoinBox.appendChild(h('div', { class: 'list-sub', style: { margin: '4px 16px' } }, '继续对局（尚未结束）：'));
    list.forEach(r => rejoinBox.appendChild(h('div', { class: 'list-row rejoin-row', onclick: async () => {
      const rid = await silent(() => api.rejoinRound(r.roundId));
      if (rid) router.navigate('table', { roundId: rid }); else toast('重新加入失败');
    } },
      h('div', { style: { fontSize: '22px' } }, '▶'),
      h('div', { class: 'list-main' },
        h('div', { class: 'list-title' }, '房间 ' + r.roomNo + ' · ' + (r.modeLabel || '推倒胡')),
        h('div', { class: 'list-sub' }, (r.hostName || '') + ' · 第 ' + r.roundIndex + '/' + r.totalRounds + ' 局（含结算等待中）')
      ),
      h('span', { class: 'chip' }, '重新加入 ›')
    )));
  }
  async function drawRooms() {
    const rooms = await silent(() => api.gameRooms()) || [];
    clear(listBox);
    if (!rooms.length) { listBox.appendChild(empty('暂无房间，点上方创建吧～')); return; }
    rooms.forEach(r => {
      listBox.appendChild(h('div', { class: 'list-row', onclick: () => router.navigate('room', { roomNo: r.roomNo }) },
        h('div', { style: { fontSize: '24px' } }, '🀄'),
        h('div', { class: 'list-main' },
          h('div', { class: 'list-title' }, '房间 ' + r.roomNo + ' · ' + (r.hostName || '') + ' 的房间'),
          h('div', { class: 'list-sub' }, (r.modeLabel || '推倒胡') + ' · AI' + (r.aiLevelLabel || '')),
          r.rulesDesc ? h('div', { class: 'list-sub rules-desc' }, r.rulesDesc) : null
        ),
        h('div', { style: { textAlign: 'right' } },
          h('div', { class: 'chip' }, r.playerCount + '/4 人'),
          h('div', { class: 'list-sub' }, r.status === 'PLAYING' ? '对局中' : (r.status === 'READY' ? '准备中' : r.status))
        )
      ));
    });
  }

  drawPoints(); drawRejoin(); drawRooms();
  const onEvt = obj => {
    const t = typeof obj === 'string' ? obj : (obj && (obj.event || obj.type)) || '';
    if (String(t).includes('room') || String(t).includes('invite')) { drawRooms(); drawRejoin(); }
  };
  gameSocket.onEvent(onEvt);
  const timer = setInterval(() => {
    if (router.current()?.name !== 'gameLobby') return;
    drawRooms(); drawPoints();
  }, 4000);
  page._cleanup = () => {
    clearInterval(timer);
    gameSocket.listeners = gameSocket.listeners.filter(fn => fn !== onEvt);
  };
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
      '房主一人即可开局，其余三席由 AI 补齐。\n',
      '胡牌者下局做庄，庄家连胡连庄；流局轮庄。每局结束可选择继续或退出。'),
    h('div', { style: { marginTop: '12px' } },
      h('span', { class: 'chip' }, '0-8 万'), h('span', { class: 'chip' }, '9-17 筒'),
      h('span', { class: 'chip' }, '18-26 条'), h('span', { class: 'chip' }, '27-33 风箭')
    )
  ));
  return page;
}

// ===================== 创建房间（独立入口，保留以兼容历史跳转） =====================
export function renderCreateRoom() {
  const page = h('div', { class: 'page' });
  const config = { mode: GAME_MODES[0].code, aiLevel: AI_LEVELS[0].code };
  const rules = defaultRules();
  const createBtn = h('button', { class: 'btn primary block', style: { marginTop: '18px' } }, '创建房间');
  let busy = false;
  createBtn.onclick = async () => {
    if (busy) return; busy = true; createBtn.disabled = true;
    const body = { themeIndex: null, mode: config.mode, aiLevel: config.aiLevel, rules };
    const no = await silent(() => api.createGameRoom(body));
    busy = false; createBtn.disabled = false;
    if (no) { toast('创建成功'); refreshBaseData(); router.replace('room', { roomNo: no }); }
    else toast('创建失败，请重试');
  };
  page.appendChild(header('创建房间', () => router.pop()));
  page.appendChild(h('div', { style: { padding: '16px', flex: 1, overflowY: 'auto' } },
    h('div', { class: 'moment-card', style: { margin: '0 0 12px' } }, buildModeAi(config, null)),
    h('div', { class: 'moment-card', style: { margin: '0' } }, buildRuleEditor(rules, null)),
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
  }

  function draw() {
    clear(page);
    if (!detail) { page.appendChild(loading()); return; }
    page.appendChild(header('房间 ' + roomNo, () => leaveAndBack()));
    const box = h('div', { class: 'room-scroll' });
    // 房间号 + 玩法 + 主题/BGM
    box.appendChild(h('div', { class: 'moment-card room-info' },
      h('div', { class: 'list-sub' }, '房间号'),
      h('div', { class: 'room-code' }, roomNo),
      h('div', { class: 'room-meta' }, (detail.modeLabel || '推倒胡') + ' · AI' + (detail.aiLevelLabel || '')),
      detail.rulesDesc ? h('div', { class: 'list-sub room-rules' }, '规则：' + detail.rulesDesc) : null,
      h('div', { class: 'list-sub' }, '主题 ' + (((detail.themeIndex || 0) % 20) + 1) + ' · 每局随机 · BGM ' + (((detail.bgmIndex || 0) % 20) + 1) + '/20'),
      h('div', { style: { marginTop: '8px', fontWeight: '700', color: '#F2789A' } }, '我的积分 ' + (detail.myScore || 0))
    ));
    // 四个座位
    const seats = h('div', { class: 'moment-card' });
    for (let i = 0; i < 4; i++) {
      const p = (detail.players || []).find(x => x.seat === i);
      const isMe = p && (p.userId != null && p.userId === (Session.user || {}).id || p.nickname === (Session.user || {}).nickname);
      seats.appendChild(h('div', { class: 'list-row', style: { borderBottom: '1px solid #F3E9E4' } },
        h('div', { class: 'seat-badge' + (p && p.ai ? ' ai' : '') }, p ? (p.ai ? 'AI' : '友') : '空'),
        h('div', { class: 'list-main' },
          h('div', { class: 'list-title' }, p ? (p.nickname + (isMe ? '（我' + (detail.mineHost && i === 0 ? '·房主' : '') + '）' : '')) : '空座位'),
          h('div', { class: 'list-sub' }, p ? ('积分 ' + (p.score || 0)) : '等待加入')
        ),
        p && !p.ai ? h('span', { class: 'chip' + (p.ready ? ' ready' : '') }, p.ready ? '已准备' : '未准备')
          : (p ? h('span', { class: 'chip' }, 'AI') : null)
      ));
    }
    box.appendChild(seats);
    // 操作
    const actions = h('div', { class: 'room-actions' });
    actions.appendChild(h('button', { class: 'btn ' + (detail.mineReady ? 'ghost' : 'primary') + ' block', onclick: async () => {
      const next = !detail.mineReady;
      if (await unit(() => api.readyGameRoom(roomNo, { ready: next }))) { toast(next ? '已准备' : '已取消准备'); load(); }
    } }, detail.mineReady ? '取消准备' : '准备'));
    actions.appendChild(h('button', { class: 'btn ghost block', onclick: () => inviteFriendPicker() }, '邀请好友'));
    if (detail.mineHost) {
      actions.appendChild(h('button', { class: 'btn mint block', onclick: async () => {
        const rid = await silent(() => api.startGameRoom(roomNo));
        if (rid) router.replace('table', { roundId: rid }); else toast('开局失败，请重试');
      } }, '开始对局（缺人由可爱 AI 补齐）'));
      actions.appendChild(h('button', { class: 'btn danger block', onclick: async () => {
        if (await confirmBox('解散房间', '确定解散该房间？')) {
          if (await unit(() => api.dissolveGameRoom(roomNo))) { toast('房间已解散'); backToLobby(); }
        }
      } }, '解散房间'));
    }
    if (detail.roundId && detail.status === 'PLAYING') {
      actions.appendChild(h('button', { class: 'btn primary block', onclick: () => router.replace('table', { roundId: detail.roundId }) }, '进入对局'));
    }
    actions.appendChild(h('button', { class: 'btn ghost block', onclick: leaveAndBack }, '退出房间'));
    box.appendChild(actions);
    page.appendChild(box);
  }

  async function leaveAndBack() {
    await unit(() => api.leaveGameRoom(roomNo));
    backToLobby();
  }

  function inviteFriendPicker() {
    const friends = store.get('friends') || [];
    if (!friends.length) { toast('还没有好友，先去添加好友吧'); return; }
    const mask = h('div', { class: 'modal-mask' });
    const card = h('div', { class: 'modal-card invite-card' }, h('h3', {}, '邀请好友'));
    friends.forEach(f => {
      const label = (f.remark && f.remark.trim()) ? f.remark : f.nickname;
      card.appendChild(h('button', { class: 'sheet-item invite-item', onclick: async () => {
        if (await unit(() => api.inviteGameFriend(roomNo, { userNo: f.userNo }))) { toast('已邀请 ' + label); mask.remove(); }
        else toast('邀请失败');
      } },
        avatar(f.avatarUrl, label, 38),
        h('span', { class: 'invite-name' }, label),
        (f.remark && f.remark.trim()) ? h('span', { class: 'invite-sub' }, f.nickname) : null,
        h('span', { class: 'invite-go' }, '邀请')
      ));
    });
    card.appendChild(h('button', { class: 'btn ghost block', style: { marginTop: '10px' }, onclick: () => mask.remove() }, '关闭'));
    mask.appendChild(card);
    mask.addEventListener('click', e => { if (e.target === mask) mask.remove(); });
    document.body.appendChild(mask);
  }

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
  let state = null, polling = null, tickTimer = null, resultWaitTimer = null;
  let lastV = -1, lastFrom = -1, busy = false;
  let selected = null;            // 选中的手牌（出牌/杠用）
  let speakOn = speakEnabled;     // 语音报牌开关
  let bgmOn = false;              // BGM 开关（默认关，用户可开）
  let quitGuard = false;          // 退出请求期间屏蔽推送，避免被拉回
  let currentRoomNo = '';         // 当前房间号（load 后填入，供大退通知用）
  let exitNotified = false;       // 大退通知只发一次，避免 pagehide/visibilitychange/服务端兜底重复处理
  let backgroundTimer = null;     // 切后台宽限期计时器（60s）

  /** 网页大退/切后台超时：通知服务端退出本场（座位转 AI）。用 keepalive 保证卸载后请求仍能发出 */
  function notifyExitOnLeave() {
    if (exitNotified || quitGuard) return;
    const no = currentRoomNo || (state && state.roomNo);
    if (!no) return;
    exitNotified = true;
    gameVoice.stop();
    silent(() => api.leaveGameRoomBeacon(no));
  }
  /** 页面卸载/隐藏：立刻发一次（浏览器大退）；回前台在宽限期内取消 */
  function onPageHide() { notifyExitOnLeave(); }
  function onVisibility() {
    if (document.hidden) {
      if (!backgroundTimer) backgroundTimer = setTimeout(notifyExitOnLeave, 60_000);
    } else {
      if (backgroundTimer) { clearTimeout(backgroundTimer); backgroundTimer = null; }
    }
  }
  window.addEventListener('pagehide', onPageHide);
  window.addEventListener('beforeunload', onPageHide);
  document.addEventListener('visibilitychange', onVisibility);

  // ===== 横屏生命周期：进入牌桌全屏铺满 + 尝试锁横屏 + 竖屏引导（iOS 不支持锁方向时兜底） =====
  document.body.classList.add('in-game');
  document.body.classList.remove('rotate-dismissed');
  const rotateHint = h('div', { class: 'rotate-hint' },
    h('div', { class: 'rh-icon' }, '📱'),
    h('div', { class: 'rh-title' }, '请横屏游玩麻将'),
    h('div', { class: 'rh-sub' }, '横屏后牌河、手牌更大更清晰，操作更顺手。请将设备旋转至横屏。'),
    h('button', { class: 'rh-btn', onclick: () => document.body.classList.add('rotate-dismissed') }, '仍要竖屏游玩')
  );
  document.body.appendChild(rotateHint);
  try { if (screen.orientation && screen.orientation.lock) screen.orientation.lock('landscape').catch(() => {}); } catch (e) {}

  // ===== 沉浸式全屏：浏览器标签页打开时地址栏/标题栏会占约 1/3 屏幕，CSS 无法隐藏 =====
  // 唯一可靠入口是浏览器全屏 API（需用户手势）。standalone(PWA) 模式下本来就没有浏览器栏，无需处理。
  function isStandalone() {
    return window.matchMedia && window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
  }
  function requestFullscreen() {
    try {
      const el = document.documentElement;
      const req = el.requestFullscreen || el.webkitRequestFullscreen || el.mozRequestFullScreen;
      if (req) { const p = req.call(el); if (p && p.catch) p.catch(() => {}); }
      // 全屏后再次尝试锁横屏
      try { if (screen.orientation && screen.orientation.lock) screen.orientation.lock('landscape').catch(() => {}); } catch (e) {}
    } catch (e) {}
    // 隐藏引导条
    const tip = document.querySelector('.immerse-tip'); if (tip) tip.remove();
  }
  if (!isStandalone()) {
    // 非 PWA 安装态：顶部加一条轻提示，点「全屏对局」隐藏浏览器栏（一次即可）
    const immerseTip = h('div', { class: 'immerse-tip' },
      h('span', {}, '浏览器栏占用屏幕？'),
      h('button', { onclick: requestFullscreen }, '全屏对局'),
      h('span', { class: 'it-close', onclick: e => e.target.parentNode.remove() }, '✕')
    );
    document.body.appendChild(immerseTip);
  }

  let loadInflight = false, pendingLoad = false;
  async function load(playSound = true) {
    if (quitGuard) return;
    // 节流去重：WS 事件与轮询可能同帧叠加，合并为单次请求，避免整页重绘抖动与响应变慢
    if (loadInflight) { pendingLoad = pendingLoad || playSound; return; }
    loadInflight = true;
    try {
      const s = await silent(() => api.gameRound(roundId));
      if (!s) { if (!state) page.appendChild(empty('获取牌局失败')); return; }
      state = s;
      if (s.roomNo) currentRoomNo = s.roomNo;
      // 新一轮：自动进入
      if (s.nextRoundId && s.nextRoundId !== roundId) { router.replace('table', { roundId: s.nextRoundId }); return; }
      draw();
      // 按服务端权威名单同步语音连接
      if (gameVoice.active && gameVoice.roundId === roundId) gameVoice.sync(s.voiceUsers || []);
      if (playSound && s.lastTile >= 0 && (s.lastTile !== lastV || s.lastFromSeat !== lastFrom)) {
        lastV = s.lastTile; lastFrom = s.lastFromSeat;
        speakTile(s.lastTile); tone(520, 0.06, 'triangle');
      }
      if (s.phase === 'FINISHED' && s.result) showResult(s);
    } finally {
      loadInflight = false;
      if (pendingLoad) {
        const withSound = pendingLoad; pendingLoad = false;
        setTimeout(() => { if (router.current()?.name === 'table') load(withSound); }, 80);
      }
    }
  }

  function draw() {
    clear(page);
    const s = state;
    if (!s) { page.appendChild(loading()); return; }
    const me = s.selfSeat || 0;
    // 顶栏（对齐安卓：返回/模式/庄家/牌墙/音乐/语音/聊天/退出）
    const backBtn = h('button', { class: 'tbl-icon', onclick: () => confirmQuit() }, '‹');
    const musicBtn = h('button', { class: 'tbl-icon', title: '音乐开关', onclick: () => { bgmOn = toggleBgm(); musicBtn.textContent = bgmOn ? '♫' : '♪'; musicBtn.classList.toggle('off', !bgmOn); } }, bgmOn ? '♫' : '♪');
    if (!bgmOn) musicBtn.classList.add('off');
    const voiceChatBtn = h('button', { class: 'tbl-icon', title: '语音聊天', onclick: () => toggleMic() }, gameVoice.active ? '🎙' : '🎤');
    const chatBtn = h('button', { class: 'tbl-icon', title: '聊天', onclick: () => router.navigate('tableChat', { roundId }) }, '💬');
    const fullBtn = h('button', { class: 'tbl-icon', title: '全屏对局', onclick: () => {
      if (document.fullscreenElement || document.webkitFullscreenElement) {
        try { (document.exitFullscreen || document.webkitExitFullscreen).call(document); } catch (e) {}
      } else requestFullscreen();
    } }, '⛶');
    const quitBtn = h('button', { class: 'tbl-icon', title: '退出本场', onclick: () => confirmQuit() }, '↪');
    const dealerName = (s.players || []).find(p => p.seat === s.dealerSeat)?.nickname;
    const dealerText = '庄：' + (s.dealerSeat === me ? '我' : (dealerName || ('座位' + (s.dealerSeat + 1)))) + ((s.dealerStreak || 1) > 1 ? ' 连' + s.dealerStreak : '');
    page.appendChild(h('div', { class: 'table-top' },
      backBtn,
      h('div', { class: 'tt-title' },
        h('div', { class: 'tt-line' }, '第 ' + (s.roundIndex || 1) + '/' + (s.totalRounds || 4) + ' 局 · ' + (s.modeLabel || '推倒胡') + ' · AI' + (s.aiLevelLabel || '')),
        h('div', { class: 'tt-line tt-sub' }, dealerText + ' · 牌墙 ' + (s.wallLeft || 0)),
        s.rulesDesc ? h('div', { class: 'tt-line tt-rules' }, s.rulesDesc) : null
      ),
      h('div', { class: 'tt-icons' }, musicBtn, voiceChatBtn, chatBtn, fullBtn, quitBtn)
    ));

    // 中央牌河：四家围绕（对齐安卓 CenterRiverBoard，按自己座位相对排布）
    const discards = s.discards || [];
    const board = h('div', { class: 'river-board' });
    const order = [(me + 2) % 4, (me + 3) % 4, (me + 1) % 4, me];
    order.forEach((seat, idx) => {
      const p = (s.players || []).find(x => x.seat === seat);
      const tiles = discards[seat] || [];
      const side = h('div', { class: 'river-side river-' + idx },
        h('div', { class: 'river-name' }, seat === me ? '我' : (p ? p.nickname : '座位' + (seat + 1)))
      );
      tiles.forEach((t, i) => {
        const isLast = seat === s.lastFromSeat && i === tiles.length - 1;
        side.appendChild(tileEl(t, true, isLast, null, false));
      });
      board.appendChild(side);
    });
    board.appendChild(h('div', { class: 'river-wall' },
      h('div', { class: 'rw-num' }, String(s.wallLeft || 0)),
      h('div', { class: 'rw-label' }, '余牌')
    ));
    page.appendChild(h('div', { class: 'table-center' }, board));

    // 四家信息（含副露）
    (s.players || []).forEach(p => {
      const seat = p.seat;
      const melds = (s.melds || [])[seat] || [];
      const meldWrap = h('div', { class: 'meld-row' });
      melds.forEach(m => m.forEach(t => meldWrap.appendChild(tileEl(t, true))));
      const info = h('div', { class: 'seat-info s' + ((seat - me + 4) % 4) },
        h('div', { class: 'si-name' }, (p.ai ? '🤖 ' : '') + p.nickname + (seat === me ? '（我）' : '')),
        h('div', { class: 'si-score' }, '🀄' + (p.handCount || 0) + ' · ' + (p.score || 0)),
        h('div', { class: 'si-flags' },
          seat === s.turnSeat ? h('span', { class: 'flag-turn' }, '● 出牌中') : null,
          (s.declaredTing && s.declaredTing[seat]) ? h('span', { class: 'flag-ting' }, '报听') : null,
          (s.trustedSeats || []).includes(seat) ? h('span', { class: 'flag-trust' }, '托管') : null
        ),
        melds.length ? meldWrap : null
      );
      page.appendChild(info);
    });

    // 自己的手牌（点击选中）——局部刷新，不再整页重建（响应更快）
    const hand = sortHand(s.myHand);
    const handBar = h('div', { class: 'hand-bar' });
    const handEls = [];
    hand.forEach(t => {
      const el = tileEl(t, false, selected === t, () => {
        selected = selected === t ? null : t;
        // 仅切换选中样式 + 重建操作区（出牌/杠按钮依赖 selected），不重绘牌河/四家/顶栏
        handEls.forEach(e => e.el.classList.toggle('picked', e.t === selected));
        const oldBar = page.querySelector('.action-bar');
        if (oldBar) oldBar.remove();
        drawActions(s, me);
      });
      handEls.push({ el, t });
      if (s.myDrawnTile >= 0 && t === s.myDrawnTile && hand[hand.length - 1] === t) el.classList.add('drawn');
      handBar.appendChild(el);
    });
    page.appendChild(handBar);

    // 听牌提示（仅在摸打阶段）
    if (s.phase === 'DISCARD' && s.turnSeat === me && (s.tingHints || []).length) {
      const hintBar = h('div', { class: 'ting-hints' }, h('span', { class: 'th-label' }, '听牌 '));
      (s.tingHints || []).slice(0, 12).forEach(hint => {
        hintBar.appendChild(h('span', { class: 'th-item' },
          '打' + tileName(hint.discardTile) + '→' + (hint.winTiles || []).map(tileName).join('、')));
      });
      page.appendChild(hintBar);
    }

    // 操作区（对齐安卓 ActionButtons）
    drawActions(s, me);
    updateCountdown();
  }

  function drawActions(s, me) {
    const myActions = s.myActions || [];
    const acts = myActions.filter(a => a.action !== 'DRAW');
    const isMyTurn = s.turnSeat === me && (s.phase === 'DRAW' || s.phase === 'DISCARD');
    const hasReact = acts.length > 0;
    if (!hasReact && !s.canSelfWin && !isMyTurn && !s.canDeclareTing && !s.canBet && !s.trustedSeats?.includes(me)) return;

    const bar = h('div', { class: 'action-bar' });
    // 倒计时（响应窗口 / 出牌回合）
    if (hasReact && (s.actionSecondsLeft > 0 || s.actionDeadlineAt > 0)) bar.appendChild(countdownEl('action', s));
    else if (isMyTurn && (s.turnSecondsLeft > 0 || s.turnDeadlineAt > 0)) bar.appendChild(countdownEl('turn', s));

    // 摸牌
    if (s.phase === 'DRAW' && s.turnSeat === me) {
      bar.appendChild(h('button', { class: 'act-btn chip', onclick: () => act({ action: 'DRAW' }) }, '摸牌'));
    }
    // 出牌（需选中）
    if (s.phase === 'DISCARD' && s.turnSeat === me) {
      const discardBtn = h('button', { class: 'act-btn' + (selected != null ? '' : ' disabled'), onclick: () => {
        if (selected != null) { const t = selected; selected = null; act({ action: 'DISCARD', tile: t }); }
      } }, '出牌');
      bar.appendChild(discardBtn);
      if (s.canSelfWin) bar.appendChild(h('button', { class: 'act-btn win', onclick: () => act({ action: 'WIN' }) }, '自摸' + (s.selfWinFan || 1) + '番'));
      if (s.declaredTing?.[me] !== true) {
        if (selected != null) bar.appendChild(h('button', { class: 'act-btn', onclick: () => act({ action: 'CONCEALED_KONG', tile: selected }) }, '暗杠'));
        const melds = (s.melds || [])[me] || [];
        if (melds.some(m => m.length === 3 && m[0] === selected && m[1] === selected && m[2] === selected)) {
          bar.appendChild(h('button', { class: 'act-btn', onclick: () => act({ action: 'ADDED_KONG', tile: selected }) }, '补杠'));
        }
      }
    }
    // 响应动作：胡/碰/杠/吃（吃支持多组选择）
    acts.forEach(a => {
      if (a.action === 'CHOW') {
        const opts = a.options || [];
        for (let i = 0; i + 1 < opts.length; i += 2) {
          const pair = opts.slice(i, i + 2);
          bar.appendChild(h('button', { class: 'act-btn', onclick: () => act({ action: 'CHOW', tile: a.tile, useTiles: pair }) },
            '吃' + pair.map(tileShort).join('')));
        }
      } else {
        const label = ({ PASS: '过', WIN: '胡', PUNG: '碰', KONG: '杠' })[a.action] || a.action;
        const cls = 'act-btn' + (a.action === 'WIN' ? ' win' : '');
        bar.appendChild(h('button', { class: cls, onclick: () => act({ action: a.action, tile: a.tile }) }, label));
      }
    });
    // 过（服务端的 PASS 只在响应阶段有效，此处按 allowPass 显示）
    if (hasReact && s.rules && s.rules.allowPass !== false) {
      bar.appendChild(h('button', { class: 'act-btn ghost', onclick: () => act({ action: 'PASS' }) }, '过'));
    }
    if (s.canDeclareTing) bar.appendChild(h('button', { class: 'act-btn', onclick: () => act({ action: 'DECLARE_TING' }) }, '报听'));
    if (s.canBet) [1, 2, 3].forEach(v => bar.appendChild(h('button', { class: 'act-btn chip', onclick: () => act({ action: 'BET', tile: v }) }, '押' + v)));
    if (s.rules && s.rules.freeFloat === true && (s.phase === 'DRAW' || s.phase === 'DISCARD')) {
      for (let v = 0; v <= 4; v++) bar.appendChild(h('button', { class: 'act-btn chip', onclick: () => act({ action: 'SET_FLOAT', tile: v }) }, '飘' + v));
    }
    if ((s.trustedSeats || []).includes(me)) bar.appendChild(h('button', { class: 'act-btn chip', onclick: () => act({ action: 'CANCEL_TRUST' }) }, '取消托管'));
    if (s.declaredTing?.[me] === true) bar.appendChild(h('span', { class: 'act-flag' }, '已报听'));
    if (s.phase === 'DRAW' && s.turnSeat !== me) {
      const who = (s.players || []).find(p => p.seat === s.turnSeat)?.nickname || '';
      bar.appendChild(h('span', { class: 'act-flag' }, '等待 ' + who + ' 出牌…'));
    }
    page.appendChild(bar);
  }

  function countdownEl(kind, s) {
    const isAction = kind === 'action';
    const wrap = h('div', { class: 'cd-wrap' + (isAction ? ' cd-action' : ' cd-turn'), id: 'cd-' + kind },
      h('div', { class: 'cd-text' }, (isAction ? '剩余 ' : '出牌剩余 ') + (isAction ? s.actionSecondsLeft : s.turnSecondsLeft) + '秒'),
      h('div', { class: 'cd-bar' }, h('div', { class: 'cd-fill' }))
    );
    wrap._deadline = isAction ? (s.actionDeadlineAt || 0) : (s.turnDeadlineAt || 0);
    wrap._window = (isAction ? (s.actionWindowSec || 10) : (s.turnWindowSec || 60)) * 1000;
    wrap._isAction = isAction;
    return wrap;
  }
  function updateCountdown() {
    ['action', 'turn'].forEach(kind => {
      const el = document.getElementById('cd-' + kind);
      if (!el || !el._deadline) return;
      const leftMs = Math.max(0, el._deadline - Date.now());
      const left = Math.ceil(leftMs / 1000);
      const fraction = Math.min(1, leftMs / (el._window || 1000));
      const urgent = left <= (el._isAction ? 3 : 10);
      const text = el.querySelector('.cd-text');
      const fill = el.querySelector('.cd-fill');
      text.textContent = (el._isAction ? '剩余 ' : (urgent ? '出牌仅剩 ' : '出牌剩余 ')) + left + '秒' + (urgent && !el._isAction ? ' · 超时自动摸打' : '');
      text.classList.toggle('urgent', urgent);
      fill.style.width = (fraction * 100) + '%';
      fill.classList.toggle('urgent', urgent);
    });
  }

  async function act(a) {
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

  async function toggleMic() {
    if (gameVoice.active) { gameVoice.stop(); toast('语音聊天已关闭'); draw(); return; }
    try {
      const myUid = Number((Session.user || {}).id || 0);
      await gameVoice.start(roundId, myUid);
      gameVoice.sync(state?.voiceUsers || []);
      toast('语音聊天已开启，可与其他玩家实时对话');
    } catch (e) { toast((e && e.message) || '无法开启语音：请允许麦克风权限'); }
    draw();
  }

  function confirmQuit() {
    confirmBox('退出本场对局', '退出后该座位由可爱 AI 接管，本局积分不再计入你的账户。确定退出吗？',
      { okText: '确定退出' }).then(async yes => {
      if (!yes) return;
      quitGuard = true;
      gameVoice.stop();
      await unit(() => api.leaveGameRoom(state?.roomNo || ''));
      backToLobby();
    });
  }

  async function showResult(s) {
    if (s._resultShown) return;
    s._resultShown = true;
    const r = s.result || {};
    const deltas = Object.entries(r.deltas || {}).map(([seat, d]) => {
      const name = Number(seat) === s.selfSeat ? '我' : ((s.players || []).find(p => p.seat === Number(seat))?.nickname || ('座位' + (Number(seat) + 1)));
      const v = Number(d);
      return { name, v };
    });
    const statusBox = h('div', { class: 'result-status' });
    const voteList = h('div', { class: 'result-votes' });
    const actions = h('div', { class: 'modal-actions' });
    // 已有结算弹窗时不再重复弹出（WS/轮询竞态防护）
    if (document.querySelector('.result-card')) return;
    const mask = h('div', { class: 'modal-mask' });
    let myVote = (s.continueVotes || {})[s.selfSeat];

    function paintStatus() {
      clear(statusBox); clear(voteList); clear(actions);
      const next = state && state.nextRoundId;
      if (next) {
        statusBox.appendChild(h('div', { class: 'result-wait' }, '新一轮已开始，正在进入对局…'));
        actions.appendChild(h('button', { class: 'btn ghost', onclick: () => { mask.remove(); router.replace('table', { roundId: next }); } }, '进入新一局'));
      } else if (myVote === 'YES') {
        statusBox.appendChild(h('div', { class: 'result-wait' }, '你已选择继续，正在等待其他玩家…'));
        actions.appendChild(h('span', { class: 'result-wait-text' }, '等待其他玩家加入中…'));
      } else if (r.finalRound) {
        statusBox.appendChild(h('div', { class: 'result-wait' }, '房间局数已打满，本场结束'));
        actions.appendChild(h('button', { class: 'btn primary', onclick: () => { mask.remove(); backToLobby(); } }, '返回大厅'));
      } else {
        statusBox.appendChild(h('div', {}, '是否继续下一局？'));
        actions.appendChild(h('button', { class: 'btn ghost', onclick: async () => {
          if (await unit(() => api.gameContinue(roundId, { agree: false }))) { mask.remove(); toast('已退出本场对局'); backToLobby(); }
        } }, '暂不继续'));
        actions.appendChild(h('button', { class: 'btn primary', onclick: async () => {
          if (await unit(() => api.gameContinue(roundId, { agree: true }))) { myVote = 'YES'; paintStatus(); }
        } }, '继续下一局'));
      }
      const cur = state || s;
      (cur.players || []).filter(p => !p.ai).forEach(p => {
        const v = (cur.continueVotes || {})[p.seat];
        const label = v === 'YES' ? '✓ 已准备，等待中' : (v === 'NO' ? '已退出' : '等待选择…');
        voteList.appendChild(h('div', {}, (p.nickname || '玩家') + '：' + label));
      });
    }

    const card = h('div', { class: 'modal-card result-card' },
      h('h3', {}, r.finalRound ? '总结算' : '本局结算'),
      h('div', { class: 'result-headline' }, r.draw ? '流局 · 积分不变'
        : ((r.winnerName || '玩家') + ' 胡牌 · ' + (r.fan || 1) + '番')),
      r.fanNames ? h('div', { class: 'result-fans' }, r.fanNames) : null,
      r.scoreDetail ? h('div', { class: 'result-detail' }, r.scoreDetail) : null,
      r.horseText ? h('div', { class: 'result-detail' }, '买马：' + r.horseText) : null,
      h('div', { class: 'result-round' }, '第 ' + s.roundIndex + '/' + s.totalRounds + ' 局'),
      s.nextDealerSeat >= 0 && !r.finalRound ? h('div', { class: 'result-next-dealer' },
        '下局庄家：' + ((s.players || []).find(p => p.seat === s.nextDealerSeat)?.nickname || ('座位' + (s.nextDealerSeat + 1)))
        + (s.nextDealerSeat === s.dealerSeat ? '（连庄）' : '')) : null,
      h('div', { class: 'result-deltas' }, ...deltas.map(d => h('div', { class: 'result-delta' + (d.v >= 0 ? ' up' : ' down') },
        d.name + ' ' + (d.v >= 0 ? '+' : '') + d.v))),
      statusBox, voteList, actions
    );
    mask.appendChild(card);
    mask.addEventListener('click', e => { if (e.target === mask && (r.finalRound || state?.nextRoundId)) mask.remove(); });
    document.body.appendChild(mask);
    paintStatus();

    // 等下一局出现后自动进入；期间同步刷新各真人投票状态（对齐安卓结算弹窗实时重绘）
    const waitNext = setInterval(async () => {
      if (!document.body.contains(mask) || router.current()?.name !== 'table') { clearInterval(waitNext); return; }
      const fresh = await silent(() => api.gameRound(roundId));
      if (!fresh) return;
      state = fresh;
      if (fresh.phase === 'FINISHED') paintStatus();
      if (fresh.nextRoundId) {
        clearInterval(waitNext);
        const nx = fresh.nextRoundId;
        mask.remove();
        router.replace('table', { roundId: nx });
      }
    }, 1500);
    resultWaitTimer = setTimeout(() => clearInterval(waitNext), 60000);
  }

  const onEvt = () => { if (router.current()?.name === 'table' && state?.phase !== 'FINISHED') load(true); };
  gameSocket.onEvent(onEvt);
  load(true);
  // 轮询降为兜底（WS 推送为主）：3.5s 一次，配合 load 去重，显著降低请求与重绘频率
  polling = setInterval(() => { if (router.current()?.name === 'table' && state?.phase !== 'FINISHED') load(false); }, 3500);
  tickTimer = setInterval(updateCountdown, 250);
  page._cleanup = () => {
    clearInterval(polling); clearInterval(tickTimer);
    if (resultWaitTimer) { clearTimeout(resultWaitTimer); resultWaitTimer = null; }
    // 大退判定：移除生命周期监听、清后台宽限期计时器（正常退出走 confirmQuit，这里不重复发退出）
    window.removeEventListener('pagehide', onPageHide);
    window.removeEventListener('beforeunload', onPageHide);
    document.removeEventListener('visibilitychange', onVisibility);
    if (backgroundTimer) { clearTimeout(backgroundTimer); backgroundTimer = null; }
    // 退出牌桌：解除横屏引导层、沉浸提示与全屏模式（WS 事件定时器等原有清理保持不动）
    document.body.classList.remove('in-game', 'rotate-dismissed');
    if (rotateHint.parentNode) rotateHint.parentNode.removeChild(rotateHint);
    const immerseTip = document.querySelector('.immerse-tip'); if (immerseTip) immerseTip.remove();
    try {
      if (document.fullscreenElement || document.webkitFullscreenElement) {
        (document.exitFullscreen || document.webkitExitFullscreen).call(document);
      }
    } catch (e) {}
    try { if (screen.orientation && screen.orientation.unlock) screen.orientation.unlock(); } catch (e) {}
    gameVoice.stop();
    gameSocket.listeners = gameSocket.listeners.filter(fn => fn !== onEvt);
    try { if (bgmTimer) { clearInterval(bgmTimer); bgmTimer = null; } } catch (e) {}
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
    // 真正滚动的是 #app，不能只滚 msgList（与私聊/群聊同一历史 BUG）
    const scrollLatest = () => {
      const app = document.getElementById('app');
      if (app) app.scrollTop = app.scrollHeight;
      msgList.scrollTop = msgList.scrollHeight;
    };
    requestAnimationFrame(() => requestAnimationFrame(scrollLatest));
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
