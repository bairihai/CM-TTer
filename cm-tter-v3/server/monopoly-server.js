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

function buildGiftPreviewUrl(g) {
  if (!g || !g.itemId) return '';
  return `http://127.0.0.1:28553/__monopoly_icon/${g.itemId}.svg`;
}

// 为官方大富翁棋盘格生成高清矢量道具图（零外链依赖、离线 100% 显示）
function renderGiftIconSvg(itemId) {
  const id = Number(itemId) || 0;
  let bg1 = '#1f6f5b', bg2 = '#0f3d33', border = '#4fd1c5', accent = '#fef08a', label = '道具', shape = '';
  if (id === 800) {
    bg1 = '#16a34a'; bg2 = '#064e3b'; border = '#86efac'; label = '晶石';
    shape = '<polygon points="64,18 98,52 64,104 30,52" fill="#4ade80" stroke="#dcfce7" stroke-width="4"/><polygon points="64,18 82,52 64,104 46,52" fill="#86efac" opacity="0.65"/>';
  } else if (id === 9901) {
    bg1 = '#2563eb'; bg2 = '#1e3a8a'; border = '#93c5fd'; label = '骰子';
    shape = '<rect x="30" y="28" width="68" height="68" rx="14" fill="#f8fafc" stroke="#93c5fd" stroke-width="4"/><circle cx="48" cy="46" r="6" fill="#1d4ed8"/><circle cx="80" cy="46" r="6" fill="#1d4ed8"/><circle cx="64" cy="62" r="6" fill="#ef4444"/><circle cx="48" cy="78" r="6" fill="#1d4ed8"/><circle cx="80" cy="78" r="6" fill="#1d4ed8"/>';
  } else if (id >= 210 && id <= 217) {
    bg1 = '#b91c1c'; bg2 = '#450a0a'; border = '#fbbf24'; label = '故宫蛋';
    shape = '<ellipse cx="64" cy="64" rx="34" ry="42" fill="#dc2626" stroke="#fde047" stroke-width="5"/><path d="M36 66 Q64 48 92 66" fill="none" stroke="#fde047" stroke-width="5"/><circle cx="64" cy="54" r="10" fill="#fef08a"/><text x="64" y="88" text-anchor="middle" font-size="16" font-weight="bold" fill="#fef08a">故宫</text>';
  } else if (id === 218 || id === 219) {
    bg1 = '#7c3aed'; bg2 = '#2e1065'; border = '#f472b6'; label = id === 218 ? '涂涂狐' : '派派龟';
    shape = '<ellipse cx="64" cy="64" rx="34" ry="42" fill="#9333ea" stroke="#f9a8d4" stroke-width="5"/><polygon points="64,34 71,52 90,52 75,63 80,82 64,71 48,82 53,63 38,52 57,52" fill="#fde047"/>';
  } else if (id === 204 || id === 205) {
    bg1 = id === 205 ? '#c2410c' : '#0284c7';
    bg2 = id === 205 ? '#431407' : '#082f49';
    border = id === 205 ? '#fdba74' : '#7dd3fc';
    label = id === 205 ? '赤星蛋' : '星光蛋';
    shape = `<ellipse cx="64" cy="64" rx="34" ry="42" fill="${id === 205 ? '#f97316' : '#38bdf8'}" stroke="#fef08a" stroke-width="5"/><polygon points="64,36 70,54 88,54 73,64 79,82 64,71 49,82 55,64 40,54 58,54" fill="#fffbeb"/>`;
  } else {
    const eggCol = id === 203 ? '#eab308' : (id === 202 ? '#a855f7' : '#22c55e');
    bg1 = id === 203 ? '#854d0e' : (id === 202 ? '#581c87' : '#166534');
    bg2 = '#0f172a';
    border = eggCol;
    label = id === 203 ? '传说蛋' : (id === 202 ? '稀有蛋' : '源码蛋');
    shape = `<ellipse cx="64" cy="64" rx="34" ry="42" fill="${eggCol}" stroke="#f8fafc" stroke-width="4"/><ellipse cx="52" cy="48" rx="8" ry="12" fill="#ffffff" opacity="0.35"/>`;
  }
  return `<?xml version="1.0" encoding="UTF-8"?><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="${bg1}"/><stop offset="100%" stop-color="${bg2}"/></linearGradient></defs><rect x="4" y="4" width="120" height="120" rx="18" fill="url(#g)" stroke="${border}" stroke-width="6"/>${shape}<text x="64" y="116" text-anchor="middle" font-family="Microsoft YaHei,sans-serif" font-size="14" font-weight="bold" fill="${accent}">${label}</text></svg>`;
}

function enrichGift(g) {
  if (!g) return null;
  const previewUrl = buildGiftPreviewUrl(g);
  return Object.assign({}, g, {
    description: g.desc || g.description || '',
    preview_url: previewUrl,
    previewUrl,
    is_virtual: true,
    isVirtual: true,
  });
}

function buildBoardPayload() {
  const gainedSet = new Set(state.gainedIndexes || []);
  const board = [
    {
      index: 0,
      isStart: true,
      is_gained: true,
      isGained: true,
      gift: {
        id: 0,
        name: '出发 GO!',
        tag: '起点',
        rarity: 'start',
        icon: '🚀',
        amount: 0,
        desc: '点击掷骰子出发，探索故宫神兽与绝版源码蛋',
        description: '点击掷骰子出发，探索故宫神兽与绝版源码蛋',
        preview_url: '',
        previewUrl: '',
        is_virtual: true,
        isVirtual: true,
      },
    },
    ...BOARD_TEMPLATE.map((g, i) => ({
      index: i + 1,
      isStart: false,
      is_gained: gainedSet.has(i + 1),
      isGained: gainedSet.has(i + 1),
      gift: enrichGift(g),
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
      num: point,
      amount: payload.dice.amount,
      point,
      dice_point: point,
      prevIndex,
      boardIndex: nextIndex,
      board_index: nextIndex,
      boardHash: state.boardHash,
      board_hash: state.boardHash,
      gift: enrichGift(tile),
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
    byMonth.get(m).push(Object.assign(enrichGift(r.gift), { gainedAt: r.time }));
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
        now,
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
  renderGiftIconSvg,
  BOARD_TEMPLATE,
  buildBoardPayload,
  rollDice,
  resetBoard,
};
