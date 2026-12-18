/**
 * 双端共享钱包（源码精灵 trainer ↔ 通天塔 tob ↔ 源码大富翁 monopoly）
 *
 * 实时同步各端互通资产：
 *   - gold（源码晶石）
 *   - egg_list（源码蛋库存：含普通/稀有/传说/星光/赤星及 210–219 故宫神兽与限定专属蛋）
 *   - dice（源码大富翁投掷次数：通天塔通关/排位胜利/源码精灵日常均可累计）
 *   - nick（训练师昵称）
 *
 * 持久化至 server/shared-wallet.json（本地运行时文件，不入 git）。
 */

const fs = require('fs');
const path = require('path');
const { dataPath } = require('./data-paths');

const WALLET_PATH = dataPath('shared-wallet.json');
const DEFAULT_EGG_IDS = [201, 202, 203, 205];
const DEFAULT_DICE = 3;

function normalizeEggList(list) {
  const map = new Map();
  for (const id of DEFAULT_EGG_IDS) map.set(id, 0);
  if (Array.isArray(list)) {
    for (const it of list) {
      if (!it || !it.egg_id) continue;
      const eid = Number(it.egg_id);
      const cnt = Math.max(0, Number(it.count) || 0);
      // 基础 4 种始终保留；限定/故宫蛋 (204, 210-219 等) 数量 > 0 时保留，避免污染未拥有列表
      if (DEFAULT_EGG_IDS.includes(eid) || cnt > 0) {
        map.set(eid, cnt);
      }
    }
  }
  return Array.from(map.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([egg_id, count]) => ({ egg_id, count }));
}

function readWallet() {
  try {
    if (!fs.existsSync(WALLET_PATH)) return null;
    const raw = JSON.parse(fs.readFileSync(WALLET_PATH, 'utf8'));
    if (!raw || typeof raw !== 'object') return null;
    return {
      gold: typeof raw.gold === 'number' ? raw.gold : 0,
      nick: typeof raw.nick === 'string' ? raw.nick : '',
      egg_list: normalizeEggList(raw.egg_list),
      dice: typeof raw.dice === 'number' ? Math.max(0, raw.dice) : DEFAULT_DICE,
      pending_items: Array.isArray(raw.pending_items) ? raw.pending_items : [],
      pending_mails: Array.isArray(raw.pending_mails) ? raw.pending_mails : [],
      updatedAt: raw.updatedAt || null,
    };
  } catch (e) {
    return null;
  }
}

function writeWallet(wallet) {
  try {
    const prev = readWallet();
    const diceVal = typeof wallet.dice === 'number'
      ? Math.max(0, wallet.dice)
      : (prev ? prev.dice : DEFAULT_DICE);
    const pendingItems = Array.isArray(wallet.pending_items)
      ? wallet.pending_items
      : (prev && Array.isArray(prev.pending_items) ? prev.pending_items : []);
    const pendingMails = Array.isArray(wallet.pending_mails)
      ? wallet.pending_mails
      : (prev && Array.isArray(prev.pending_mails) ? prev.pending_mails : []);
    const out = {
      gold: Math.max(0, Number(wallet.gold) || 0),
      nick: String(wallet.nick || ''),
      egg_list: normalizeEggList(wallet.egg_list),
      dice: diceVal,
      pending_items: pendingItems,
      pending_mails: pendingMails,
      updatedAt: new Date().toISOString(),
    };
    fs.writeFileSync(WALLET_PATH, JSON.stringify(out, null, 2));
    return out;
  } catch (e) {
    console.log('[shared-wallet] 写盘失败:', e.message);
    return null;
  }
}

function extractUserEggs(user, brand) {
  if (!user) return normalizeEggList([]);
  if (brand === 'tob') {
    return normalizeEggList(user.eggs_info && user.eggs_info.had_gain_eggs);
  }
  return normalizeEggList(user.incubated && user.incubated.egg_list);
}

function applyEggsToUser(user, brand, eggList) {
  const norm = normalizeEggList(eggList);
  if (brand === 'tob') {
    if (!user.eggs_info || typeof user.eggs_info !== 'object') {
      user.eggs_info = { not_gain_eggs: [], had_gain_eggs: [] };
    }
    user.eggs_info.had_gain_eggs = norm;
  } else {
    if (!user.incubated || typeof user.incubated !== 'object') {
      user.incubated = { incubated_egg_id: 0, remain_seconds: 0, acceTimes: 0, shared: 0, egg_list: [] };
    }
    user.incubated.egg_list = norm;
  }
}

