/**
 * 双端共享钱包（源码精灵 trainer ↔ 通天塔 tob）
 *
 * 实时同步两端互通资产：
 *   - gold（源码晶石）
 *   - egg_list（源码蛋库存：trainer 的 incubated.egg_list ↔ tob 的 eggs_info.had_gain_eggs）
 *   - nick（训练师昵称）
 *
 * 持久化至 server/shared-wallet.json（本地运行时文件，不入 git）。
 */

const fs = require('fs');
const path = require('path');

const WALLET_PATH = path.join(__dirname, 'shared-wallet.json');
const DEFAULT_EGG_IDS = [201, 202, 203, 205];

function normalizeEggList(list) {
  const map = new Map();
  for (const id of DEFAULT_EGG_IDS) map.set(id, 0);
  if (Array.isArray(list)) {
    for (const it of list) {
      if (!it || !it.egg_id) continue;
      map.set(Number(it.egg_id), Math.max(0, Number(it.count) || 0));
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
      updatedAt: raw.updatedAt || null,
    };
  } catch (e) {
    return null;
  }
}

function writeWallet(wallet) {
  try {
    const out = {
      gold: Math.max(0, Number(wallet.gold) || 0),
      nick: String(wallet.nick || ''),
      egg_list: normalizeEggList(wallet.egg_list),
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
function pullIntoUser(user, brand) {
  if (!user) return;
  const w = readWallet();
  if (!w) {
    writeWallet({
      gold: user.gold || 0,
      nick: user.nick || '',
      egg_list: extractUserEggs(user, brand),
    });
    return;
  }
  user.gold = w.gold;
  if (w.nick) user.nick = w.nick;
  applyEggsToUser(user, brand, w.egg_list);
}

// 将当前品牌用户的最新资产推送到共享钱包
function pushFromUser(user, brand) {
  if (!user) return;
  writeWallet({
    gold: user.gold || 0,
    nick: user.nick || '',
    egg_list: extractUserEggs(user, brand),
  });
}

function resetWallet(user, brand) {
  if (user) {
    pushFromUser(user, brand);
  } else if (fs.existsSync(WALLET_PATH)) {
    try { fs.unlinkSync(WALLET_PATH); } catch (e) {}
  }
}

module.exports = {
  WALLET_PATH,
  readWallet,
  pullIntoUser,
  pushFromUser,
  resetWallet,
  normalizeEggList,
};
