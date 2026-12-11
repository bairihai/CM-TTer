/**
 * 源码大富翁（旧世界定制课活动复活 + 故宫神兽/限定专属蛋私服模块）
 *
 * 兼容编程猫定制课原版 4 个 REST 接口协议：
 *   - GET   /v2/activity-chess/activities/current
 *   - GET   /v2/activity-chess/boards/users
 *   - PATCH /v2/activity-chess/dices/users/roll
 *   - GET   /v2/activity-chess/gift-records/monthly
 *
 * 同时提供 /api/monopoly/* 供内置 /__monopoly 界面与测试调用。
 * 踩中的源码晶石与所有源码蛋（含 210–217 故宫神兽蛋、204 星光蛋、205 赤星蛋、
 * 218 闪耀涂涂狐蛋、219 卓越派派龟蛋）实时同步至 shared-wallet.json，
 * 打开源码精灵培养器即可直接孵化！
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const sharedWallet = require('./shared-wallet');

const SAVE_PATH = path.join(__dirname, 'save-monopoly.json');

// 24 格蛇形典藏棋盘：覆盖 7 只官方故宫神兽定向蛋 (211-217)、随机故宫蛋 (210)、
// 星光/赤星蛋 (204/205)、同人画限定 (218)、通天塔博士限定 (219) 及常用资源
const BOARD_TEMPLATE = [
  { id: 1001, kind: 'gold', itemId: 800, amount: 1000, name: '源码晶石 ×1000', tag: '晶石', rarity: 'common', icon: '💎', desc: '用于加速孵化源码蛋与购买道具' },
  { id: 1002, kind: 'egg', itemId: 201, amount: 1, name: '普通源码蛋', tag: '源码蛋', rarity: 'common', icon: '🥚', desc: '可孵化基础源码精灵' },
  { id: 1003, kind: 'egg', itemId: 211, amount: 1, name: '故宫专属蛋·甪端', tag: '故宫神兽 #039', rarity: 'palace', icon: '🏮', spriteId: 9012, desc: '100% 孵化故宫神兽【甪端】(ID 9012)' },
  { id: 1004, kind: 'gold', itemId: 800, amount: 1500, name: '源码晶石 ×1500', tag: '晶石', rarity: 'common', icon: '💎', desc: '用于加速孵化源码蛋与购买道具' },
  { id: 1005, kind: 'egg', itemId: 202, amount: 1, name: '稀有源码蛋', tag: '源码蛋', rarity: 'rare', icon: '🔮', desc: '高概率孵化稀有源码精灵' },
  { id: 1006, kind: 'egg', itemId: 212, amount: 1, name: '故宫专属蛋·麒麟', tag: '故宫神兽 #040', rarity: 'palace', icon: '🏮', spriteId: 9022, desc: '100% 孵化故宫神兽【麒麟】(ID 9022)' },
  { id: 1007, kind: 'egg', itemId: 204, amount: 1, name: '星光源码蛋', tag: '活动异色', rarity: 'legend', icon: '✨', desc: '孵化星光/炫金/幻青异色精灵' },
  { id: 1008, kind: 'gold', itemId: 800, amount: 2000, name: '源码晶石 ×2000', tag: '晶石', rarity: 'rare', icon: '💎', desc: '大额源码晶石补给' },
  { id: 1009, kind: 'egg', itemId: 213, amount: 1, name: '故宫专属蛋·鹿', tag: '故宫神兽 #041', rarity: 'palace', icon: '🏮', spriteId: 9032, desc: '100% 孵化故宫神兽【鹿】(ID 9032)' },
  { id: 1010, kind: 'egg', itemId: 203, amount: 1, name: '传说源码蛋', tag: '源码蛋', rarity: 'legend', icon: '🌟', desc: '高概率孵化传说源码精灵' },
  { id: 1011, kind: 'egg', itemId: 214, amount: 1, name: '故宫专属蛋·龙', tag: '故宫神兽 #042', rarity: 'palace', icon: '🐉', spriteId: 9042, desc: '100% 孵化故宫神兽【龙】(ID 9042)' },
  { id: 1012, kind: 'dice', itemId: 9901, amount: 2, name: '幸运骰子 ×2', tag: '再投两次', rarity: 'rare', icon: '🎲', desc: '额外获得 2 次投掷机会' },
  { id: 1013, kind: 'egg', itemId: 205, amount: 1, name: '赤星源码蛋', tag: '活动异色', rarity: 'legend', icon: '☄️', desc: '孵化赤星灰灰鼠 / 赤星芽芽牛' },
  { id: 1014, kind: 'egg', itemId: 215, amount: 1, name: '故宫专属蛋·凤', tag: '故宫神兽 #043', rarity: 'palace', icon: '🔥', spriteId: 9052, desc: '100% 孵化故宫神兽【凤】(ID 9052)' },
  { id: 1015, kind: 'gold', itemId: 800, amount: 2500, name: '源码晶石 ×2500', tag: '晶石', rarity: 'rare', icon: '💎', desc: '大额源码晶石补给' },
  { id: 1016, kind: 'egg', itemId: 218, amount: 1, name: '同人画限定蛋·闪耀涂涂狐', tag: '官方绝版', rarity: 'mythic', icon: '🎨', spriteId: 2101, desc: '100% 孵化官方投稿限定【闪耀涂涂狐】(ID 2101)' },
  { id: 1017, kind: 'egg', itemId: 216, amount: 1, name: '故宫专属蛋·仙鹤', tag: '故宫神兽 #044', rarity: 'palace', icon: '🦢', spriteId: 9062, desc: '100% 孵化故宫神兽【仙鹤】(ID 9062)' },
  { id: 1018, kind: 'egg', itemId: 203, amount: 1, name: '传说源码蛋', tag: '源码蛋', rarity: 'legend', icon: '🌟', desc: '高概率孵化传说源码精灵' },
  { id: 1019, kind: 'egg', itemId: 217, amount: 1, name: '故宫专属蛋·象', tag: '故宫神兽 #045', rarity: 'palace', icon: '🐘', spriteId: 9072, desc: '100% 孵化故宫神兽【象】(ID 9072)' },
  { id: 1020, kind: 'gold', itemId: 800, amount: 3000, name: '源码晶石 ×3000', tag: '晶石', rarity: 'rare', icon: '💎', desc: '豪华源码晶石补给' },
  { id: 1021, kind: 'egg', itemId: 210, amount: 1, name: '故宫盲盒蛋（随机7神兽）', tag: '故宫神兽集', rarity: 'palace', icon: '🏯', desc: '随机孵化 7 只故宫神兽之一' },
  { id: 1022, kind: 'egg', itemId: 204, amount: 1, name: '星光源码蛋', tag: '活动异色', rarity: 'legend', icon: '✨', desc: '孵化星光/炫金/幻青异色精灵' },
  { id: 1023, kind: 'egg', itemId: 219, amount: 1, name: '博士段位蛋·卓越派派龟', tag: '通天塔排位限定', rarity: 'mythic', icon: '🏆', spriteId: 2231, desc: '100% 孵化【卓越派派龟→超级派森】(ID 2231)' },
  { id: 1024, kind: 'egg', itemId: 210, amount: 2, name: '终点大奖·故宫盲盒蛋 ×2', tag: '终点宝箱', rarity: 'mythic', icon: '👑', desc: '抵达终点！获赠 2 颗故宫盲盒蛋并开启新一轮' },
];

function currentMonthKey() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function buildInitialState() {
  return {
    round: 1,
    boardHash: crypto.createHash('md5').update('cm-tter-palace-v1-r1').digest('hex').slice(0, 12),
    boardIndex: 0, // 0 = 起点「出发 GO!」，1..24 对应 BOARD_TEMPLATE[0..23]
    gainedIndexes: [],
    freeMode: false,
    records: [], // [{ month, time, gift }]
  };
}

let state = buildInitialState();

function loadSave() {
  try {
    if (!fs.existsSync(SAVE_PATH)) return;
    const raw = JSON.parse(fs.readFileSync(SAVE_PATH, 'utf8'));
    if (raw && typeof raw === 'object') {
      state = Object.assign(buildInitialState(), raw);
    }
  } catch (e) {
    console.log('[monopoly] 存档恢复失败:', e.message);
  }
}

function persistSave() {
  try {
    fs.writeFileSync(SAVE_PATH, JSON.stringify(state, null, 2));
  } catch (e) {
    console.log('[monopoly] 存档写盘失败:', e.message);
  }
}

loadSave();

function getDiceCount() {
  const w = sharedWallet.readWallet();
  return w ? w.dice : sharedWallet.DEFAULT_DICE;
}

function buildBoardPayload() {
  const gainedSet = new Set(state.gainedIndexes || []);
  const board = [
    {
      index: 0,
      isStart: true,
      isGained: true,
      gift: {
        id: 0,
        name: '出发 GO!',
        tag: '起点',
        rarity: 'start',
        icon: '🚀',
        amount: 0,
        desc: '点击掷骰子出发，探索故宫神兽与绝版源码蛋',
      },
    },
    ...BOARD_TEMPLATE.map((g, i) => ({
      index: i + 1,
      isStart: false,
      isGained: gainedSet.has(i + 1),
      gift: Object.assign({}, g),
    })),
  ];
  const w = sharedWallet.readWallet();
  return {
    round: state.round,
    board_hash: state.boardHash,
    boardHash: state.boardHash,
    board_index: state.boardIndex,
    boardIndex: state.boardIndex,
    isEnd: state.boardIndex >= BOARD_TEMPLATE.length,
    freeMode: !!state.freeMode,
    dice: { amount: state.freeMode ? 99 : getDiceCount() },
    wallet: w || { gold: 2000, dice: sharedWallet.DEFAULT_DICE, egg_list: [] },
    board,
  };
}

function rollDice(fixedPoint) {
  if (state.boardIndex >= BOARD_TEMPLATE.length) {
    // 到达终点后自动开启新一轮棋盘
    resetBoard(false);
  }
  if (!state.freeMode) {
    const c = sharedWallet.consumeDice(1);
    if (!c.ok) {
      return [200, { code: 4001, msg: '投掷次数不足！去通天塔过关/排位或开启自由模式即可获得骰子', data: buildBoardPayload() }];
    }
  }
  const point = (Number.isInteger(fixedPoint) && fixedPoint >= 1 && fixedPoint <= 6)
    ? fixedPoint
    : (Math.floor(Math.random() * 6) + 1);
  const prevIndex = state.boardIndex;
  const nextIndex = Math.min(BOARD_TEMPLATE.length, prevIndex + point);
  state.boardIndex = nextIndex;
  if (!state.gainedIndexes.includes(nextIndex)) {
    state.gainedIndexes.push(nextIndex);
  }

  const tile = BOARD_TEMPLATE[nextIndex - 1];
  let walletAfter = null;
  if (tile) {
    if (tile.kind === 'gold') {
      walletAfter = sharedWallet.grantReward({ gold: tile.amount });
    } else if (tile.kind === 'egg') {
      walletAfter = sharedWallet.grantReward({ eggs: [{ egg_id: tile.itemId, count: tile.amount }] });
    } else if (tile.kind === 'dice') {
      walletAfter = sharedWallet.grantReward({ dice: tile.amount });
    }
    state.records.unshift({
      month: currentMonthKey(),
      time: new Date().toISOString(),
      round: state.round,
      point,
      boardIndex: nextIndex,
      gift: Object.assign({}, tile),
    });
    if (state.records.length > 200) state.records.length = 200;
  }
  persistSave();

  const payload = buildBoardPayload();
  return [200, {
    code: 0,
    msg: 'ok',
    data: {
      point,
      dice_point: point,
      prevIndex,
      boardIndex: nextIndex,
      board_index: nextIndex,
      boardHash: state.boardHash,
      board_hash: state.boardHash,
      gift: tile,
      isEnd: nextIndex >= BOARD_TEMPLATE.length,
      dice: payload.dice,
      wallet: walletAfter || payload.wallet,
      board: payload.board,
    },
  }];
}

function resetBoard(resetRecords = false) {
  state.round = (state.round || 1) + 1;
  state.boardHash = crypto.createHash('md5').update(`cm-tter-palace-v1-r${state.round}-${Date.now()}`).digest('hex').slice(0, 12);
  state.boardIndex = 0;
  state.gainedIndexes = [];
  if (resetRecords) state.records = [];
  persistSave();
  return buildBoardPayload();
}

function getMonthlyRecords(page = 1, limit = 5) {
  const byMonth = new Map();
  for (const r of state.records) {
    const m = r.month || currentMonthKey();
    if (!byMonth.has(m)) byMonth.set(m, []);
    byMonth.get(m).push(Object.assign({}, r.gift, { gainedAt: r.time }));
  }
  const all = Array.from(byMonth.entries()).map(([activityMonthTime, gifts]) => ({
    activityMonthTime,
    activity_month_time: activityMonthTime,
    gifts,
  }));
  const p = Math.max(1, Number(page) || 1);
  const l = Math.max(1, Number(limit) || 5);
  const start = (p - 1) * l;
  return {
    total: all.length,
    items: all.slice(start, start + l),
  };
}

function handleApi(method, pathname, body, query) {
  const m = (method || 'GET').toUpperCase();
  const p = (pathname || '').replace(/^\/api\//, '').replace(/^\/+/, '');
  const q = query || {};

  // ---- 官方原生 4 接口兼容 ----
  if (p === 'v2/activity-chess/activities/current' && m === 'GET') {
    const now = Math.floor(Date.now() / 1000);
    const endOfMonth = Math.floor(new Date(new Date().getFullYear(), new Date().getMonth() + 1, 1).getTime() / 1000) - 1;
    return [200, {
      code: 0,
      data: {
        id: 202612,
        name: '源码大富翁 · 故宫神兽典藏版',
        status: 'ACTIVE',
        start_time: now - 86400,
        end_time: Math.max(endOfMonth, now + 86400 * 19),
        current_time: now,
        month: new Date().getMonth() + 1,
      },
    }];
  }
  if (p === 'v2/activity-chess/boards/users' && m === 'GET') {
    return [200, { code: 0, data: buildBoardPayload() }];
  }
  if (p === 'v2/activity-chess/dices/users/roll' && (m === 'PATCH' || m === 'POST')) {
    const fixed = body && body.point ? Number(body.point) : null;
    return rollDice(fixed);
  }
  if (p === 'v2/activity-chess/gift-records/monthly' && m === 'GET') {
    return [200, { code: 0, data: getMonthlyRecords(q.page, q.limit) }];
  }

  // ---- CM-TTer 私有扩展接口 ----
  if (p === 'monopoly/state' && m === 'GET') {
    return [200, {
      code: 0,
      data: Object.assign(buildBoardPayload(), {
        records: getMonthlyRecords(1, 20),
      }),
    }];
  }
  if (p === 'monopoly/roll' && m === 'POST') {
    const fixed = body && body.point ? Number(body.point) : null;
    return rollDice(fixed);
  }
  if (p === 'monopoly/reset_board' && m === 'POST') {
    const full = !!(body && body.resetRecords);
    return [200, { code: 0, data: resetBoard(full) }];
  }
  if (p === 'monopoly/grant_dice' && m === 'POST') {
    const amount = Math.max(1, Math.min(99, Number((body && body.amount) || 5)));
    sharedWallet.grantReward({ dice: amount });
    return [200, { code: 0, data: buildBoardPayload() }];
  }
  if (p === 'monopoly/free_mode' && m === 'POST') {
    state.freeMode = (body && typeof body.enabled === 'boolean') ? body.enabled : !state.freeMode;
    persistSave();
    return [200, { code: 0, data: buildBoardPayload() }];
  }

  return null;
}

module.exports = {
  handleApi,
  BOARD_TEMPLATE,
  buildBoardPayload,
  rollDice,
  resetBoard,
};
