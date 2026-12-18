/**
 * 源码精灵 v3 私服游戏服务端（完整玩法闭环版）
 *
 * 完全本地运行，零外部依赖，所有状态变更实时持久化到 server/save.json。
 * 数值与协议基于官方客户端配置表（rules/game-data.json）及接口逆向对齐：
 *   - 精灵养成：互动喂食/摸头、官方 1-40 级经验升级、积木进化进阶、首页展示、皮肤/陪答切换
 *   - 探险系统：全 80 关卡、派发/倒计时/领取结算（经验+奖励+推进关卡）/取消/重置疲劳
 *   - 培养器：放蛋孵化、金币加速、真实时间倒计时、官方概率池开蛋入图鉴与拥有库
 *   - 图鉴与情报：全量精灵图鉴、7 类情报解锁与已读、头像库切换
 *   - 家具系统：40 件家具图纸解锁、材料合成、房间摆放持久化
 *   - 商店系统：普通/限定货架浏览、铃铛解锁货架、金币购买（自动分流进背包/蛋库/家具库）
 *   - 每日答题：20 题离线题库、陪答精灵真加经验升级、通关奖励真实入背包
 *   - 日常与社交：7 日签到、邮件单领/一键领取/删除、公告、新手引导、家长成语锁、
 *                 彩蛋兑换码（CMTTER / WELCOME / EGG202 / GOLD99999）、内置 NPC 好友家园串门
 *
 * 重要约定：所有 API 返回值与真实服务器格式一致——裸对象/裸数组/裸数字，
 * 不使用 { code, msg, data } 包裹。
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const sharedWallet = require('./shared-wallet');
const { bundlePath, dataPath, resolveLocalBankPath } = require('./data-paths');

// ==================== 加载静态游戏数据 ====================

const RULES_DIR = bundlePath('rules');
const GAME_DATA_PATH = path.join(RULES_DIR, 'game-data.json');
const ROSTER_PATH = path.join(RULES_DIR, 'elf-roster.json');
const QUESTION_BANK_PATH = path.join(RULES_DIR, 'question-bank.json');
const LOCAL_BANK_PATH = resolveLocalBankPath('rules');
const SAVE_PATH = dataPath('save.json');

let gameData = {
  expTable: [],
  config: {},
  sprites: {},
  eggPools: {},
  mapLevels: {},
  furniture: [],
  items: {},
};
try {
  gameData = JSON.parse(fs.readFileSync(GAME_DATA_PATH, 'utf8'));
  console.log(
    `[game-server] 数值表加载: exp=${gameData.expTable.length}, sprites=${Object.keys(gameData.sprites).length}, ` +
    `eggs=${Object.keys(gameData.eggPools).length}, levels=${Object.keys(gameData.mapLevels).length}, furniture=${gameData.furniture.length}`
  );
} catch (e) {
  console.log('[game-server] game-data.json 未加载（使用内置兜底）:', e.message);
}

let elfRoster = [];
try {
  const roster = JSON.parse(fs.readFileSync(ROSTER_PATH, 'utf8'));
  elfRoster = Array.isArray(roster.elves) ? roster.elves.filter(e => e && e.id && e.atlasId) : [];
  console.log(`[game-server] 精灵 roster 加载: ${elfRoster.length} 只 / ${new Set(elfRoster.map(e => e.atlasId)).size} 组`);
} catch (e) {
  console.log('[game-server] 精灵 roster 未加载:', e.message);
}

const ATLAS_BY_ELF = new Map();
for (const e of elfRoster) ATLAS_BY_ELF.set(e.id, e.atlasId);
for (const k in gameData.sprites) {
  const s = gameData.sprites[k];
  if (s && s.id && s.atlasId && !ATLAS_BY_ELF.has(s.id)) {
    ATLAS_BY_ELF.set(s.id, s.atlasId);
  }
}

// 默认经验表兜底（若 game-data.json 缺失）
const FALLBACK_EXP_TABLE = Array.from({ length: 40 }, (_, i) => ({
  level: i + 1,
  exp: i === 0 ? 0 : Math.floor(20 * Math.pow(i, 1.85)),
}));
function getExpTable() {
  return (Array.isArray(gameData.expTable) && gameData.expTable.length > 0)
    ? gameData.expTable
    : FALLBACK_EXP_TABLE;
}

// 根据累计经验计算对应等级（1..maxLevel）
function calcLevelFromExp(exp) {
  const tbl = getExpTable();
  let lv = tbl[0].level;
  for (const row of tbl) {
    if (exp >= row.exp) lv = row.level;
    else break;
  }
  return lv;
}

// ==================== 常量与内置数据 ====================

const ADVENTURE_CANCEL_FATIGUE_SECS = 7200;
const ADVENTURE_RESET_FATIGUE_COST = 500;
const ADVENTURE_DEFAULT_REWARD = {
  duration: 14400,
  award_exp: 30,
  awards: [{ id: 800, num: 120 }, { id: 105, num: 8 }],
};

// 蛋孵化基础时长（秒）与加速基准费（金币，严格对齐官方 config.json 与客户端 _initDoEggEffect）
function getEggHatchDuration(eggId) {
  const c = gameData.config || {};
  const h = eggId === 201 ? (c['1'] || 6)
    : eggId === 202 ? (c['2'] || 8)
    : (eggId === 203 || eggId === 204 || eggId === 205) ? (c['3'] || 10)
    : (c['4'] || 2);
  return Math.max(60, Math.round(Number(h) * 3600));
}

function getEggBaseAccelCost(eggId) {
  const c = gameData.config || {};
  if (eggId === 201) return Number(c['5'] || 300);
  if (eggId === 202) return Number(c['6'] || 500);
  if (eggId === 203) return Number(c['7'] || 700);
  if (eggId === 204) return Number(c['39'] || 700);
  if (eggId === 205) return Number(c['65'] || 700);
  return Number(c['8'] || 1000);
}

// 精灵稀有度（grade 1/2/3，故宫神兽 9012-9072 与限定精灵默认 grade=3）
function getElfGrade(elfId) {
  const id = Number(elfId);
  const sp = gameData.sprites && gameData.sprites[String(id)];
  if (sp && sp.grade) return Number(sp.grade);
  if (id >= 9000 || (id >= 2000 && id < 4000)) return 3;
  return 1;
}

// 探险归来/取消疲劳时长（对齐官方 config[14/15/16] = 2h / 4h / 6h）
function getAdventureFatigueSecs(elfId) {
  const c = gameData.config || {};
  const g = getElfGrade(elfId);
  const hours = g >= 3 ? Number(c['16'] || 6) : (g === 2 ? Number(c['15'] || 4) : Number(c['14'] || 2));
  return Math.max(60, Math.round(hours * 3600));
}

// 解除疲劳费用（严格对齐官方前端 loadMapConfig() config[17/18/19] = 100 / 200 / 500）
function getResetFatigueCost(elfId) {
  const c = gameData.config || {};
  const g = getElfGrade(elfId);
  if (g >= 3) return Number(c['19'] || 500);
  if (g === 2) return Number(c['18'] || 200);
  return Number(c['17'] || 100);
}

// 互动冷却（对齐官方 config[31] = 3600s = 1 小时）与食物经验（config[49/50/51] = 20 / 40 / 60）
function getInteractCooldownSecs() {
  const c = gameData.config || {};
  return Number(c['31'] || 3600);
}
function getInteractExp(foodId) {
  const c = gameData.config || {};
  const fid = Number(foodId) || 0;
  if (fid <= 0) return Number(c['49'] || 20);
  if (fid >= 5200) return Number(c['51'] || 60);
  return Number(c['50'] || 40);
}
const INTERACT_FOOD_POOL = [0, 0, 5102, 5105, 5106, 5201, 5203, 5301];

// 默认商店货架
function buildDefaultStore() {
  return {
    item_store: {
      shelves: [
        { shelf_id: 1001, prop_id: 5102, num: 5, price: 100, has_bought: false, has_unlocked: true, enable_unlock: false, unlock_bell_num: 0 },
        { shelf_id: 1002, prop_id: 5201, num: 5, price: 150, has_bought: false, has_unlocked: true, enable_unlock: false, unlock_bell_num: 0 },
        { shelf_id: 1003, prop_id: 5105, num: 5, price: 150, has_bought: false, has_unlocked: true, enable_unlock: false, unlock_bell_num: 0 },
        { shelf_id: 1004, prop_id: 5302, num: 5, price: 200, has_bought: false, has_unlocked: true, enable_unlock: false, unlock_bell_num: 0 },
        { shelf_id: 1005, prop_id: 100,  num: 3, price: 800, has_bought: false, has_unlocked: true, enable_unlock: false, unlock_bell_num: 100 },
        { shelf_id: 1006, prop_id: 201,  num: 1, price: 1500, has_bought: false, has_unlocked: true, enable_unlock: false, unlock_bell_num: 150 },
        { shelf_id: 1007, prop_id: 202,  num: 1, price: 3000, has_bought: false, has_unlocked: false, enable_unlock: true, unlock_bell_num: 200 },
        { shelf_id: 1008, prop_id: 203,  num: 1, price: 5000, has_bought: false, has_unlocked: false, enable_unlock: true, unlock_bell_num: 300 },
      ],
    },
    limit_store: {
      remaining_date: 86400 * 30,
      shelves: [
        { shelf_id: 2001, prop_id: 205, num: 1, price: 4000, has_bought: false, has_unlocked: true, enable_unlock: false, unlock_bell_num: 0 },
        { shelf_id: 2002, prop_id: 100, num: 5, price: 1200, has_bought: false, has_unlocked: true, enable_unlock: false, unlock_bell_num: 0 },
        { shelf_id: 2003, prop_id: 5204, num: 10, price: 300, has_bought: false, has_unlocked: true, enable_unlock: false, unlock_bell_num: 0 },
      ],
    },
  };
}

// 默认 7 日签到表（字段严格对齐官服 SignItem.setUi：sign_id / sign_status / sign_rewards）
function buildDefaultSignRecords() {
  const rewards = [
    [{ id: 800, num: 200 }],
    [{ id: 5102, num: 5 }],
    [{ id: 100, num: 2 }],
    [{ id: 800, num: 500 }],
    [{ id: 201, num: 1 }],
    [{ id: 5201, num: 10 }],
    [{ id: 202, num: 1 }, { id: 800, num: 800 }],
  ];
  return rewards.map((r, i) => ({
    sign_id: i + 1,
    day: i + 1,
    sign_status: i === 0 ? 'NO_SIGN' : 'UN_SIGN',
    sign_rewards: r,
    rewards: r,
  }));
}

function normalizeSignRecords(records) {
  if (!Array.isArray(records) || records.length !== 7) return buildDefaultSignRecords();
  const defaults = buildDefaultSignRecords();
  return records.map((rec, i) => {
    const r = rec || {};
    const list = Array.isArray(r.sign_rewards) ? r.sign_rewards
      : (Array.isArray(r.rewards) ? r.rewards : defaults[i].sign_rewards);
    const sid = Number(r.sign_id || r.day) || (i + 1);
    return {
      sign_id: sid,
      day: sid,
      sign_status: r.sign_status || defaults[i].sign_status,
      sign_rewards: list,
      rewards: list,
    };
  });
}

// 内置虚拟 NPC 好友（离线单机也能串门、摸精灵、戳彩蛋、帮加速）
const DEFAULT_NPC_FRIENDS = [
  {
    user_id: 2000001,
    nick_name: '编程猫研究员',
    avatar_url: '111012',
    bell_num: 320,
    gold: 52000,
    fans_num: 128,
    idols_num: 16,
    follow_flag: true,
    be_followed_flag: true,
    game_user_flag: true,
    recently_accelerate_flag: false,
    incubated_egg: 202,
    incubated_schedule: 65,
    remain_seconds: 10800,
    has_easter_egg: true,
    all_elf_ids: [1011, 1012, 1021, 1031, 1032, 1033, 1152, 1162, 1173],
    show_elfs: [
      { elf_id: 1012, show_id: 1012, enable_stroke: true },
      { elf_id: 1152, show_id: 1152, enable_stroke: true },
      { elf_id: 1173, show_id: 1173, enable_stroke: true },
    ],
    shows_furniture: [7011, 7012, 7013, 7014, 7015, 7016, 7017, 7018],
  },
  {
    user_id: 2000002,
    nick_name: '阿短训练师',
    avatar_url: '111033',
    bell_num: 188,
    gold: 26800,
    fans_num: 64,
    idols_num: 22,
    follow_flag: true,
    be_followed_flag: true,
    game_user_flag: true,
    recently_accelerate_flag: false,
    incubated_egg: 203,
    incubated_schedule: 40,
    remain_seconds: 21600,
    has_easter_egg: true,
    all_elf_ids: [1041, 1042, 1051, 1052, 1061, 1062, 1063, 1212, 3252],
    show_elfs: [
      { elf_id: 1063, show_id: 1063, enable_stroke: true },
      { elf_id: 1212, show_id: 1212, enable_stroke: true },
      { elf_id: 3252, show_id: 3252, enable_stroke: true },
    ],
    shows_furniture: [7011, 7012, 7013, 7014, 7015, 7016, 7017, 7018],
  },
  {
    user_id: 2000003,
    nick_name: '源码博士',
    avatar_url: '111112',
    bell_num: 512,
    gold: 88888,
    fans_num: 256,
    idols_num: 8,
    follow_flag: false,
    be_followed_flag: true,
    game_user_flag: true,
    recently_accelerate_flag: false,
    incubated_egg: 205,
    incubated_schedule: 80,
    remain_seconds: 1440,
    has_easter_egg: true,
    all_elf_ids: [1071, 1072, 1073, 1111, 1112, 1113, 1182, 1252],
    show_elfs: [
      { elf_id: 1113, show_id: 1113, enable_stroke: true },
      { elf_id: 1182, show_id: 1182, enable_stroke: true },
      { elf_id: 1252, show_id: 1252, enable_stroke: true },
    ],
    shows_furniture: [7011, 7012, 7013, 7014, 7015, 7016, 7017, 7018],
  },
];

// 内置家长模式成语库
const IDIOMS = [
  { id: 1, answer: ['一', '心', '一', '意'], words: ['意', '心', '一', '一', '天', '地'] },
  { id: 2, answer: ['画', '龙', '点', '睛'], words: ['睛', '龙', '点', '画', '风', '雨'] },
  { id: 3, answer: ['实', '事', '求', '是'], words: ['是', '求', '实', '事', '真', '假'] },
  { id: 4, answer: ['精', '益', '求', '精'], words: ['精', '求', '益', '精', '美', '善'] },
];

// 内置彩蛋兑换码
const REDEEM_CODES = {
  CMTTER:    { rewards: [{ id: 800, num: 5000 }, { id: 202, num: 2 }, { id: 100, num: 5 }], reward_elfs: [] },
  WELCOME:   { rewards: [{ id: 800, num: 2000 }, { id: 5102, num: 20 }, { id: 5201, num: 20 }], reward_elfs: [] },
  GOLD99999: { rewards: [{ id: 800, num: 99999 }], reward_elfs: [] },
  EGG202:    { rewards: [{ id: 201, num: 3 }, { id: 202, num: 3 }, { id: 203, num: 2 }, { id: 205, num: 1 }], reward_elfs: [] },
  OPENSRC:   { rewards: [{ id: 800, num: 8888 }, { id: 100, num: 10 }], reward_elfs: [] },
  GUGONG:    { rewards: [{ id: 210, num: 1 }, { id: 211, num: 1 }, { id: 800, num: 2000 }], reward_elfs: [] },
  PALACE7:   { rewards: [{ id: 211, num: 1 }, { id: 212, num: 1 }, { id: 213, num: 1 }, { id: 214, num: 1 }, { id: 215, num: 1 }, { id: 216, num: 1 }, { id: 217, num: 1 }], reward_elfs: [] },
};

// 默认邮件
const DEFAULT_MAILS = [
  {
    id: 80463226,
    mail_type: 9,
    reward_items: [
      { prop_id: 800, num: 2000 },
      { prop_id: 202, num: 2 },
      { prop_id: 100, num: 5 },
      { prop_id: 5102, num: 15 },
      { prop_id: 5201, num: 15 },
      { prop_id: 5105, num: 15 },
    ],
    sendtime: 1700000000,
    title: '致信给坚韧的旅者',
    content: '您好，欢迎来到 CM-TTer 源码精灵本地开源私服！在这里您可以完整体验养成、进化、孵化源码蛋、探险结算、家具合成、商店采购、每日答题与好友串门等全部功能，所有存档自动保存在本地。祝您游玩愉快！',
    expiretime: 86400 * 365,
    accepted: 0,
  },
];

// ==================== 默认用户档案（干净无隐私） ====================

function buildDefaultUser() {
  const now = Math.floor(Date.now() / 1000);
  const initialElfs = [
    { elf_id: 1012, adventure: false, fatigue_secs: 0, exp: 7452, level: 28, interact_status: true, interact_type: 0 },
    { elf_id: 1021, adventure: false, fatigue_secs: 0, exp: 160,  level: 5,  interact_status: true, interact_type: 5102 },
    { elf_id: 1152, adventure: false, fatigue_secs: 0, exp: 7452, level: 28, interact_status: true, interact_type: 5203 },
    { elf_id: 1162, adventure: false, fatigue_secs: 0, exp: 9690, level: 30, interact_status: true, interact_type: 5106 },
    { elf_id: 1173, adventure: false, fatigue_secs: 0, exp: 20852, level: 38, interact_status: true, interact_type: 0 },
    { elf_id: 1182, adventure: false, fatigue_secs: 0, exp: 2220, level: 20, interact_status: true, interact_type: 0 },
    { elf_id: 1212, adventure: false, fatigue_secs: 0, exp: 3510, level: 22, interact_status: true, interact_type: 5102 },
    { elf_id: 1252, adventure: false, fatigue_secs: 0, exp: 2278, level: 20, interact_status: true, interact_type: 0 },
    { elf_id: 3252, adventure: false, fatigue_secs: 0, exp: 3510, level: 22, interact_status: true, interact_type: 0 },
  ];

  // 根据初始精灵构建图鉴分组
  const handbookMap = new Map();
  const showIds = [];
  for (const e of initialElfs) {
    const aid = ATLAS_BY_ELF.get(e.elf_id) || 1;
    if (!handbookMap.has(aid)) handbookMap.set(aid, { handbook_id: aid, elfs: [] });
    handbookMap.get(aid).elfs.push({ id: e.elf_id, get_time: now, new_inelligence_flag: false });
    showIds.push(String(e.elf_id));
  }

  return {
    user_id: 1000001,
    type: 2,
    nick: '彪悍勇猛白日海',
    icon: 111112,
    gold: 99999,
    pay_status: 0,
    answer_elf: 1212,
    bell_num: 220,
    current_day_sign_status: 'NO_SIGN',
    step: 70000,
    opt_steps: [true],
    compensation_goods: [],
    incubated_secs: 0,
    show_elfs: initialElfs.slice(0, 6).map(e => Object.assign({}, e)),
    elfs: initialElfs.map(({ interact_status, interact_type, ...rest }) => rest),
    lock_flag: false,
    weekday_lock: 18000,
    weekend_lock: 18000,
    baidu_ai_audio_token: '',
    shows_furniture: [7011, 7012, 7013, 7014, 7015, 7016, 7017, 7018],
    furniture_owned: [7011, 7012, 7013, 7014, 7015, 7016, 7017, 7018],
    furniture_drawings: [7021, 7022, 7023, 7024],
    furniture_unlocked: [],
    blocks: [
      { block_id: 100, num: 20 },
      { block_id: 101, num: 80 },
      { block_id: 102, num: 80 },
      { block_id: 103, num: 80 },
      { block_id: 104, num: 80 },
      { block_id: 105, num: 80 },
      { block_id: 106, num: 80 },
      { block_id: 107, num: 80 },
      { block_id: 108, num: 80 },
      { block_id: 109, num: 80 },
      { block_id: 5101, num: 30 },
      { block_id: 5102, num: 30 },
      { block_id: 5103, num: 30 },
      { block_id: 5105, num: 30 },
      { block_id: 5106, num: 30 },
      { block_id: 5201, num: 30 },
      { block_id: 5203, num: 30 },
      { block_id: 5204, num: 30 },
      { block_id: 5302, num: 30 },
    ],
    handbook: [...handbookMap.values()].sort((a, b) => a.handbook_id - b.handbook_id),
    handbook_show_ids: showIds,
    elf_skins: {},
    intelligence: [],
    incubated: {
      incubated_egg_id: 0,
      remain_seconds: 0,
      acceTimes: 0,
      shared: 0,
      egg_list: [
        { egg_id: 201, count: 3 },
        { egg_id: 202, count: 2 },
        { egg_id: 203, count: 1 },
        { egg_id: 205, count: 1 },
      ],
    },
    adventure: {
      cur_checkpoint_id: 10612,
      adventure_list: [],
    },
    store: buildDefaultStore(),
    sign_records: buildDefaultSignRecords(),
    mails: JSON.parse(JSON.stringify(DEFAULT_MAILS)),
    friends: JSON.parse(JSON.stringify(DEFAULT_NPC_FRIENDS)),
    redeemed_codes: [],
    paintings_starred: [],
    answer_ticket: 99,
    answer_free_date: getTodayDateKey(),
    answer_integrals: [
      { free_chance: true,  type: 1, integral: 0,  reward_integral_line: 0,  tower_id: 1, tower_level: 1 },
      { free_chance: true,  type: 2, integral: 0,  reward_integral_line: 0,  tower_id: 1, tower_level: 1 },
      { free_chance: true,  type: 3, integral: 0,  reward_integral_line: 0,  tower_id: 1, tower_level: 1 },
      { free_chance: true,  type: 4, integral: 0,  reward_integral_line: 0,  tower_id: 1, tower_level: 1 },
      { free_chance: true,  type: 5, integral: 0,  reward_integral_line: 0,  tower_id: 1, tower_level: 1 },
      { free_chance: true,  type: 6, integral: 0,  reward_integral_line: 0,  tower_id: 1, tower_level: 1 },
    ],
  };
}

const DEFAULT_USER = buildDefaultUser();

// ==================== 存档恢复与持久化 ====================

function ensureUserIntegrity(user) {
  if (!user) return;
  const base = buildDefaultUser();
  if (!Array.isArray(user.elfs)) user.elfs = base.elfs;
  if (!Array.isArray(user.show_elfs)) user.show_elfs = base.show_elfs;
  if (!Array.isArray(user.blocks)) user.blocks = base.blocks;
  if (!Array.isArray(user.handbook)) user.handbook = base.handbook;
  if (!Array.isArray(user.handbook_show_ids)) user.handbook_show_ids = base.handbook_show_ids;
  if (!user.elf_skins || typeof user.elf_skins !== 'object') user.elf_skins = {};
  if (!Array.isArray(user.intelligence)) user.intelligence = [];
  if (!user.incubated || typeof user.incubated !== 'object') user.incubated = base.incubated;
  if (!Array.isArray(user.incubated.egg_list)) user.incubated.egg_list = base.incubated.egg_list;
  if (!user.adventure || typeof user.adventure !== 'object') user.adventure = base.adventure;
  if (!Array.isArray(user.adventure.adventure_list)) user.adventure.adventure_list = [];
  if (!Array.isArray(user.shows_furniture)) user.shows_furniture = base.shows_furniture;
  if (!Array.isArray(user.furniture_owned)) user.furniture_owned = user.shows_furniture.slice();
  if (!Array.isArray(user.furniture_drawings)) user.furniture_drawings = base.furniture_drawings;
  if (!Array.isArray(user.furniture_unlocked)) user.furniture_unlocked = [];
  // 清理历史误塞入 blocks 的晶石 ID(800) / 图纸 ID(6xxx) / 答题券 ID(301)
  if (Array.isArray(user.blocks)) {
    user.blocks = user.blocks.filter(b => b && b.block_id !== 800 && b.block_id !== 301 && !(b.block_id >= 6000 && b.block_id < 7000));
  }
  if (!user.store || !user.store.item_store) user.store = buildDefaultStore();
  user.sign_records = normalizeSignRecords(user.sign_records);
  if (!Array.isArray(user.mails)) user.mails = JSON.parse(JSON.stringify(DEFAULT_MAILS));
  if (!Array.isArray(user.friends) || !user.friends.length) user.friends = JSON.parse(JSON.stringify(DEFAULT_NPC_FRIENDS));
  if (!Array.isArray(user.redeemed_codes)) user.redeemed_codes = [];
  if (!Array.isArray(user.paintings_starred)) user.paintings_starred = [];
  if (typeof user.answer_ticket !== 'number' || !Number.isFinite(user.answer_ticket)) user.answer_ticket = 99;
  if (typeof user.answer_free_date !== 'string' || !user.answer_free_date) user.answer_free_date = getTodayDateKey();
  if (!Array.isArray(user.answer_integrals) || user.answer_integrals.length !== 6) user.answer_integrals = base.answer_integrals;
}

function getTodayDateKey() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function refreshDailyAnswerChances(user) {
  if (!user) return;
  const today = getTodayDateKey();
  if (user.answer_free_date !== today) {
    user.answer_free_date = today;
    if (Array.isArray(user.answer_integrals)) {
      for (const t of user.answer_integrals) t.free_chance = true;
    }
    syncSessionAndSave();
  }
}

function refreshFriendDailyState(user) {
  if (!user || !Array.isArray(user.friends)) return;
  const today = getTodayDateKey();
  if (user.friend_daily_date !== today) {
    user.friend_daily_date = today;
    for (const f of user.friends) {
      f.recently_accelerate_flag = false;
      f.has_easter_egg = true;
      for (const e of (f.show_elfs || [])) e.enable_stroke = true;
    }
    syncSessionAndSave();
  }
}

// 互动/串门摸精灵的情报掉落与铃铛挂钩（对齐官方 config[60]=0.2 基础掉率 + config[62]=0.02 保底递增）：
//   - 未集齐该精灵 1..7 情报时：掉落铃铛气泡 (repetition=false)，自家互动同步 +1 bell_num 并永久记入 user.intelligence
//   - 已集齐 7 条情报时：掉落金币气泡 (repetition=true, props=[{id:800,num:50}])
function rollInteractIntelligence(user, elfId, opts) {
  const options = opts || {};
  const isFriend = !!options.isFriend;
  const c = gameData.config || {};
  const baseProb = Number(c['60'] || 0.2);
  const pityStep = Number(c['62'] || 0.02);
  const pity = (user && typeof user.interact_pity === 'number') ? user.interact_pity : 0;
  // 官方基础 20% 起步，每次未出递增（含 5 次必出软保底），兼顾官方节奏与单机流畅手感
  const dropChance = options.guaranteed ? 1.0 : Math.min(1.0, baseProb + pity * Math.max(pityStep, 0.16));
  if (!user || Math.random() >= dropChance) {
    if (user) user.interact_pity = pity + 1;
    return {
      elf_id: elfId,
      type: 0,
      content: 'none',
      bell_num: (user && user.bell_num) || 0,
      repetition: false,
      props: [],
    };
  }
  user.interact_pity = 0;
  if (!Array.isArray(user.intelligence)) user.intelligence = [];
  const unlocked = new Set(user.intelligence.filter(i => i.elf_id === elfId).map(i => i.type));
  const missing = [1, 2, 3, 4, 5, 6, 7].filter(t => !unlocked.has(t));
  if (missing.length > 0) {
    const pickedType = missing[0];
    user.intelligence.push({ elf_id: elfId, type: pickedType, new_flag: true, exp: 0 });
    // 同步图鉴红点标记
    for (const g of (user.handbook || [])) {
      const he = (g.elfs || []).find(e => e.id === elfId);
      if (he) he.new_inelligence_flag = true;
    }
    if (!isFriend) {
      user.bell_num = (user.bell_num || 0) + 1;
    }
    return {
      elf_id: elfId,
      type: pickedType,
      content: 'secret_' + pickedType,
      bell_num: user.bell_num || 0,
      repetition: false,
      props: [],
    };
  }
  // 该精灵 7 条情报已全部解锁 → 掉金币气泡补偿 50 晶石
  const coinProps = [{ id: 800, num: 50 }];
  grantRewards(user, coinProps);
  return {
    elf_id: elfId,
    type: 1,
    content: 'repeat',
    bell_num: user.bell_num || 0,
    repetition: true,
    props: coinProps,
  };
}

function loadSave() {
  try {
    if (!fs.existsSync(SAVE_PATH)) return;
    const save = JSON.parse(fs.readFileSync(SAVE_PATH, 'utf8'));
    if (save && save.user) {
      deepMerge(DEFAULT_USER, save.user);
      ensureUserIntegrity(DEFAULT_USER);
      console.log('[game-server] 存档恢复: save.json');
    }
  } catch (e) {
    console.log('[game-server] 存档恢复失败:', e.message);
  }
}

function persistSave() {
  try {
    const user = gameState.user || DEFAULT_USER;
    fs.writeFileSync(SAVE_PATH, JSON.stringify({ user, savedAt: new Date().toISOString() }, null, 2));
    sharedWallet.pushFromUser(user, 'trainer');
  } catch (e) {
    console.log('[game-server] 存档写盘失败:', e.message);
  }
}

loadSave();
sharedWallet.pullIntoUser(DEFAULT_USER, 'trainer');

const DEFAULT_STATE = {
  online: false,
  user: null,
  lastLogin: null,
};

const sessions = {};
let currentSessionId = null;

function freshUser() {
  const u = JSON.parse(JSON.stringify(DEFAULT_USER));
  ensureUserIntegrity(u);
  sharedWallet.pullIntoUser(u, 'trainer');
  return u;
}

let gameState = JSON.parse(JSON.stringify(DEFAULT_STATE));

// ==================== 懒更新计时器（探险 + 疲劳 + 培养器） ====================

let lastTickSec = Math.floor(Date.now() / 1000);
function tickTimers() {
  const now = Math.floor(Date.now() / 1000);
  const elapsed = Math.max(0, now - lastTickSec);
  lastTickSec = now;
  const user = gameState.user;
  if (!user || elapsed === 0) return;

  // 1. 探险倒计时
  const list = user.adventure && user.adventure.adventure_list;
  if (Array.isArray(list)) {
    for (const it of list) {
      if (it.last_seconds > 0) it.last_seconds = Math.max(0, it.last_seconds - elapsed);
    }
  }

  // 2. 精灵疲劳
  for (const arr of [user.elfs, user.show_elfs]) {
    if (!Array.isArray(arr)) continue;
    for (const e of arr) {
      if (e.fatigue_secs > 0) e.fatigue_secs = Math.max(0, e.fatigue_secs - elapsed);
    }
  }

  // 3. 源码蛋培养器倒计时
  if (user.incubated && user.incubated.incubated_egg_id > 0 && user.incubated.remain_seconds > 0) {
    user.incubated.remain_seconds = Math.max(0, user.incubated.remain_seconds - elapsed);
    user.incubated_secs = user.incubated.remain_seconds;
  }

  // 4. 首页精灵互动冷却倒计时（归零后自动恢复互动气泡）
  if (Array.isArray(user.show_elfs)) {
    for (const se of user.show_elfs) {
      if (!se.interact_status && se.interact_cd_secs > 0) {
        se.interact_cd_secs = Math.max(0, se.interact_cd_secs - elapsed);
        if (se.interact_cd_secs === 0) {
          se.interact_status = true;
          se.interact_type = INTERACT_FOOD_POOL[Math.floor(Math.random() * INTERACT_FOOD_POOL.length)];
        }
      }
    }
  }
}

// ==================== 物品 / 经验 / 精灵通用辅助 ====================

function syncSessionAndSave() {
  if (currentSessionId) {
    sessions[currentSessionId] = JSON.parse(JSON.stringify(gameState));
  }
  persistSave();
}

function getBlockCount(user, blockId) {
  if (blockId === 800) return user.gold || 0;
  const b = (user.blocks || []).find(x => x.block_id === blockId);
  return b ? (b.num || 0) : 0;
}

function addRewardItem(user, itemId, num) {
  const id = Number(itemId);
  const delta = Number(num) || 0;
  if (!id || delta === 0) return;

  // 金币 / 源码晶石
  if (id === 800) {
    user.gold = Math.max(0, (user.gold || 0) + delta);
    return;
  }

  // 答题券（301）进 answer_ticket
  if (id === 301) {
    user.answer_ticket = Math.max(0, (Number(user.answer_ticket) || 0) + delta);
    return;
  }

  // 源码蛋（201-219）进培养器 egg_list
  if (id >= 201 && id <= 219) {
    if (!user.incubated) user.incubated = { incubated_egg_id: 0, remain_seconds: 0, acceTimes: 0, shared: 0, egg_list: [] };
    if (!Array.isArray(user.incubated.egg_list)) user.incubated.egg_list = [];
    const egg = user.incubated.egg_list.find(e => e.egg_id === id);
    if (egg) egg.count = Math.max(0, (egg.count || 0) + delta);
    else if (delta > 0) user.incubated.egg_list.push({ egg_id: id, count: delta });
    return;
  }

  // 家具图纸（6000-6999）映射为家具 ID(7xxx) 进 furniture_drawings（待激活）
  if (id >= 6000 && id < 7000) {
    if (delta > 0) {
      const fid = id + 1000;
      if (!Array.isArray(user.furniture_owned)) user.furniture_owned = [];
      if (!Array.isArray(user.furniture_unlocked)) user.furniture_unlocked = [];
      if (!Array.isArray(user.furniture_drawings)) user.furniture_drawings = [];
      if (!user.furniture_owned.includes(fid) && !user.furniture_unlocked.includes(fid) && !user.furniture_drawings.includes(fid)) {
        user.furniture_drawings.push(fid);
      }
    }
    return;
  }

  // 家具（7000-7999）进家具库
  if (id >= 7000 && id < 8000) {
    if (!Array.isArray(user.furniture_owned)) user.furniture_owned = [];
    if (delta > 0 && user.furniture_owned.indexOf(id) < 0) user.furniture_owned.push(id);
    return;
  }

  // 普通积木 / 食物 / 道具进 blocks
  if (!Array.isArray(user.blocks)) user.blocks = [];
  const item = user.blocks.find(b => b.block_id === id);
  if (item) {
    item.num = Math.max(0, (item.num || 0) + delta);
  } else if (delta > 0) {
    user.blocks.push({ block_id: id, num: delta });
  }
}

function grantRewards(user, rewards) {
  if (!Array.isArray(rewards)) return;
  for (const r of rewards) {
    if (!r) continue;
    const id = r.id !== undefined ? r.id : r.prop_id;
    const num = r.num !== undefined ? r.num : r.count;
    addRewardItem(user, id, num);
  }
}

function getElfLineKey(elfId) {
  const id = Number(elfId) || 0;
  return id < 9000 ? Math.floor(id / 10) : id;
}

function findOwnedSameLineElf(user, elfId) {
  const key = getElfLineKey(elfId);
  if (!key || !user || !Array.isArray(user.elfs)) return null;
  return user.elfs.find(e => getElfLineKey(e.elf_id) === key) || null;
}

function grantElf(user, elfId, groupIdOverride) {
  const id = Number(elfId);
  const now = Math.floor(Date.now() / 1000);
  if (!id) return now;

  if (!Array.isArray(user.elfs)) user.elfs = [];
  // 严格按进化链去重：同一进化链（如 3251/3252/3253）不再重复塞入新个体，杜绝「母子牛」再生
  if (!user.elfs.some(e => e.elf_id === id) && !findOwnedSameLineElf(user, id)) {
    user.elfs.push({ adventure: false, elf_id: id, exp: 0, fatigue_secs: 0, level: 1 });
  }

  if (!Array.isArray(user.handbook)) user.handbook = [];
  const groupId = groupIdOverride || ATLAS_BY_ELF.get(id) || 1;
  let g = user.handbook.find(x => x.handbook_id === groupId);
  if (!g) {
    g = { handbook_id: groupId, elfs: [] };
    user.handbook.push(g);
  }
  if (!g.elfs.some(e => e.id === id)) {
    g.elfs.push({ id, get_time: now, new_inelligence_flag: false });
  }

  if (!Array.isArray(user.handbook_show_ids)) user.handbook_show_ids = [];
  if (user.handbook_show_ids.indexOf(String(id)) < 0) {
    user.handbook_show_ids.push(String(id));
  }
  return now;
}

// 给精灵增加经验，严格按官方 expTable 升级并同步 elfs / show_elfs
function addElfExp(user, elfId, deltaExp) {
  const id = Number(elfId);
  const gain = Math.max(0, Number(deltaExp) || 0);
  const tbl = getExpTable();
  const maxRow = tbl[tbl.length - 1];

  let target = (user.elfs || []).find(e => e.elf_id === id);
  const showTarget = (user.show_elfs || []).find(e => e.elf_id === id);
  if (!target && showTarget) target = showTarget;
  if (!target) {
    return { elf_id: id, level_before: 1, level: 1, current_exp: gain };
  }

  const levelBefore = target.level || calcLevelFromExp(target.exp || 0);
  const newExp = Math.min(maxRow.exp, (target.exp || 0) + gain);
  const newLevel = Math.max(levelBefore, calcLevelFromExp(newExp));

  for (const e of [target, showTarget]) {
    if (!e) continue;
    e.exp = newExp;
    e.level = newLevel;
  }

  return {
    elf_id: id,
    level_before: levelBefore,
    level: newLevel,
    current_exp: newExp,
  };
}

// 按官方蛋池抽取奖励和精灵
function rollEggGasha(eggId, user) {
  const pool = (gameData.eggPools && gameData.eggPools[String(eggId)]) || [];
  const fixedRewards = [];
  const randomCandidates = [];
  let guaranteedElfId = 0;

  for (const row of pool) {
    if (row.randomMode === 0) {
      // 专属定向蛋（如 211-217 故宫神兽、218 闪耀涂涂狐、219 卓越派派龟）以 randomMode=0 指定必出精灵
      const isSprite = !!(gameData.sprites && gameData.sprites[String(row.itemId)]) || (row.itemId >= 1000 && row.itemId < 10000);
      if (isSprite) {
        guaranteedElfId = row.itemId;
      } else if (row.itemValue > 0) {
        fixedRewards.push({ id: row.itemId, num: row.itemValue });
      }
    } else if (row.randomMode === 1 && row.prob > 0) {
      randomCandidates.push(row);
    }
  }

  if (!fixedRewards.length) {
    fixedRewards.push({ id: 800, num: 300 });
  }

  let pickedElfId = guaranteedElfId;
  if (!pickedElfId && randomCandidates.length > 0) {
    const totalW = randomCandidates.reduce((s, r) => s + r.prob, 0);
    let r = Math.random() * totalW;
    for (const c of randomCandidates) {
      r -= c.prob;
      if (r <= 0) {
        pickedElfId = c.itemId;
        break;
      }
    }
    if (!pickedElfId) pickedElfId = randomCandidates[0].itemId;
  } else if (!pickedElfId) {
    const owned = (user.elfs || []).map(e => e.elf_id);
    pickedElfId = owned.length ? owned[Math.floor(Math.random() * owned.length)] : 1021;
  }

  return { fixedRewards, pickedElfId };
}

// ==================== 答题系统 ====================

let questionBank = { config: {}, questions: [] };
function loadQuestionBank() {
  let base = { config: {}, questions: [] };
  try {
    base = JSON.parse(fs.readFileSync(QUESTION_BANK_PATH, 'utf8'));
  } catch (e) {
    console.log(`[game-server] 题库加载失败: ${e.message}`);
  }
  const byId = new Map();
  for (const q of (base.questions || [])) {
    if (q && q.id) byId.set(q.id, q);
  }
  let localCount = 0;
  try {
    if (fs.existsSync(LOCAL_BANK_PATH)) {
      const local = JSON.parse(fs.readFileSync(LOCAL_BANK_PATH, 'utf8'));
      for (const q of (local.questions || [])) {
        if (q && q.id) {
          byId.set(q.id, q);
          localCount++;
        }
      }
    }
  } catch (e) {
    console.log(`[game-server] 本地扩展题库加载失败: ${e.message}`);
  }
  base.questions = Array.from(byId.values());
  questionBank = base;
  console.log(
    `[game-server] 题库加载: 共 ${questionBank.questions.length} 道题` +
    (localCount ? `（含本地扩展 ${localCount} 题）` : '')
  );
}
loadQuestionBank();

let answerState = {
  record_id: null,
  ticket: 99,
  answer_type: 1,
  currentQuestions: [],
  currentIndex: 0,
  integral: 0,
  answers: [],
  expAccumulated: 0,
};

function resetAnswerState() {
  const config = questionBank.config || {};
  answerState = {
    record_id: null,
    ticket: config.default_ticket || 99,
    answer_type: 1,
    currentQuestions: [],
    currentIndex: 0,
    integral: 0,
    answers: [],
    expAccumulated: 0,
  };
}
resetAnswerState();

function pickRandomQuestions(n, answerType) {
  let pool = questionBank.questions.slice();
  if (answerType) {
    const byTower = pool.filter(q => q._answer_type === answerType);
    if (byTower.length >= n) pool = byTower;
  }
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(0, Math.min(n, pool.length)).map(q => {
    const { correct_submit_id, correct_submit_ids, correct_judge_id, analysis, _answer_type, ...publicFields } = q;
    return publicFields;
  });
}

function findQuestion(id) {
  return questionBank.questions.find(q => q.id === id);
}

// ==================== 登录 / 登出 ====================

function genSessionId() {
  return crypto.randomBytes(16).toString('hex');
}

function login(existingSessionId) {
  const sid = existingSessionId || genSessionId();
  gameState.online = true;
  gameState.user = freshUser();
  gameState.lastLogin = new Date().toISOString();
  sessions[sid] = JSON.parse(JSON.stringify(gameState));
  currentSessionId = sid;
  return sid;
}

function logout(sid) {
  delete sessions[sid];
  if (currentSessionId === sid) {
    const keys = Object.keys(sessions);
    currentSessionId = keys.length > 0 ? keys[keys.length - 1] : null;
    if (currentSessionId) {
      gameState = JSON.parse(JSON.stringify(sessions[currentSessionId]));
    } else {
      gameState = JSON.parse(JSON.stringify(DEFAULT_STATE));
    }
  }
}

// ==================== 路由分发 ====================

function handleApi(method, reqPath, body, query) {
  const m = (method || 'GET').toUpperCase();
  const p = reqPath.replace(/^\/api\//, '').replace(/\/$/, '');
  const q = query || {};

  // 每次请求自动递减探险、疲劳与培养器倒计时
  tickTimers();

  // ---- 登录 / 登出 ----
  if (p === 'trainer/user/login' && m === 'POST') {
    const sid = login(body && body.session_token);
    return [200, { session_token: sid, user: gameState.user }];
  }
  if (p === 'trainer/user/logout' && m === 'POST') {
    logout(currentSessionId);
    return [200, {}];
  }

  // ---- GM 管理接口 ----
  if (p === 'gm/set' && m === 'POST') {
    try {
      deepMerge(gameState, body || {});
      ensureUserIntegrity(gameState.user);
      syncSessionAndSave();
      return [200, { state: gameState }];
    } catch (e) {
      return [500, { error: e.message }];
    }
  }
  if (p === 'gm/state' && m === 'GET') {
    return [200, { gameState, sessions: Object.keys(sessions).length, currentSessionId }];
  }
  if (p === 'gm/reset' && m === 'POST') {
    // 彻底重置回全新默认档案并覆盖 save.json 与共享钱包
    const fresh = buildDefaultUser();
    Object.keys(DEFAULT_USER).forEach(k => delete DEFAULT_USER[k]);
    Object.assign(DEFAULT_USER, fresh);
    sharedWallet.resetWallet(DEFAULT_USER, 'trainer');
    gameState = JSON.parse(JSON.stringify(DEFAULT_STATE));
    Object.keys(sessions).forEach(k => delete sessions[k]);
    currentSessionId = null;
    login();
    resetAnswerState();
    persistSave();
    return [200, { ok: true }];
  }
  if (p === 'gm/handbook_full' && m === 'POST') {
    const user = gameState.user;
    if (!user) return [200, { ok: false, error: 'no user' }];
    if (!elfRoster.length) return [200, { ok: false, error: 'roster 未加载' }];
    const now = Math.floor(Date.now() / 1000);
    const groups = new Map();
    for (const e of elfRoster) {
      if (!groups.has(e.atlasId)) groups.set(e.atlasId, { handbook_id: e.atlasId, elfs: [] });
      const g = groups.get(e.atlasId);
      if (!g.elfs.some(x => x.id === e.id)) {
        g.elfs.push({ id: e.id, get_time: now, new_inelligence_flag: false });
      }
    }
    user.handbook = [...groups.values()].sort((a, b) => a.handbook_id - b.handbook_id);
    user.handbook_show_ids = elfRoster.map(e => String(e.id));
    if (!Array.isArray(user.elfs)) user.elfs = [];
    // 每条进化链仅按最高阶补入 1 只（已有同链则不重复塞入，避免三代同堂）
    const maxByLine = new Map();
    for (const e of elfRoster) {
      const key = getElfLineKey(e.id);
      if (!maxByLine.has(key) || e.id > maxByLine.get(key).id) {
        maxByLine.set(key, e);
      }
    }
    for (const e of maxByLine.values()) {
      if (!findOwnedSameLineElf(user, e.id)) {
        user.elfs.push({ adventure: false, elf_id: e.id, exp: 0, fatigue_secs: 0, level: 1 });
      }
    }
    user.intelligence = [];
    for (const e of elfRoster) {
      for (const t of [1, 2, 3, 4, 5, 6, 7]) {
        user.intelligence.push({ elf_id: e.id, type: t, new_flag: false, exp: 0 });
      }
    }
    syncSessionAndSave();
    const total = user.handbook.reduce((n, g) => n + g.elfs.length, 0);
    return [200, { ok: true, groups: user.handbook.length, elves: total, owned: user.elfs.length }];
  }
  if (p === 'gm/adventure_finish_now' && m === 'POST') {
    const user = gameState.user;
    if (!user || !user.adventure) return [200, { ok: false }];
    let count = 0;
    for (const it of (user.adventure.adventure_list || [])) {
      it.last_seconds = 0;
      count++;
    }
    syncSessionAndSave();
    return [200, { ok: true, finished: count }];
  }
  if (p === 'gm/egg_finish_now' && m === 'POST') {
    const user = gameState.user;
    if (!user || !user.incubated) return [200, { ok: false }];
    user.incubated.remain_seconds = 0;
    user.incubated_secs = 0;
    syncSessionAndSave();
    return [200, { ok: true, egg_id: user.incubated.incubated_egg_id }];
  }
  if (p === 'gm/unlock_all_furniture' && m === 'POST') {
    const user = gameState.user;
    if (!user) return [200, { ok: false }];
    const allIds = (gameData.furniture || []).map(f => f.id);
    user.furniture_owned = Array.from(new Set((user.furniture_owned || []).concat(allIds)));
    user.furniture_drawings = [];
    user.furniture_unlocked = [];
    syncSessionAndSave();
    return [200, { ok: true, count: user.furniture_owned.length }];
  }

  // ==================== 基础用户信息 ====================
  const user = gameState.user;
  // 每次业务请求前先同步共享钱包（大富翁/通天塔的晶石、源码蛋与 pending_items），
  // 彻底避免双窗口交叉操作时旧内存态写盘倒灌覆盖新奖励
  if (user && sharedWallet.pullIntoUser(user, 'trainer')) {
    syncSessionAndSave();
  }

  if (p === 'trainer/user/get_info') {
    return [200, user || {}];
  }
  if (p === 'trainer/user/redpoint') {
    const mails = (user && Array.isArray(user.mails)) ? user.mails : [];
    const hasClassMail = mails.some(mail => mail.accepted === 0 && mail.mail_type === 1);
    const hasTobMail = mails.some(mail => mail.accepted === 0 && mail.mail_type === 8);
    const hasRocketMail = mails.some(mail => mail.accepted === 0 && mail.mail_type === 10);
    const hasNewRetailMail = mails.some(mail => mail.accepted === 0 && mail.mail_type === 11);
    const hasNormalMail = mails.some(mail => mail.accepted === 0 && ![1, 8, 10, 11].includes(mail.mail_type));
    const canSign = !!(user && user.current_day_sign_status !== 'HAS_SIGNED');
    const eggReady = !!(user && user.incubated && user.incubated.incubated_egg_id > 0 && user.incubated.remain_seconds <= 0);
    return [200, {
      intelligence: false,
      mail: hasNormalMail,
      egg: eggReady,
      sign: canSign,
      ad: false,
      answer: true,
      notice: false,
      class_mail: hasClassMail,
      tob_mail: hasTobMail,
      rocket_mail: hasRocketMail,
      newretail_mail: hasNewRetailMail,
    }];
  }
  if (p === 'trainer/elf/shows') {
    return [200, user ? (user.show_elfs || []) : []];
  }
  if (p === 'trainer/user/elfs') {
    return [200, user ? (user.elfs || []) : []];
  }
  if (p === 'trainer/user/blocks') {
    if (user && sharedWallet.pullIntoUser(user, 'trainer')) syncSessionAndSave();
    return [200, user ? (user.blocks || []) : []];
  }
  if (p === 'trainer/user/reward/info' || p === 'trainer/user/reward') {
    return [200, []];
  }
  if (p === 'trainer/task/list') {
    return [200, { tasks: [] }];
  }
  if (p === 'trainer/collection/info') {
    return [200, []];
  }
  if (p === 'trainer/config') {
    return [200, { version: '1.0.0', maintenance: false }];
  }
  if (p === 'report/trainer' || p === 'trainer/statistics' || p === 'trainer/scan/upload') {
    return [200, {}];
  }

  // ---- 新手引导上报 ----
  if (p === 'trainer/user/guide' && m === 'POST') {
    if (user && body) {
      if (typeof body.step === 'number') user.step = body.step;
      if (Array.isArray(body.opt_steps)) user.opt_steps = body.opt_steps;
      syncSessionAndSave();
    }
    return [200, 1];
  }

  // ---- 家长模式（成语解锁 + 防沉迷锁：私服默认不锁） ----
  if (p === 'trainer/user/idiom' && m === 'GET') {
    const pick = IDIOMS[Math.floor(Math.random() * IDIOMS.length)];
    return [200, { id: pick.id, words: pick.words }];
  }
  if (p === 'trainer/user/idiom/unlock' && m === 'POST') {
    const item = IDIOMS.find(x => x.id === (body && body.id));
    const ok = !item || (Array.isArray(body && body.words) && body.words.join('') === item.answer.join(''));
    if (ok) return [200, { unlock_flag: true }];
    const next = IDIOMS[Math.floor(Math.random() * IDIOMS.length)];
    return [200, { unlock_flag: false, idiom: { id: next.id, words: next.words } }];
  }
  if (p === 'trainer/user/lock' && m === 'POST') {
    if (user) {
      user.lock_flag = false;
      syncSessionAndSave();
    }
    return [200, { locked: false }];
  }
  if (p === 'trainer/user/lock_set' && m === 'POST') {
    if (user) {
      user.lock_flag = false;
      syncSessionAndSave();
    }
    return [200, 1];
  }

  // ==================== 精灵养成：互动 / 进化 / 首页 / 陪答 / 头像 ====================

  // POST /trainer/interact — 摸头或喂食互动（带冷却防无限刷 + 真实爆情报卡/铃铛或金币气泡）
  if (p === 'trainer/interact' && m === 'POST') {
    if (!user) return [200, {}];
    const elfId = Number(body && body.elf_id);
    const showElf = (user.show_elfs || []).find(e => e.elf_id === elfId);
    if (showElf && showElf.interact_status === false) {
      return [400, { error_code: '500060702', error_message: '该精灵刚互动过，请稍后再来~' }];
    }
    const needFood = showElf && showElf.interact_type > 0 ? showElf.interact_type : 0;
    if (needFood > 0) {
      if (getBlockCount(user, needFood) <= 0) {
        return [400, { error_code: '500060701', error_message: '食物不足' }];
      }
      addRewardItem(user, needFood, -1);
    }
    const gainExp = getInteractExp(needFood);
    const levelUp = addElfExp(user, elfId, gainExp);
    if (showElf) {
      showElf.interact_status = false;
      showElf.interact_type = 0;
      showElf.interact_cd_secs = getInteractCooldownSecs();
    }
    const drop = rollInteractIntelligence(user, elfId, { isFriend: false });
    syncSessionAndSave();
    return [200, Object.assign(drop, {
      exp: gainExp,
      elf_level_up: levelUp,
    })];
  }

  // POST /trainer/user/advanced_elf — 精灵进化进阶
  if (p === 'trainer/user/advanced_elf' && m === 'POST') {
    if (!user) return [200, {}];
    const elfId = Number(body && body.elf_id);
    const sprite = gameData.sprites && gameData.sprites[String(elfId)];
    const nextId = (sprite && sprite.nextId) ? sprite.nextId : (elfId + 1);
    const conds = (sprite && Array.isArray(sprite.upConditions)) ? sprite.upConditions : [];
    for (const [itemId, count] of conds) {
      if (getBlockCount(user, itemId) >= count) {
        addRewardItem(user, itemId, -count);
      }
    }
    // 升级拥有列表和首页展示列表中的 elf_id（若历史存档已并存 nextId 则安全合并去重，防出现双胞胎同 ID）
    if (Array.isArray(user.elfs)) {
      const existingNext = user.elfs.find(e => e.elf_id === nextId);
      const evolving = user.elfs.find(e => e.elf_id === elfId);
      if (evolving && existingNext && evolving !== existingNext) {
        if ((evolving.exp || 0) > (existingNext.exp || 0)) {
          existingNext.exp = evolving.exp;
          existingNext.level = evolving.level;
        }
        user.elfs = user.elfs.filter(e => e !== evolving);
      } else if (evolving) {
        evolving.elf_id = nextId;
      }
    }
    if (Array.isArray(user.show_elfs)) {
      const seenShow = new Set();
      user.show_elfs = user.show_elfs.filter(e => {
        if (e.elf_id === elfId) e.elf_id = nextId;
        if (seenShow.has(e.elf_id)) return false;
        seenShow.add(e.elf_id);
        return true;
      });
    }
    if (user.answer_elf === elfId) user.answer_elf = nextId;
    const getTime = grantElf(user, nextId);
    syncSessionAndSave();
    return [200, { elf_id: nextId, get_time: getTime }];
  }

  // POST /trainer/user/set_homepage_elfs — 更换首页展示的精灵（最多 6 只）
  if (p === 'trainer/user/set_homepage_elfs' && m === 'POST') {
    if (!user) return [200, []];
    const ids = (body && Array.isArray(body.elf_ids)) ? body.elf_ids.map(Number) : [];
    const newShow = ids.map(id => {
      const existingShow = (user.show_elfs || []).find(e => e.elf_id === id);
      const owned = (user.elfs || []).find(e => e.elf_id === id);
      const src = existingShow || owned || { elf_id: id, adventure: false, fatigue_secs: 0, exp: 0, level: 1 };
      return {
        elf_id: id,
        adventure: !!src.adventure,
        fatigue_secs: src.fatigue_secs || 0,
        exp: src.exp || 0,
        level: src.level || 1,
        interact_status: existingShow ? (existingShow.interact_status !== false) : true,
        interact_type: existingShow ? (existingShow.interact_type || 0) : 0,
        interact_cd_secs: existingShow ? (existingShow.interact_cd_secs || 0) : 0,
      };
    });
    user.show_elfs = newShow;
    syncSessionAndSave();
    return [200, newShow];
  }

  // POST /trainer/user/answer_elf — 更换陪答精灵
  if (p === 'trainer/user/answer_elf' && m === 'POST') {
    if (user && body && body.elf_id) {
      user.answer_elf = Number(body.elf_id);
      syncSessionAndSave();
    }
    return [200, 1];
  }

  // GET /trainer/user/avatars & POST /trainer/user/avatar — 头像列表与更换
  if (p === 'trainer/user/avatars' && m === 'GET') {
    const ownedSet = new Set((user && user.elfs || []).map(e => 110000 + e.elf_id));
    ownedSet.add(111112);
    ownedSet.add(111011);
    ownedSet.add(111012);
    const allAvatars = elfRoster.length
      ? elfRoster.map(e => 110000 + e.id)
      : Array.from(ownedSet);
    const had = Array.from(ownedSet);
    const notHad = allAvatars.filter(id => !ownedSet.has(id));
    return [200, { had_avatars: had, not_has_avatars: notHad }];
  }
  if (p === 'trainer/user/avatar' && m === 'POST') {
    if (user && body && body.id) {
      user.icon = Number(body.id);
      syncSessionAndSave();
    }
    return [200, 1];
  }

  // ==================== 图鉴 / 皮肤 / 情报 ====================

  if (p === 'trainer/handbook/elf' && m === 'GET') {
    return [200, user ? (user.handbook || []) : []];
  }
  if (p === 'trainer/handbook/elf/shows' && m === 'GET') {
    const out = {};
    const ids = (user && user.handbook_show_ids) || [];
    for (const k of ids) out[k] = Number(k);
    if (user && user.elf_skins) {
      for (const k in user.elf_skins) out[k] = Number(user.elf_skins[k]);
    }
    return [200, out];
  }
  if (p === 'trainer/handbook/elf/set_show_elf' && m === 'POST') {
    if (user && body && body.new_elf_id) {
      const oldId = String(body.old_elf_id || body.new_elf_id);
      const newId = Number(body.new_elf_id);
      if (!user.elf_skins) user.elf_skins = {};
      user.elf_skins[oldId] = newId;
      user.elf_skins[String(newId)] = newId;
      if (user.handbook_show_ids.indexOf(String(newId)) < 0) {
        user.handbook_show_ids.push(String(newId));
      }
      syncSessionAndSave();
    }
    return [200, 1];
  }
  if (p.indexOf('trainer/handbook/elf/') === 0) {
    const match = p.match(/^trainer\/handbook\/elf\/(\d+)\/(.+)$/);
    if (match && user) {
      const elfId = Number(match[1]);
      const rest = match[2];
      if (!Array.isArray(user.intelligence)) user.intelligence = [];
      if (rest === 'intelligence' && m === 'GET') {
        const list = user.intelligence.filter(i => i.elf_id === elfId);
        return [200, JSON.parse(JSON.stringify(list))];
      }
      const tm = rest.match(/^(\d+)$/);
      if (tm && m === 'DELETE') {
        const type = Number(tm[1]);
        const item = user.intelligence.find(i => i.elf_id === elfId && i.type === type);
        if (item) {
          item.new_flag = false;
          syncSessionAndSave();
        }
        return [200, 1];
      }
    }
  }

  // ==================== 探险系统（全 80 关完整闭环） ====================

  if (p === 'trainer/adventure/info' && m === 'GET') {
    const adv = user ? user.adventure : null;
    return [200, adv ? JSON.parse(JSON.stringify(adv)) : { cur_checkpoint_id: 10612, adventure_list: [] }];
  }

  if (p === 'trainer/adventure/do_adventure' && m === 'POST') {
    if (!user) return [200, 1];
    const elfIds = (body && Array.isArray(body.elf_ids)) ? body.elf_ids.map(Number) : [];
    const checkpointId = Number(body && body.checkpoint_id);
    if (!elfIds.length || !checkpointId) return [400, { error: 'invalid params' }];

    // 校验精灵是否处于探险中或疲劳状态
    for (const eid of elfIds) {
      const owned = (user.elfs || []).find(e => e.elf_id === eid);
      if (owned && owned.adventure) {
        return [400, { error_code: '500060601', error_message: '精灵正在探险中' }];
      }
      if (owned && (owned.fatigue_secs || 0) > 0) {
        return [400, { error_code: '500060602', error_message: '精灵疲劳中，请先休息或解除疲劳' }];
      }
    }

    if (!user.adventure) user.adventure = { cur_checkpoint_id: 10612, adventure_list: [] };
    if (!Array.isArray(user.adventure.adventure_list)) user.adventure.adventure_list = [];
    user.adventure.adventure_list = user.adventure.adventure_list.filter(i => i.checkpoint_id !== checkpointId);

    const cp = (gameData.mapLevels && gameData.mapLevels[String(checkpointId)]) || ADVENTURE_DEFAULT_REWARD;
    user.adventure.adventure_list.push({
      checkpoint_id: checkpointId,
      elf_ids: elfIds.slice(),
      last_seconds: cp.duration || 14400,
      success: true,
      award_exp: cp.award_exp || 20,
      awards: JSON.parse(JSON.stringify(cp.awards || [])),
    });
    for (const arr of [user.elfs, user.show_elfs]) {
      if (!Array.isArray(arr)) continue;
      for (const e of arr) {
        if (elfIds.indexOf(e.elf_id) >= 0) {
          e.adventure = true;
          e.fatigue_secs = 0;
        }
      }
    }
    syncSessionAndSave();
    return [200, 1];
  }

  // POST /trainer/adventure/get_awards — 探险倒计时归零后领取结算（经验 + 奖励 + 推进关卡 + 施加官方稀有度疲劳 2/4/6h）
  if (p === 'trainer/adventure/get_awards' && m === 'POST') {
    const list = user && user.adventure && Array.isArray(user.adventure.adventure_list)
      ? user.adventure.adventure_list : [];
    const checkpointId = Number(body && body.checkpoint_id);
    const idx = list.findIndex(i => i.checkpoint_id === checkpointId);
    if (!user || idx < 0) {
      return [200, { award_exp: 0, awards: [], levelup_elfs: [] }];
    }
    const item = list[idx];
    list.splice(idx, 1);

    const awardExp = item.award_exp || 20;
    const awards = Array.isArray(item.awards) ? JSON.parse(JSON.stringify(item.awards)) : [];
    const levelupElfs = [];
    for (const eid of (item.elf_ids || [])) {
      const lu = addElfExp(user, eid, awardExp);
      levelupElfs.push(lu);
      const fatigueSecs = getAdventureFatigueSecs(eid);
      for (const arr of [user.elfs, user.show_elfs]) {
        if (!Array.isArray(arr)) continue;
        for (const e of arr) {
          if (e.elf_id === eid) {
            e.adventure = false;
            e.fatigue_secs = fatigueSecs;
          }
        }
      }
    }
    grantRewards(user, awards);

    // 推进关卡进度
    if (checkpointId >= (user.adventure.cur_checkpoint_id || 0)) {
      const allIds = Object.keys(gameData.mapLevels || {}).map(Number).sort((a, b) => a - b);
      const pos = allIds.indexOf(checkpointId);
      if (pos >= 0 && pos + 1 < allIds.length) {
        user.adventure.cur_checkpoint_id = allIds[pos + 1];
      }
    }
    syncSessionAndSave();
    return [200, { award_exp: awardExp, awards, levelup_elfs: levelupElfs }];
  }

  if (p === 'trainer/adventure/cancel' && m === 'POST') {
    const list = user && user.adventure && Array.isArray(user.adventure.adventure_list)
      ? user.adventure.adventure_list : [];
    const checkpointId = Number(body && body.checkpoint_id);
    const idx = list.findIndex(i => i.checkpoint_id === checkpointId);
    if (!user || idx < 0) return [200, { award_exp: 0, level_adventure_elfs: [] }];
    const item = list[idx];
    list.splice(idx, 1);
    const awardExp = item.success ? Math.floor((item.award_exp || 0) / 2) : 0;
    const levelAdventureElfs = [];
    for (const eid of (item.elf_ids || [])) {
      const lu = awardExp > 0 ? addElfExp(user, eid, awardExp) : addElfExp(user, eid, 0);
      levelAdventureElfs.push(lu);
      const fatigueSecs = getAdventureFatigueSecs(eid);
      for (const arr of [user.elfs, user.show_elfs]) {
        if (!Array.isArray(arr)) continue;
        for (const e of arr) {
          if (e.elf_id === eid) {
            e.adventure = false;
            e.fatigue_secs = Math.max(e.fatigue_secs || 0, fatigueSecs);
          }
        }
      }
    }
    syncSessionAndSave();
    return [200, { award_exp: awardExp, level_adventure_elfs: levelAdventureElfs }];
  }

  if (p === 'trainer/adventure/reset_fatigue' && m === 'POST') {
    if (!user) return [200, { gold: 0 }];
    const elfId = Number(body && body.elf_id);
    const cost = getResetFatigueCost(elfId);
    if ((user.gold || 0) < cost) {
      return [400, { error_code: '500060603', error_message: '源码晶石不足，无法解除疲劳' }];
    }
    user.gold = Math.max(0, (user.gold || 0) - cost);
    for (const arr of [user.elfs, user.show_elfs]) {
      if (!Array.isArray(arr)) continue;
      for (const e of arr) {
        if (e.elf_id === elfId) e.fatigue_secs = 0;
      }
    }
    syncSessionAndSave();
    return [200, { gold: user.gold, cost }];
  }

  // ==================== 源码蛋培养器（放蛋 / 加速 / 收获全闭环） ====================

  if (p === 'trainer/incubated/info' && m === 'GET') {
    if (user) sharedWallet.pullIntoUser(user, 'trainer');
    return [200, user ? (user.incubated || {}) : {}];
  }

  // POST /trainer/incubated/do — 放入源码蛋开始孵化（校验库存 > 0 且培养器空闲）
  if (p === 'trainer/incubated/do' && m === 'POST') {
    if (!user) return [200, { remain_seconds: 0 }];
    sharedWallet.pullIntoUser(user, 'trainer');
    const eggId = Number(body && body.egg_id);
    if (!eggId) return [400, { error: 'invalid egg_id' }];
    const inc = user.incubated;
    if (inc.incubated_egg_id > 0) {
      return [400, { error_code: '500060502', error_message: '培养器正在孵化中' }];
    }
    const entry = (inc.egg_list || []).find(e => e.egg_id === eggId);
    if (!entry || (entry.count || 0) <= 0) {
      return [400, { error_code: '500060503', error_message: '该源码蛋库存不足' }];
    }
    entry.count--;
    const duration = getEggHatchDuration(eggId);
    inc.incubated_egg_id = eggId;
    inc.remain_seconds = duration;
    inc.acceTimes = 0;
    inc.shared = 0;
    user.incubated_secs = duration;
    syncSessionAndSave();
    return [200, { remain_seconds: duration }];
  }

  // POST /trainer/incubated/accelerate — 花金币加速孵化（严格对齐官方弹窗：每次减 1 小时 3600s，费用 base * 2^acceTimes）
  if (p === 'trainer/incubated/accelerate' && m === 'POST') {
    if (!user || !user.incubated || !user.incubated.incubated_egg_id) {
      return [200, { remain_seconds: 0 }];
    }
    const inc = user.incubated;
    const baseCost = getEggBaseAccelCost(inc.incubated_egg_id);
    const cost = baseCost * Math.pow(2, inc.acceTimes || 0);
    if ((user.gold || 0) < cost) {
      return [400, { error_code: '500060501', error_message: '源码晶石不足，无法加速' }];
    }
    user.gold = Math.max(0, (user.gold || 0) - cost);
    inc.acceTimes = (inc.acceTimes || 0) + 1;
    // 对齐客户端提示："是否花费 X 源码晶石减少 1 小时孵化时间？"
    inc.remain_seconds = Math.max(0, (inc.remain_seconds || 0) - 3600);
    user.incubated_secs = inc.remain_seconds;
    syncSessionAndSave();
    return [200, { remain_seconds: inc.remain_seconds, gold: user.gold, acceTimes: inc.acceTimes }];
  }

  // POST /trainer/incubated/open — 收获孵出精灵（区分新精灵 NEW 与重复精灵转经验/金币，不再错误爆 NEW）
  if (p === 'trainer/incubated/open' && m === 'POST') {
    if (!user) return [200, { rewards: [], reward_elfs: [], repeat_elf: null }];
    const inc = user.incubated || {};
    const eggId = inc.incubated_egg_id || Number(body && body.egg_id) || 0;
    if (!eggId) return [200, { rewards: [], reward_elfs: [], repeat_elf: null }];

    const { fixedRewards, pickedElfId } = rollEggGasha(eggId, user);
    const elfId = inc.result_elf_id || pickedElfId;
    grantRewards(user, fixedRewards);

    // 判定是否已拥有（含直接拥有、或同进化链已进化形态）
    const ownedDirect = (user.elfs || []).find(e => e.elf_id === elfId);
    const ownedSameLine = !ownedDirect && elfId < 9000
      ? (user.elfs || []).find(e => e.elf_id < 9000 && Math.floor(e.elf_id / 10) === Math.floor(elfId / 10))
      : null;
    const targetOwned = ownedDirect || ownedSameLine;
    const inHandbook = (user.handbook || []).some(g => (g.elfs || []).some(e => e.id === elfId));

    let rewardElfs = [];
    let repeatElf = null;

    if (targetOwned || inHandbook) {
      // 重复精灵：绝不放入 reward_elfs（否则客户端必弹 NEW!），改为 repeat_elf 转经验或满级补金币（按官方 grade 1/2/3）
      const grade = getElfGrade(elfId);
      const c = gameData.config || {};
      const bonusVal = grade >= 3 ? Number(c['24'] || 300) : (grade === 2 ? Number(c['23'] || 200) : Number(c['22'] || 100));
      const maxLv = getExpTable()[getExpTable().length - 1].level;
      if (targetOwned && (targetOwned.level || 1) < maxLv) {
        const lu = addElfExp(user, targetOwned.elf_id, bonusVal);
        repeatElf = {
          repeat_elf_id: elfId,
          reward_exp: bonusVal,
          level_up: lu,
          reward_gold: 0,
        };
      } else {
        addRewardItem(user, 800, bonusVal);
        repeatElf = {
          repeat_elf_id: elfId,
          reward_exp: 0,
          reward_gold: bonusVal,
        };
      }
    } else {
      const now = grantElf(user, elfId, inc.result_group_id || 0);
      rewardElfs = [{ elf_id: elfId, get_time: now }];
    }

    inc.incubated_egg_id = 0;
    inc.remain_seconds = 0;
    inc.acceTimes = 0;
    inc.result_elf_id = 0;
    user.incubated_secs = 0;
    syncSessionAndSave();
    return [200, { rewards: fixedRewards, reward_elfs: rewardElfs, repeat_elf: repeatElf }];
  }

  // ==================== 家具系统（列表 / 展示 / 图纸 / 合成 / 摆放） ====================

  // GET /trainer/furniture — 严格对齐官服 trainer_furniture.json（仅返回 32 件可制作家具，含 drawing_id 与 need_props）
  // 状态码（与前端 STATE_OF_FURNITURE_ITEM 一致）：
  //   1=DID_NOT_CLICK(已获图纸未点击激活), 2=MAKABLE(已激活且材料足够),
  //   3=NOT_ENOUGH_MATERIAL(已激活但材料不足), 4=ALREADY_GOT_FURNITURE(已拥有), 5=DONT_GET_PAPER(未获得图纸)
  if (p === 'trainer/furniture' && m === 'GET') {
    if (!user) return [200, []];
    const owned = new Set(user.furniture_owned || []);
    const drawings = new Set(user.furniture_drawings || []);
    const unlocked = new Set(user.furniture_unlocked || []);
    const craftable = (gameData.furniture || []).filter(f => Array.isArray(f.needItems) && f.needItems.length > 0);
    const list = craftable.map(f => {
      const drawingItem = f.needItems.find(ni => ni.id >= 6000 && ni.id < 7000);
      const drawingId = drawingItem ? drawingItem.id : (f.id - 1000);
      const materialItems = f.needItems.filter(ni => !(ni.id >= 6000 && ni.id < 7000));
      const needProps = materialItems.map(ni => ({
        prop_id: ni.id,
        need_num: ni.num,
        had_num: getBlockCount(user, ni.id),
      }));
      let status = 5;
      if (owned.has(f.id)) {
        status = 4;
      } else if (drawings.has(f.id)) {
        status = 1;
      } else if (unlocked.has(f.id)) {
        const enough = needProps.every(np => np.had_num >= np.need_num);
        status = enough ? 2 : 3;
      } else {
        status = 5;
      }
      return {
        furniture_id: f.id,
        drawing_id: drawingId,
        status,
        need_props: needProps,
      };
    });
    return [200, list];
  }

  if (p === 'trainer/furniture/shows' && m === 'GET') {
    if (!user) return [200, { all_had_furniture: [], shows_furniture: [] }];
    return [200, {
      all_had_furniture: user.furniture_owned || [],
      shows_furniture: user.shows_furniture || [],
    }];
  }

  if (p === 'trainer/furniture/drawing/use' && m === 'POST') {
    if (user && body && body.id) {
      const fid = Number(body.id);
      if (!Array.isArray(user.furniture_unlocked)) user.furniture_unlocked = [];
      if (!Array.isArray(user.furniture_drawings)) user.furniture_drawings = [];
      if (user.furniture_drawings.includes(fid)) {
        user.furniture_drawings = user.furniture_drawings.filter(x => x !== fid);
        if (!user.furniture_unlocked.includes(fid) && !(user.furniture_owned || []).includes(fid)) {
          user.furniture_unlocked.push(fid);
        }
        syncSessionAndSave();
      }
    }
    return [200, 1];
  }

  if (p === 'trainer/furniture/compose' && m === 'POST') {
    if (user && body && body.id) {
      const fid = Number(body.id);
      const spec = (gameData.furniture || []).find(f => f.id === fid);
      const isOwned = (user.furniture_owned || []).includes(fid);
      const hasPaper = (user.furniture_unlocked || []).includes(fid) || (user.furniture_drawings || []).includes(fid);
      if (!spec || isOwned) return [200, 1];
      if (!hasPaper) {
        return [400, { error_code: '500060501', error_message: '未获得该家具图纸' }];
      }
      const materialItems = (spec.needItems || []).filter(ni => !(ni.id >= 6000 && ni.id < 7000));
      const enough = materialItems.every(ni => getBlockCount(user, ni.id) >= ni.num);
      if (!enough) {
        return [400, { error_code: '500060502', error_message: '合成所需积木材料不足' }];
      }
      for (const ni of materialItems) {
        addRewardItem(user, ni.id, -ni.num);
      }
      if (user.furniture_owned.indexOf(fid) < 0) user.furniture_owned.push(fid);
      user.furniture_drawings = (user.furniture_drawings || []).filter(x => x !== fid);
      user.furniture_unlocked = (user.furniture_unlocked || []).filter(x => x !== fid);
      syncSessionAndSave();
    }
    return [200, 1];
  }

  if (p === 'trainer/furniture/choose' && m === 'POST') {
    if (user && body && body.new_id) {
      const oldId = Number(body.old_id);
      const newId = Number(body.new_id);
      const idx = user.shows_furniture.findIndex(x => x === oldId || (x % 10 === newId % 10));
      if (idx >= 0) user.shows_furniture[idx] = newId;
      else user.shows_furniture.push(newId);
      syncSessionAndSave();
    }
    return [200, 1];
  }

  // ==================== 商店系统（浏览 / 解锁货架 / 购买） ====================

  if (p === 'trainer/store/items' && m === 'GET') {
    if (!user) return [200, buildDefaultStore()];
    // 根据用户当前铃铛数更新可解锁状态
    for (const shelf of (user.store.item_store.shelves || [])) {
      if (!shelf.has_unlocked) {
        shelf.enable_unlock = (user.bell_num || 0) >= (shelf.unlock_bell_num || 0);
      }
    }
    return [200, JSON.parse(JSON.stringify(user.store))];
  }

  if (p.indexOf('trainer/store/') === 0 && m === 'POST') {
    const sm = p.match(/^trainer\/store\/(\d+)\/(unlock|shopping)$/);
    if (sm && user) {
      const shelfId = Number(sm[1]);
      const action = sm[2];
      const allShelves = []
        .concat(user.store.item_store.shelves || [])
        .concat(user.store.limit_store.shelves || []);
      const shelf = allShelves.find(s => s.shelf_id === shelfId);
      if (!shelf) return [404, { error: 'shelf not found' }];

      if (action === 'unlock') {
        shelf.has_unlocked = true;
        shelf.enable_unlock = false;
        syncSessionAndSave();
        return [200, 1];
      }
      if (action === 'shopping') {
        user.gold = Math.max(0, (user.gold || 0) - (shelf.price || 0));
        shelf.has_bought = true;
        addRewardItem(user, shelf.prop_id, shelf.num || 1);
        syncSessionAndSave();
        return [200, { gold: user.gold, prop_id: shelf.prop_id, num: shelf.num || 1 }];
      }
    }
  }

  // ==================== 签到 / 邮件 / 公告 / 兑换码 ====================

  if (p === 'trainer/user/sign/week-records' && m === 'GET') {
    if (!user) return [200, { current_day_sign_status: 'HAS_SIGNED', sign_records: [] }];
    user.sign_records = normalizeSignRecords(user.sign_records);
    return [200, {
      current_day_sign_status: user.current_day_sign_status || 'NO_SIGN',
      sign_records: user.sign_records,
    }];
  }

  if (p === 'trainer/user/sign' && m === 'POST') {
    if (!user) return [200, []];
    const nextRec = (user.sign_records || []).find(r => r.sign_status === 'NO_SIGN')
      || (user.sign_records || []).find(r => r.sign_status === 'UN_SIGN');
    if (!nextRec || user.current_day_sign_status === 'HAS_SIGNED') {
      return [400, { error_code: '500061200', error_message: '今日已签到' }];
    }
    nextRec.sign_status = 'HAS_SIGNED';
    user.current_day_sign_status = 'HAS_SIGNED';
    // 解锁下一天为待签
    const nextIdx = user.sign_records.indexOf(nextRec) + 1;
    if (nextIdx < user.sign_records.length && user.sign_records[nextIdx].sign_status === 'UN_SIGN') {
      user.sign_records[nextIdx].sign_status = 'NO_SIGN';
    }
    const rewardList = nextRec.sign_rewards || nextRec.rewards || [];
    grantRewards(user, rewardList);
    syncSessionAndSave();
    sharedWallet.grantReward({ dice: 1 });
    return [200, rewardList];
  }

  // ---- 邮件系统 ----
  if (p === 'trainer/mail/info' && m === 'GET') {
    if (!user) return [200, []];
    const out = (user.mails || []).map(mail => {
      const copy = Object.assign({}, mail);
      delete copy._wallet_credited_ids;
      return copy;
    });
    return [200, out];
  }

  if (p === 'trainer/mail/active_all' && m === 'POST') {
    if (!user) return [200, []];
    const mailType = body && body.mail_type !== undefined ? Number(body.mail_type) : undefined;
    const mergedMap = new Map();
    for (const mail of (user.mails || [])) {
      if (mail.accepted === 1) continue;
      if (mailType !== undefined && mailType !== 99 && mail.mail_type !== mailType) continue;
      mail.accepted = 1;
      const credited = new Set(Array.isArray(mail._wallet_credited_ids) ? mail._wallet_credited_ids.map(Number) : []);
      for (const ri of (mail.reward_items || [])) {
        const pid = Number(ri.prop_id);
        const cnt = Math.max(1, Number(ri.num) || 1);
        if (!credited.has(pid)) {
          addRewardItem(user, pid, cnt);
        }
        mergedMap.set(pid, (mergedMap.get(pid) || 0) + cnt);
      }
      delete mail._wallet_credited_ids;
    }
    const collected = Array.from(mergedMap.entries()).map(([id, num]) => ({ id, num }));
    syncSessionAndSave();
    return [200, collected];
  }

  if (p === 'trainer/mail/del' && m === 'DELETE') {
    if (!user) return [200, 0];
    const before = (user.mails || []).length;
    user.mails = (user.mails || []).filter(mail => mail.accepted !== 1);
    const deleted = before - user.mails.length;
    syncSessionAndSave();
    return [200, deleted];
  }

  if (p.indexOf('trainer/mail/') === 0 && m === 'POST') {
    const mm = p.match(/^trainer\/mail\/(\d+)\/(\d+)\/active$/);
    if (mm && user) {
      const mailId = Number(mm[1]);
      const mail = (user.mails || []).find(x => x.id === mailId);
      if (mail && mail.accepted === 0) {
        mail.accepted = 1;
        const credited = new Set(Array.isArray(mail._wallet_credited_ids) ? mail._wallet_credited_ids.map(Number) : []);
        for (const ri of (mail.reward_items || [])) {
          if (!credited.has(Number(ri.prop_id))) {
            addRewardItem(user, ri.prop_id, ri.num);
          }
        }
        delete mail._wallet_credited_ids;
        syncSessionAndSave();
      }
      return [200, 1];
    }
  }

  // ---- 公告 ----
  if (p === 'trainer/notice' && m === 'GET') {
    return [200, []];
  }
  if (p === 'trainer/notice/read' && m === 'POST') {
    return [200, 1];
  }

  // ---- 兑换码 ----
  if (p === 'trainer/redeem' && m === 'POST') {
    if (!user) return [400, { error_code: '400', error_message: '未登录' }];
    const code = String((body && body.code) || '').trim().toUpperCase();
    const pack = REDEEM_CODES[code];
    if (!pack) {
      return [400, { error_code: '500061001', error_message: '兑换码无效（试试 CMTTER / WELCOME / EGG202 / GOLD99999）' }];
    }
    if (user.redeemed_codes.indexOf(code) >= 0) {
      return [400, { error_code: '500061002', error_message: '该兑换码已领取过' }];
    }
    user.redeemed_codes.push(code);
    grantRewards(user, pack.rewards || []);
    const rewardElfs = [];
    for (const eid of (pack.reward_elfs || [])) {
      const sameLine = findOwnedSameLineElf(user, eid);
      if (sameLine) {
        // 已有同进化链精灵则折算为经验/金币，不再塞第二只
        const maxLv = getExpTable()[getExpTable().length - 1].level;
        if ((sameLine.level || 1) < maxLv) addElfExp(user, sameLine.elf_id, 300);
        else addRewardItem(user, 800, 300);
      } else {
        const t = grantElf(user, eid);
        rewardElfs.push({ elf_id: eid, get_time: t });
      }
    }
    syncSessionAndSave();
    return [200, { rewards: pack.rewards || [], reward_elfs: rewardElfs }];
  }

  // ==================== 好友家园系统（内置 NPC 单机可串门） ====================

  if (p === 'trainer/friendships/idols' && m === 'GET') {
    const list = (user && user.friends || []).filter(f => f.follow_flag);
    return [200, { total_num: list.length, friend_list: list }];
  }
  if (p === 'trainer/friendships/fans' && m === 'GET') {
    const list = (user && user.friends || []).filter(f => f.be_followed_flag);
    return [200, { total_num: list.length, friend_list: list }];
  }
  if (p === 'trainer/friendships/search' && m === 'GET') {
    const kw = String(q.keyword || q.nick_name || '').trim();
    const all = (user && user.friends) || [];
    const list = kw ? all.filter(f => f.nick_name.indexOf(kw) >= 0 || String(f.user_id) === kw) : all;
    return [200, list];
  }
  if (p === 'trainer/friendships/home' && m === 'GET') {
    if (user) refreshFriendDailyState(user);
    const fid = Number(q.friend_id);
    const f = (user && user.friends || []).find(x => x.user_id === fid) || (user && user.friends && user.friends[0]);
    if (!f) return [200, {}];
    return [200, {
      friend_info: {
        user_id: f.user_id,
        nick_name: f.nick_name,
        avatar_url: f.avatar_url,
        bell_num: f.bell_num,
        gold: f.gold,
        fans_num: f.fans_num,
        idols_num: f.idols_num,
        follow_flag: f.follow_flag,
        all_elf_ids: f.all_elf_ids || [],
      },
      incubated_egg_id: f.incubated_egg || 0,
      accelerate_flag: !f.recently_accelerate_flag && (f.incubated_egg || 0) > 0,
      remain_seconds: f.remain_seconds || 0,
      has_easter_egg: !!f.has_easter_egg,
      show_elfs: f.show_elfs || [],
      shows_furniture: f.shows_furniture || [7011, 7012, 7013, 7014, 7015, 7016, 7017, 7018],
    }];
  }
  if (p === 'trainer/friendships/follow' && m === 'POST') {
    const uid = Number(body && body.user_id);
    const f = (user && user.friends || []).find(x => x.user_id === uid);
    if (f) {
      f.follow_flag = true;
      f.fans_num = (f.fans_num || 0) + 1;
      syncSessionAndSave();
    }
    return [200, 1];
  }
  if (p === 'trainer/friendships/unfollow' && m === 'DELETE') {
    const uid = Number((body && body.user_id) || q.user_id);
    const f = (user && user.friends || []).find(x => x.user_id === uid);
    if (f) {
      f.follow_flag = false;
      f.fans_num = Math.max(0, (f.fans_num || 1) - 1);
      syncSessionAndSave();
    }
    return [200, 1];
  }
  if (p === 'trainer/friendships/stroke' && m === 'POST') {
    if (user) refreshFriendDailyState(user);
    const fid = Number(body && body.friend_id);
    const elfId = Number(body && body.elf_id);
    const f = (user && user.friends || []).find(x => x.user_id === fid);
    const fElf = f && Array.isArray(f.show_elfs) ? f.show_elfs.find(e => e.elf_id === elfId) : null;
    if (fElf && fElf.enable_stroke === false) {
      return [400, { error_code: '500060801', error_message: '今天已经抚摸过这只好友精灵啦~' }];
    }
    if (fElf) fElf.enable_stroke = false;
    const rewards = [{ id: 5203, num: 1 }, { id: 800, num: 50 }];
    let bellInfo = { elf_id: elfId, type: 0, content: 'none', bell_num: (user && user.bell_num) || 0, repetition: false, props: [] };
    if (user) {
      grantRewards(user, rewards);
      bellInfo = rollInteractIntelligence(user, elfId, { isFriend: true });
      syncSessionAndSave();
    }
    return [200, { exp: 15, rewards, bell_info: bellInfo }];
  }
  if (p === 'trainer/friendships/accelerate' && m === 'POST') {
    const uid = Number(body && body.user_id);
    const f = (user && user.friends || []).find(x => x.user_id === uid);
    const rewards = [{ id: 800, num: 100 }];
    if (f) {
      f.recently_accelerate_flag = true;
      f.remain_seconds = Math.max(0, (f.remain_seconds || 0) - 3600);
      f.incubated_schedule = Math.min(100, (f.incubated_schedule || 50) + 20);
    }
    if (user) {
      grantRewards(user, rewards);
      syncSessionAndSave();
    }
    return [200, {
      remain_seconds: f ? f.remain_seconds : 0,
      incubated_schedule: f ? f.incubated_schedule : 100,
      rewards,
    }];
  }
  if (p === 'trainer/friendships/easter_egg_reward' && m === 'POST') {
    const uid = Number(body && body.user_id);
    const f = (user && user.friends || []).find(x => x.user_id === uid);
    if (f) f.has_easter_egg = false;
    const rewards = [{ id: 5204, num: 3 }, { id: 800, num: 150 }];
    if (user) {
      grantRewards(user, rewards);
      syncSessionAndSave();
    }
    return [200, rewards];
  }

  // ---- 图鉴画板 ----
  if (p.indexOf('trainer/painting/list/') === 0 && m === 'GET') {
    return [200, []];
  }
  if (p === 'trainer/painting/star' && m === 'POST') {
    if (user && body && body.id && user.paintings_starred.indexOf(body.id) < 0) {
      user.paintings_starred.push(body.id);
      syncSessionAndSave();
    }
    return [200, 1];
  }

  // ==================== 每日答题系统（真实经验升级 + 奖励入包） ====================

  if (p === 'trainer/answer/day/integral' && m === 'GET') {
    if (user) {
      if (sharedWallet.pullIntoUser(user, 'trainer')) syncSessionAndSave();
      refreshDailyAnswerChances(user);
    }
    const integrals = (user && Array.isArray(user.answer_integrals))
      ? JSON.parse(JSON.stringify(user.answer_integrals))
      : buildDefaultUser().answer_integrals;
    const ticketCount = (user && typeof user.answer_ticket === 'number')
      ? user.answer_ticket
      : answerState.ticket;
    return [200, {
      answer_ticket: ticketCount,
      integrals,
    }];
  }

  if (p === 'trainer/answer/day' && m === 'GET') {
    const config = questionBank.config || {};
    const answerType = Number(q.answer_type || 1);
    if (user) {
      refreshDailyAnswerChances(user);
      const tower = Array.isArray(user.answer_integrals)
        ? user.answer_integrals.find(x => x.type === answerType)
        : null;
      if (tower && tower.free_chance) {
        // 优先消耗该塔今日唯一一次免费答题机会，不扣答题券
        tower.free_chance = false;
        syncSessionAndSave();
      } else {
        const curTicket = typeof user.answer_ticket === 'number' ? user.answer_ticket : answerState.ticket;
        if (curTicket <= 0) {
          return [400, { error_code: 'NO_ANSWER_TICKET', error_message: '今日免费次数已用完且答题券不足' }];
        }
        user.answer_ticket = curTicket - 1;
        answerState.ticket = user.answer_ticket;
        syncSessionAndSave();
      }
    } else if (answerState.ticket > 0) {
      answerState.ticket--;
    }
    const n = config.questions_per_round || 5;
    answerState.answer_type = answerType;
    answerState.currentQuestions = pickRandomQuestions(n, answerState.answer_type);
    answerState.record_id = Math.floor(Math.random() * 90000000) + 10000000;
    answerState.currentIndex = 0;
    answerState.integral = 0;
    answerState.answers = [];
    answerState.expAccumulated = 0;
    return [200, {
      record_id: answerState.record_id,
      questions: answerState.currentQuestions,
    }];
  }

  if (p === 'trainer/answer/day' && m === 'POST') {
    const qid = body && body.question_id;
    const rawChoice = body && body.choice_answer;
    const choiceArr = Array.isArray(rawChoice)
      ? rawChoice
      : (rawChoice === undefined || rawChoice === null ? [] : [rawChoice]);
    const question = findQuestion(qid);
    if (!question) {
      return [200, { correct: false, integral: answerState.integral, choice_answer: choiceArr, judge_answer: 0, analysis: '<p>题目不存在</p>' }];
    }
    const rawJudge = body && body.judge_answer;
    let isCorrect = false;
    let respChoice = [];
    let respJudge = 0;
    if (question.correct_judge_id !== undefined && question.correct_judge_id !== null) {
      respJudge = Number(question.correct_judge_id);
      isCorrect = (Number(rawJudge) === respJudge);
    } else if (Array.isArray(question.correct_submit_ids) && question.correct_submit_ids.length > 0) {
      const expected = question.correct_submit_ids.map(String);
      const userArr = choiceArr.map(String);
      respChoice = question.correct_submit_ids.map(Number);
      isCorrect = userArr.length === expected.length && expected.every(id => userArr.indexOf(id) !== -1);
    } else {
      const userAnswer = Number(choiceArr[0]);
      respChoice = [question.correct_submit_id];
      isCorrect = (userAnswer === Number(question.correct_submit_id));
    }

    let expInfo;
    if (isCorrect) {
      answerState.integral += 1;
      const gain = (questionBank.config && questionBank.config.exp_per_correct) || 60;
      answerState.expAccumulated += gain;
      const answerElf = (user && user.answer_elf) || (questionBank.config && questionBank.config.answer_elf) || 1212;
      const levelUp = user ? addElfExp(user, answerElf, gain) : { elf_id: answerElf, level_before: 1, level: 1, current_exp: gain };
      // 更新对应塔的累计积分
      if (user && Array.isArray(user.answer_integrals)) {
        const tower = user.answer_integrals.find(x => x.type === answerState.answer_type);
        if (tower) {
          tower.integral += 1;
          if (tower.integral % 5 === 0) tower.reward_integral_line = tower.integral;
        }
      }
      expInfo = { exp: gain, elf_level_up: levelUp };
      syncSessionAndSave();
    }

    answerState.currentIndex++;
    answerState.answers.push({ question_id: qid, choice_answer: choiceArr, judge_answer: rawJudge, correct: isCorrect });
    return [200, Object.assign({
      correct: isCorrect,
      integral: answerState.integral,
      choice_answer: respChoice,
      judge_answer: respJudge,
      analysis: question.analysis || '',
    }, expInfo ? { exp_info: expInfo } : {})];
  }

  if (p === 'trainer/answer/day/reward' && m === 'POST') {
    const integral = answerState.integral || Number(body && body.level_integral) || 0;
    const rewards = [];
    if (integral >= 3) {
      rewards.push({ id: 5102, num: Math.min(30, integral * 2) });
      rewards.push({ id: 800, num: Math.min(1000, integral * 30) });
    } else if (integral >= 1) {
      rewards.push({ id: 5102, num: 5 });
      rewards.push({ id: 800, num: 50 });
    } else {
      rewards.push({ id: 800, num: 50 });
    }
    if (user) {
      grantRewards(user, rewards);
      const ansType = Number((body && body.answer_type) || answerState.answer_type || 1);
      const tower = (user.answer_integrals || []).find(x => x.type === ansType);
      if (tower) tower.reward_integral_line = 0;
      syncSessionAndSave();
    }
    answerState.record_id = null;
    answerState.currentQuestions = [];
    answerState.currentIndex = 0;
    answerState.integral = 0;
    answerState.answers = [];
    answerState.expAccumulated = 0;
    return [200, rewards];
  }

  // 未知 API 兜底：裸空对象
  return [200, {}];
}

// ==================== 工具 ====================

function deepMerge(target, source) {
  for (const key in source) {
    if (!Object.prototype.hasOwnProperty.call(source, key)) continue;
    if (source[key] && typeof source[key] === 'object' && !Array.isArray(source[key])) {
      if (!target[key] || typeof target[key] !== 'object') target[key] = {};
      deepMerge(target[key], source[key]);
    } else {
      target[key] = source[key];
    }
  }
}

// 启动即自动登录
login();

// ==================== 路由匹配表 ====================

const KNOWN_API_PATHS = [
  '/trainer/user/login',
  '/trainer/user/logout',
  '/trainer/user/get_info',
  '/trainer/user/redpoint',
  '/trainer/user/elfs',
  '/trainer/user/reward/info',
  '/trainer/user/reward',
  '/trainer/user/blocks',
  '/trainer/user/guide',
  '/trainer/user/idiom',
  '/trainer/user/idiom/unlock',
  '/trainer/user/lock',
  '/trainer/user/lock_set',
  '/trainer/user/advanced_elf',
  '/trainer/user/set_homepage_elfs',
  '/trainer/user/answer_elf',
  '/trainer/user/avatar',
  '/trainer/user/avatars',
  '/trainer/user/sign',
  '/trainer/user/sign/week-records',
  '/trainer/interact',
  '/trainer/task/list',
  '/trainer/adventure/info',
  '/trainer/adventure/do_adventure',
  '/trainer/adventure/get_awards',
  '/trainer/adventure/cancel',
  '/trainer/adventure/reset_fatigue',
  '/trainer/collection/info',
  '/trainer/handbook/elf',
  '/trainer/handbook/elf/shows',
  '/trainer/handbook/elf/set_show_elf',
  '/trainer/incubated/info',
  '/trainer/incubated/do',
  '/trainer/incubated/accelerate',
  '/trainer/incubated/open',
  '/trainer/furniture',
  '/trainer/furniture/shows',
  '/trainer/furniture/choose',
  '/trainer/furniture/compose',
  '/trainer/furniture/drawing/use',
  '/trainer/store/items',
  '/trainer/mail/info',
  '/trainer/mail/active_all',
  '/trainer/mail/del',
  '/trainer/notice',
  '/trainer/notice/read',
  '/trainer/redeem',
  '/trainer/elf/shows',
  '/trainer/answer/day',
  '/trainer/answer/day/integral',
  '/trainer/answer/day/reward',
  '/trainer/config',
  '/trainer/statistics',
  '/trainer/scan/upload',
  '/report/trainer',
];

const KNOWN_API_PREFIXES = [
  '/trainer/handbook/elf/',
  '/trainer/store/',
  '/trainer/mail/',
  '/trainer/friendships/',
  '/trainer/painting/',
];

module.exports = {
  handleApi,
  gameState,
  login,
  logout,
  KNOWN_API_PATHS,
  KNOWN_API_PREFIXES,
};
