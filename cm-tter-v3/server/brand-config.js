/**
 * 品牌配置加载器
 *
 * 集中管理多品牌（trainer / tob / ...）的入口 URL、静态资源域名映射、
 * 缓存目录、规则目录、私服模块等。所有品牌配置写在 brands.json 中。
 *
 * 切换品牌时：
 *   1. 调用 setCurrentBrand(id) 持久化到 brands.json
 *   2. server/index.js delete require.cache[...] 重新加载对应 game-server 模块
 *   3. 重新读取对应 rules 目录
 *   4. 主进程关闭当前游戏窗口，让用户重新打开
 */

const fs = require('fs');
const path = require('path');

const BRANDS_FILE = path.join(__dirname, 'brands.json');

let _cache = null;

function loadBrands() {
  try {
    const raw = fs.readFileSync(BRANDS_FILE, 'utf8');
    _cache = JSON.parse(raw);
    return _cache;
  } catch (e) {
    console.error('[brand-config] 加载 brands.json 失败:', e.message);
    _cache = { current: 'trainer', brands: {} };
    return _cache;
  }
}

function saveBrands(data) {
  fs.writeFileSync(BRANDS_FILE, JSON.stringify(data, null, 2));
  _cache = data;
}

function getBrands() {
  if (!_cache) loadBrands();
  return _cache;
}

function getCurrentBrandId() {
  if (!_cache) loadBrands();
  return _cache.current;
}

function getCurrentBrand() {
  if (!_cache) loadBrands();
  const id = _cache.current;
  const brand = _cache.brands && _cache.brands[id];
  if (!brand) {
    console.error(`[brand-config] 当前品牌 "${id}" 不存在于 brands.json`);
    return null;
  }
  return Object.assign({ id }, brand);
}

function getBrandById(id) {
  if (!_cache) loadBrands();
  const brand = _cache.brands && _cache.brands[id];
  return brand ? Object.assign({ id }, brand) : null;
}

function listBrands() {
  if (!_cache) loadBrands();
  const out = [];
  for (const id of Object.keys(_cache.brands || {})) {
    const b = _cache.brands[id];
    out.push({
      id,
      name: b.name,
      logo: b.logo,
      version: b.version,
      entryUrl: b.entryUrl,
      hasPrivateServer: !!b.hasPrivateServer,
    });
  }
  return out;
}

function setCurrentBrand(id) {
  if (!_cache) loadBrands();
  if (!_cache.brands || !_cache.brands[id]) {
    return { ok: false, error: `品牌 "${id}" 不存在` };
  }
  _cache.current = id;
  saveBrands(_cache);
  console.log(`[brand-config] 当前品牌已切换为: ${id}`);
  return { ok: true, brand: getBrandById(id) };
}

// 启动时加载一次
loadBrands();

module.exports = {
  loadBrands,
  getBrands,
  getCurrentBrandId,
  getCurrentBrand,
  getBrandById,
  listBrands,
  setCurrentBrand,
  BRANDS_FILE,
};
