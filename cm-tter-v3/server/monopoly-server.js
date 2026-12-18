/**
 * 源码大富翁（1:1 对齐编程猫定制课官服 51 格真实棋盘与原版原图）
 *
 * 兼容编程猫定制课原版 4 个 REST 接口协议：
 *   - GET   /v2/activity-chess/activities/current
 *   - GET   /v2/activity-chess/boards/users
 *   - PATCH /v2/activity-chess/dices/users/roll
 *   - GET   /v2/activity-chess/gift-records/monthly
 *
 * 棋盘 50 格顺序、奖品 ID、数量、文案与官方原图直链 100% 源自官服实采快照；
 * 踩中的积木/零食/答题券/家具图纸/源码晶石/源码蛋均实时同步入源码精灵背包与培养器！
 * 终点 #50 专属源码蛋第 1 轮为官服当期故宫神兽【鹿 (9032)】，每完成一轮自动轮换下一只故宫神兽。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const sharedWallet = require('./shared-wallet');
const { dataPath } = require('./data-paths');

const SAVE_PATH = dataPath('save-monopoly.json');
const CHESS_CDN = 'https://codemaster-teaching-material.codemao.cn/animation/spine/chess/';

// 官服 23 种真实道具目录（对应 trainer item.json ID）
const OFFICIAL_GIFTS = {
  3:  { id: 3,  kind: 'block',      itemId: 102,  name: '控制积木',   tag: '积木',     rarity: 'common', icon: '🟦', desc: '使用积木，帮助源码精灵进化。', officialUrl: `${CHESS_CDN}1610105326573block_control_img.png` },
  4:  { id: 4,  kind: 'block',      itemId: 103,  name: '动作积木',   tag: '积木',     rarity: 'common', icon: '🟥', desc: '使用积木，帮助源码精灵进化。', officialUrl: `${CHESS_CDN}1610105326573block_motion_img.png` },
  5:  { id: 5,  kind: 'block',      itemId: 104,  name: '外观积木',   tag: '积木',     rarity: 'common', icon: '🟪', desc: '使用积木，帮助源码精灵进化。', officialUrl: `${CHESS_CDN}1610105326573block_looks_img.png` },
  6:  { id: 6,  kind: 'block',      itemId: 105,  name: '声音积木',   tag: '积木',     rarity: 'common', icon: '🟪', desc: '使用积木，帮助源码精灵进化。', officialUrl: `${CHESS_CDN}1610105326573block_sound_img.png` },
  7:  { id: 7,  kind: 'block',      itemId: 106,  name: '画笔积木',   tag: '积木',     rarity: 'common', icon: '🟩', desc: '使用积木，帮助源码精灵进化。', officialUrl: `${CHESS_CDN}1610105326573block_pen_img.png` },
  8:  { id: 8,  kind: 'block',      itemId: 107,  name: '侦测积木',   tag: '积木',     rarity: 'common', icon: '🟩', desc: '使用积木，帮助源码精灵进化。', officialUrl: `${CHESS_CDN}1610105326573block_sensing_img.png` },
  9:  { id: 9,  kind: 'block',      itemId: 108,  name: '运算积木',   tag: '积木',     rarity: 'common', icon: '🟧', desc: '使用积木，帮助源码精灵进化。', officialUrl: `${CHESS_CDN}1610105326573block_operators_img.png` },
  10: { id: 10, kind: 'block',      itemId: 109,  name: '数据积木',   tag: '积木',     rarity: 'common', icon: '🟧', desc: '使用积木，帮助源码精灵进化。', officialUrl: `${CHESS_CDN}1610105326573block_data_img.png` },
  12: { id: 12, kind: 'block',      itemId: 111,  name: '物理积木',   tag: '积木',     rarity: 'common', icon: '🟦', desc: '使用积木，帮助源码精灵进化。', officialUrl: `${CHESS_CDN}1610105326573block_physics_img.png` },
  13: { id: 13, kind: 'egg',        itemId: 201,  name: '普通源码蛋', tag: '源码蛋',   rarity: 'common', icon: '🥚', desc: '可孵化出普通源码精灵。', officialUrl: `${CHESS_CDN}1610105326573egg_n_img.png` },
  14: { id: 14, kind: 'egg',        itemId: 202,  name: '稀有源码蛋', tag: '源码蛋',   rarity: 'rare',   icon: '🔮', desc: '可孵化出源码精灵，有较高概率孵出稀有精灵', officialUrl: `${CHESS_CDN}1610105326573egg_r_img.png` },
  15: { id: 15, kind: 'egg',        itemId: 203,  name: '传说源码蛋', tag: '源码蛋',   rarity: 'legend', icon: '🌟', desc: '可孵化出源码精灵，有较高概率孵出传说精灵。', officialUrl: `${CHESS_CDN}1610105326573egg_sr_img.png` },
  16: { id: 16, kind: 'egg',        itemId: 204,  name: '星光源码蛋', tag: '异色蛋',   rarity: 'legend', icon: '✨', desc: '可以孵出异色源码精灵。', officialUrl: `${CHESS_CDN}1610105326573egg_xg_img.png` },
  17: { id: 17, kind: 'egg',        itemId: 205,  name: '赤星源码蛋', tag: '异色蛋',   rarity: 'legend', icon: '☄️', desc: '可以孵出赤星源码精灵。', officialUrl: `${CHESS_CDN}1614578689416img_egg_6.png` },
  21: { id: 21, kind: 'palace_egg', itemId: 213,  name: '专属源码蛋', tag: '故宫终点', rarity: 'palace', icon: '🏯', desc: '获得后，可以通过孵化专属源码蛋获得。', officialUrl: 'https://codemaster-teaching-material.codemao.cn/16261448271959032.png' },
  26: { id: 26, kind: 'gold',       itemId: 800,  name: '源码晶石',   tag: '晶石',     rarity: 'common', icon: '💎', desc: '源码世界的能量载体，可以加速源码蛋孵化，也可当做货币使用，在商店购买物资。', officialUrl: `${CHESS_CDN}1610105326573code_coins_img.png` },
  32: { id: 32, kind: 'block',      itemId: 5201, name: '纸杯蛋糕',   tag: '零食',     rarity: 'common', icon: '🧁', desc: '小而精致，下午茶必备，源码精灵食用后可以获得经验。', officialUrl: `${CHESS_CDN}1610105326573food_cake_img.png` },
  33: { id: 33, kind: 'block',      itemId: 5202, name: '甜甜圈',     tag: '零食',     rarity: 'common', icon: '🍩', desc: '三种口味，超人气点心，源码精灵食用后可以获得经验。', officialUrl: `${CHESS_CDN}1610105326573food_donut_img.png` },
  34: { id: 34, kind: 'block',      itemId: 5203, name: '红棒棒糖',   tag: '零食',     rarity: 'common', icon: '🍭', desc: '会让舌头一整天都甜腻腻，源码精灵食用后可以获得经验。', officialUrl: `${CHESS_CDN}1610105326573food_lollipop_pink_img.png` },
  35: { id: 35, kind: 'block',      itemId: 5204, name: '蓝棒棒糖',   tag: '零食',     rarity: 'common', icon: '🍭', desc: '会让舌头变蓝，源码精灵食用后可以获得经验。', officialUrl: `${CHESS_CDN}1610105326573food_lollipop_purple_img.png` },
  36: { id: 36, kind: 'block',      itemId: 5301, name: '汉堡',       tag: '零食',     rarity: 'common', icon: '🍔', desc: '面包和肉饼的完美结合，源码精灵食用后可以获得经验。', officialUrl: `${CHESS_CDN}1610105326573food_hamburger_img.png` },
  38: { id: 38, kind: 'ticket',     itemId: 301,  name: '答题券',     tag: '答题券',   rarity: 'common', icon: '🎫', desc: '消耗1张答题券，可参与1次答题。', officialUrl: `${CHESS_CDN}1610105326573test_ticket_img.png` },
  70: { id: 70, kind: 'drawing',    itemId: 7045, name: '星期五',     tag: '家具图纸', rarity: 'rare',   icon: '🦜', desc: '源码之家的家具图纸，可以用来制作星期五哦。', officialUrl: 'https://codemaster-teaching-material.codemao.cn/16261456976897045.png' },
};

// 终点 #50 专属源码蛋：每完成 1 轮 50 格官服棋盘轮换 1 只故宫神兽（第 1 轮即官服当期 9032 鹿）
const PALACE_ROTATION = [
  { eggId: 213, spriteId: 9032, beast: '鹿',   officialUrl: 'https://codemaster-teaching-material.codemao.cn/16261448271959032.png' },
  { eggId: 211, spriteId: 9012, beast: '甪端', localIcon: '/__monopoly_icon/211.png' },
  { eggId: 212, spriteId: 9022, beast: '麒麟', localIcon: '/__monopoly_icon/212.png' },
  { eggId: 214, spriteId: 9042, beast: '龙',   localIcon: '/__monopoly_icon/214.png' },
  { eggId: 215, spriteId: 9052, beast: '凤',   localIcon: '/__monopoly_icon/215.png' },
  { eggId: 216, spriteId: 9062, beast: '仙鹤', localIcon: '/__monopoly_icon/216.png' },
  { eggId: 217, spriteId: 9072, beast: '象',   localIcon: '/__monopoly_icon/217.png' },
];

// 官服 50 格原版棋盘精确序列：[giftId, amount]（完全 1:1 复刻官服 boards/users）
const OFFICIAL_BOARD_SEQ = [
  [3, 10], [38, 3], [4, 10], [13, 1], [26, 1000], [15, 1], [13, 1], [70, 1], [26, 1000], [8, 15],
  [5, 10], [38, 3], [14, 1], [9, 15], [4, 10], [26, 1500], [7, 10], [15, 1], [6, 10], [26, 1500],
  [12, 20], [38, 4], [16, 1], [26, 2000], [26, 2000], [10, 20], [26, 2000], [33, 10], [14, 1], [32, 10],
  [14, 1], [38, 4], [16, 1], [26, 3000], [35, 10], [38, 4], [33, 10], [34, 10], [38, 5], [15, 1],
  [36, 10], [38, 5], [15, 1], [26, 3000], [16, 1], [38, 5], [14, 1], [26, 3000], [17, 1], [21, 1],
];

function getPalaceForRound(roundNum) {
  const idx = Math.max(0, (Number(roundNum) || 1) - 1) % PALACE_ROTATION.length;
  return PALACE_ROTATION[idx];
}

function buildBoardTilesForRound(roundNum) {
  const palace = getPalaceForRound(roundNum);
  return OFFICIAL_BOARD_SEQ.map(([gid, amount]) => {
    const base = OFFICIAL_GIFTS[gid];
    const tile = Object.assign({}, base, { amount });
    if (gid === 21) {
      tile.itemId = palace.eggId;
      tile.spriteId = palace.spriteId;
      tile.name = `专属源码蛋`;
      tile.desc = `获得后，可以通过孵化专属源码蛋获得故宫神兽【${palace.beast}】(ID ${palace.spriteId})。`;
      tile.officialUrl = palace.officialUrl || '';
      tile.localIcon = palace.localIcon || '';
    }
    return tile;
  });
}

// 默认第 1 轮 50 格棋盘模板（导出供外部引用）
const BOARD_TEMPLATE = buildBoardTilesForRound(1);

function currentMonthKey() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function buildInitialState() {
  return {
    round: 1,
    boardHash: crypto.createHash('md5').update('cm-tter-official-50-r1').digest('hex').slice(0, 12),
    boardIndex: 0, // 0 = 起点「出发 GO!」，1..50 对应官服 50 格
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
      if (state.boardIndex > OFFICIAL_BOARD_SEQ.length) {
        state.boardIndex = 0;
        state.gainedIndexes = [];
      }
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
  if (!g) return '';
  if (g.officialUrl) return `/p/${encodeURIComponent(g.officialUrl)}`;
  if (g.localIcon) return g.localIcon;
  if (g.itemId) return `/__monopoly_icon/${g.itemId}.png`;
  return '';
}

// 断网/未知 ID 降级兜底矢量图
function renderGiftIconSvg(itemId) {
  const id = Number(itemId) || 0;
  let bg1 = '#1f6f5b', bg2 = '#0f3d33', border = '#4fd1c5', accent = '#fef08a', label = '道具', shape = '';
  if (id === 800) {
    bg1 = '#16a34a'; bg2 = '#064e3b'; border = '#86efac'; label = '晶石';
    shape = '<polygon points="64,18 98,52 64,104 30,52" fill="#4ade80" stroke="#dcfce7" stroke-width="4"/>';
  } else if (id === 301) {
    bg1 = '#f59e0b'; bg2 = '#b45309'; border = '#fde68a'; label = '答题券';
    shape = '<rect x="26" y="38" width="76" height="50" rx="8" fill="#fef3c7" stroke="#f59e0b" stroke-width="4"/>';
  } else if (id >= 210 && id <= 217) {
    bg1 = '#b91c1c'; bg2 = '#450a0a'; border = '#fbbf24'; label = '故宫蛋';
    shape = '<ellipse cx="64" cy="64" rx="34" ry="42" fill="#dc2626" stroke="#fde047" stroke-width="5"/>';
  } else {
    const eggCol = id === 203 ? '#eab308' : (id === 202 ? '#a855f7' : '#22c55e');
    bg1 = id === 203 ? '#854d0e' : (id === 202 ? '#581c87' : '#166534');
    bg2 = '#0f172a';
    border = eggCol;
    label = id === 203 ? '传说蛋' : (id === 202 ? '稀有蛋' : '道具');
    shape = `<ellipse cx="64" cy="64" rx="34" ry="42" fill="${eggCol}" stroke="#f8fafc" stroke-width="4"/>`;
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
  const tiles = buildBoardTilesForRound(state.round);
  const gainedSet = new Set(state.gainedIndexes || []);
  const curIdx = Math.max(0, Math.min(tiles.length, Number(state.boardIndex) || 0));
  const passStateOf = (idx) => (idx < curIdx ? 'PASS' : (idx === curIdx ? 'CURRENT' : 'NOT_PASS'));

  const board = [
    {
      index: 0,
      square_type: 'START',
      pass_state: passStateOf(0),
      isStart: true,
      is_gained: false,
      isGained: false,
      gift: {
        id: 0,
        name: '出发 GO!',
        tag: '起点',
        rarity: 'start',
        icon: '🚀',
        amount: 0,
        desc: '点击前进投掷骰子，完整走完 50 格可获终点专属故宫源码蛋',
        description: '点击前进投掷骰子，完整走完 50 格可获终点专属故宫源码蛋',
        preview_url: '',
        previewUrl: '',
        is_virtual: true,
        isVirtual: true,
      },
    },
    ...tiles.map((g, i) => {
      const idx = i + 1;
      return {
        index: idx,
        square_type: 'GIFT',
        pass_state: passStateOf(idx),
        isStart: false,
        is_gained: gainedSet.has(idx),
        isGained: gainedSet.has(idx),
        gift: enrichGift(g),
      };
    }),
  ];

  const w = sharedWallet.readWallet();
  const palace = getPalaceForRound(state.round);
  return {
    round: state.round,
    roundPalaceBeast: palace.beast,
    board_hash: state.boardHash,
    boardHash: state.boardHash,
    board_index: curIdx,
    boardIndex: curIdx,
    isEnd: curIdx >= tiles.length,
    freeMode: !!state.freeMode,
    dice: { amount: state.freeMode ? 99 : getDiceCount() },
    wallet: w || { gold: 2000, dice: sharedWallet.DEFAULT_DICE, egg_list: [] },
    board,
  };
}

function rollDice(fixedPoint) {
  const tiles = buildBoardTilesForRound(state.round);
  if (state.boardIndex >= tiles.length) {
    resetBoard(false);
  }
  if (!state.freeMode) {
    const c = sharedWallet.consumeDice(1);
    if (!c.ok) {
      return [200, { code: 4001, msg: '投掷次数不足！去通天塔里程碑过关/排位胜利或开启自由模式即可获得骰子', data: buildBoardPayload() }];
    }
  }
  const activeTiles = buildBoardTilesForRound(state.round);
  const point = (Number.isInteger(fixedPoint) && fixedPoint >= 1 && fixedPoint <= 6)
    ? fixedPoint
    : (Math.floor(Math.random() * 6) + 1);
  const prevIndex = state.boardIndex;
  const nextIndex = Math.min(activeTiles.length, prevIndex + point);
  state.boardIndex = nextIndex;
  if (!state.gainedIndexes.includes(nextIndex)) {
    state.gainedIndexes.push(nextIndex);
  }

  const tile = activeTiles[nextIndex - 1];
  let walletAfter = null;
  if (tile) {
    if (tile.kind === 'dice') {
      walletAfter = sharedWallet.grantReward({ dice: tile.amount });
    } else {
      // 1:1 对齐编程猫官服：大富翁奖品统一投递 mail_type=1（定制课活动中心奖励）跨端邮件，
      // 玩家切回源码精灵大厅时由 redpoint.class_mail 自动调 /mail/active_all 弹出 ShowAwardLayer 领奖大框并入包留档
      let propId = 0;
      if (tile.kind === 'gold') propId = 800;
      else if (tile.kind === 'egg' || tile.kind === 'palace_egg') propId = Number(tile.itemId) || 0;
      else if (tile.kind === 'block') propId = Number(tile.itemId) || 0;
      else if (tile.kind === 'ticket') propId = 301;
      else if (tile.kind === 'drawing') {
        const rawId = Number(tile.itemId) || 0;
        // 原版 AwardItem.setUi 仅对 6xxx 显示蓝色「图纸」角标与蓝图封面，addRewardItem 自动映射 6xxx → 7xxx
        propId = rawId >= 7000 && rawId < 8000 ? (rawId - 1000) : rawId;
      }
      if (propId > 0) {
        walletAfter = sharedWallet.enqueueMail({
          mail_type: 1,
          title: '定制课活动中心奖励',
          content: '恭喜你通过定制课客户端获得以下奖励，请查收~',
          expiretime: 10000,
          reward_items: [{ prop_id: propId, num: Math.max(1, Number(tile.amount) || 1) }],
        });
      }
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
    success: true,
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
      isEnd: nextIndex >= activeTiles.length,
      dice: payload.dice,
      wallet: walletAfter || payload.wallet,
      board: payload.board,
    },
  }];
}

function resetBoard(resetRecords = false) {
  state.round = (state.round || 1) + 1;
  state.boardHash = crypto.createHash('md5').update(`cm-tter-official-50-r${state.round}-${Date.now()}`).digest('hex').slice(0, 12);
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
    const startOfMonth = Math.floor(new Date(new Date().getFullYear(), new Date().getMonth(), 1).getTime() / 1000);
    const endOfMonth = Math.floor(new Date(new Date().getFullYear(), new Date().getMonth() + 1, 1).getTime() / 1000) - 1;
    return [200, {
      code: 0,
      success: true,
      error_code: '',
      domain: [],
      data: {
        id: 72,
        name: '源码大富翁',
        status: 'ACTIVE',
        start_time: startOfMonth,
        end_time: Math.max(endOfMonth, now + 86400 * 19),
        now,
        current_time: now,
        month: new Date().getMonth() + 1,
      },
    }];
  }
  if (p === 'v2/activity-chess/boards/users' && m === 'GET') {
    return [200, { code: 0, success: true, error_code: '', domain: [], data: buildBoardPayload() }];
  }
  if (p === 'v2/activity-chess/dices/users/roll' && (m === 'PATCH' || m === 'POST')) {
    const fixed = body && body.point ? Number(body.point) : null;
    return rollDice(fixed);
  }
  if (p === 'v2/activity-chess/gift-records/monthly' && m === 'GET') {
    return [200, { code: 0, success: true, error_code: '', domain: [], data: getMonthlyRecords(q.page, q.limit) }];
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
  OFFICIAL_GIFTS,
  PALACE_ROTATION,
  buildBoardPayload,
  rollDice,
  resetBoard,
};