// 从共享钱包同步最新资产到当前品牌用户对象；若钱包尚未初始化则用当前用户初始化
// 返回 true 表示吸收了待入包道具（调用方可据此落盘 save.json）
function pullIntoUser(user, brand) {
  if (!user) return false;
  const w = readWallet();
  if (!w) {
    writeWallet({
      gold: user.gold || 0,
      nick: user.nick || '',
      egg_list: extractUserEggs(user, brand),
      dice: DEFAULT_DICE,
      pending_items: [],
    });
    return false;
  }
  user.gold = w.gold;
  if (w.nick) user.nick = w.nick;
  applyEggsToUser(user, brand, w.egg_list);

  // 源码大富翁产出的积木/零食/答题券/家具图纸实时同步入源码精灵背包
  let absorbed = false;
  if (brand === 'trainer' && Array.isArray(w.pending_items) && w.pending_items.length > 0) {
    if (!Array.isArray(user.blocks)) user.blocks = [];
    if (!Array.isArray(user.furniture_drawings)) user.furniture_drawings = [];
    if (!Array.isArray(user.furniture_unlocked)) user.furniture_unlocked = [];
    const ownedFurniture = new Set(user.furniture_owned || []);
    const unlockedFurniture = new Set(user.furniture_unlocked || []);
    for (const it of w.pending_items) {
      if (!it || !it.kind) continue;
      const cnt = Math.max(1, Number(it.count) || 1);
      if (it.kind === 'block' && it.id) {
        const bid = Number(it.id);
        const row = user.blocks.find(b => Number(b.block_id) === bid);
        if (row) row.num = (Number(row.num) || 0) + cnt;
        else user.blocks.push({ block_id: bid, num: cnt });
        absorbed = true;
      } else if (it.kind === 'ticket') {
        user.answer_ticket = Math.max(0, Number(user.answer_ticket) || 0) + cnt;
        absorbed = true;
      } else if (it.kind === 'drawing' && it.id) {
        let fid = Number(it.id);
        if (fid >= 6000 && fid < 7000) fid += 1000;
        if (!ownedFurniture.has(fid) && !unlockedFurniture.has(fid) && !user.furniture_drawings.includes(fid)) {
          user.furniture_drawings.push(fid);
        }
        absorbed = true;
      }
    }
    if (absorbed) {
      w.pending_items = [];
    }
  }

  // 跨端官服原版邮件队列（大富翁 mail_type=1 / 通天塔 mail_type=8）注入源码精灵邮箱，供进大厅自动弹窗领取
  if (brand === 'trainer' && Array.isArray(w.pending_mails) && w.pending_mails.length > 0) {
    if (!Array.isArray(user.mails)) user.mails = [];
    let maxId = user.mails.reduce((mx, m) => Math.max(mx, Number(m && m.id) || 0), 900000);
    const nowSec = Math.floor(Date.now() / 1000);
    for (const pm of w.pending_mails) {
      if (!pm || !Array.isArray(pm.reward_items) || pm.reward_items.length === 0) continue;
      maxId += 1;
      const mailObj = {
        id: maxId,
        mail_type: Number(pm.mail_type) || 1,
        title: String(pm.title || '定制课活动中心奖励'),
        content: String(pm.content || '恭喜你通过定制课客户端获得以下奖励，请查收~'),
        reward_items: pm.reward_items.map(ri => ({
          prop_id: Number(ri.prop_id || ri.id || 0),
          num: Math.max(1, Number(ri.num || ri.count || 1)),
        })).filter(ri => ri.prop_id > 0),
        sendtime: Number(pm.sendtime) || nowSec,
        expiretime: pm.expiretime !== undefined ? Number(pm.expiretime) : (Number(pm.mail_type) === 8 ? 7 : 10000),
        accepted: 0,
      };
      if (Array.isArray(pm.wallet_credited_ids) && pm.wallet_credited_ids.length > 0) {
        mailObj._wallet_credited_ids = pm.wallet_credited_ids.map(Number);
      }
      if (mailObj.reward_items.length > 0) {
        user.mails.unshift(mailObj);
        absorbed = true;
      }
    }
    w.pending_mails = [];
  }

  if (absorbed) {
    writeWallet(Object.assign({}, w, {
      pending_items: w.pending_items || [],
      pending_mails: w.pending_mails || [],
    }));
  }
  return absorbed;
}

// 将当前品牌用户的最新资产推送到共享钱包
function pushFromUser(user, brand) {
  if (!user) return;
  const prev = readWallet();
  writeWallet({
    gold: user.gold || 0,
    nick: user.nick || '',
    egg_list: extractUserEggs(user, brand),
    dice: prev ? prev.dice : DEFAULT_DICE,
    pending_items: prev && Array.isArray(prev.pending_items) ? prev.pending_items : [],
    pending_mails: prev && Array.isArray(prev.pending_mails) ? prev.pending_mails : [],
  });
}

// 投递一封跨端官服原版邮件（mail_type=1 定制课/大富翁，mail_type=8 通天塔）
function enqueueMail({ mail_type = 1, title, content, expiretime, reward_items = [], wallet_credited_ids = [] } = {}) {
  const cleanItems = (Array.isArray(reward_items) ? reward_items : [])
    .map(ri => ({
      prop_id: Number(ri.prop_id || ri.id || 0),
      num: Math.max(1, Number(ri.num || ri.count || 1)),
    }))
    .filter(ri => ri.prop_id > 0);
  if (cleanItems.length === 0) return readWallet();

  const cur = readWallet() || {
    gold: 2000,
    nick: '彪悍勇猛白日海',
    egg_list: normalizeEggList([]),
    dice: DEFAULT_DICE,
    pending_items: [],
    pending_mails: [],
  };
  const nextMails = Array.isArray(cur.pending_mails) ? cur.pending_mails.slice() : [];
  nextMails.push({
    mail_type: Number(mail_type) || 1,
    title: title || (Number(mail_type) === 8 ? '通天塔奖励' : '定制课活动中心奖励'),
    content: content || (Number(mail_type) === 8
      ? '训练师真厉害！这是你在通天塔答题获得的奖励，请收下~'
      : '恭喜你通过定制课客户端获得以下奖励，请查收~'),
    expiretime: expiretime !== undefined ? Number(expiretime) : (Number(mail_type) === 8 ? 7 : 10000),
    sendtime: Math.floor(Date.now() / 1000),
    reward_items: cleanItems,
    wallet_credited_ids: Array.isArray(wallet_credited_ids) ? wallet_credited_ids.map(Number) : [],
  });
  return writeWallet(Object.assign({}, cur, { pending_mails: nextMails }));
}

// 跨端原子增量发奖（供大富翁、通天塔排位/过关、源码精灵日常直接调用）
function grantReward({ gold = 0, eggs = [], dice = 0, items = [] } = {}) {
  const cur = readWallet() || {
    gold: 2000,
    nick: '彪悍勇猛白日海',
    egg_list: normalizeEggList([]),
    dice: DEFAULT_DICE,
    pending_items: [],
  };
  const map = new Map();
  for (const row of normalizeEggList(cur.egg_list)) {
    map.set(row.egg_id, row.count);
  }
  if (Array.isArray(eggs)) {
    for (const item of eggs) {
      if (!item || !item.egg_id) continue;
      const eid = Number(item.egg_id);
      const delta = Number(item.count || item.num || 1);
      map.set(eid, Math.max(0, (map.get(eid) || 0) + delta));
    }
  }
  const nextPending = Array.isArray(cur.pending_items) ? cur.pending_items.slice() : [];
  if (Array.isArray(items)) {
    for (const it of items) {
      if (!it || !it.kind) continue;
      nextPending.push({
        kind: String(it.kind),
        id: Number(it.id || 0),
        count: Math.max(1, Number(it.count || 1)),
      });
    }
  }
  const nextEggs = Array.from(map.entries()).map(([egg_id, count]) => ({ egg_id, count }));
  return writeWallet({
    gold: Math.max(0, (cur.gold || 0) + Number(gold || 0)),
    nick: cur.nick || '',
    egg_list: nextEggs,
    dice: Math.max(0, (cur.dice || 0) + Number(dice || 0)),
    pending_items: nextPending,
  });
}

function consumeDice(n = 1) {
  const cur = readWallet() || {
    gold: 2000,
    nick: '彪悍勇猛白日海',
    egg_list: normalizeEggList([]),
    dice: DEFAULT_DICE,
    pending_items: [],
  };
  if (cur.dice < n) return { ok: false, dice: cur.dice };
  const next = writeWallet(Object.assign({}, cur, { dice: cur.dice - n }));
  return { ok: true, dice: next ? next.dice : cur.dice - n };
}

function resetWallet(user, brand) {
  if (user) {
    writeWallet({
      gold: user.gold || 0,
      nick: user.nick || '',
      egg_list: extractUserEggs(user, brand),
      dice: DEFAULT_DICE,
      pending_items: [],
      pending_mails: [],
    });
  } else if (fs.existsSync(WALLET_PATH)) {
    try { fs.unlinkSync(WALLET_PATH); } catch (e) {}
  }
}

module.exports = {
  WALLET_PATH,
  DEFAULT_DICE,
  readWallet,
  writeWallet,
  pullIntoUser,
  pushFromUser,
  grantReward,
  enqueueMail,
  consumeDice,
  resetWallet,
  normalizeEggList,
};
