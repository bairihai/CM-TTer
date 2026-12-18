/**
 * cm-tter-v3 本地 HTTP 服务器（带自动抓取缓存）
 *
 * 请求处理流程:
 *
 *   1. 控制面板路由 /__panel /__status /__reload /__cache_clear /__cache_stats
 *   2. 解析 /p/<原URL encoded> → 得到 origUrl
 *   3. 查找本地缓存 cache/ → 命中 → 直接返回（不再连网）
 *   4. 匹配 API mock → 命中 → 返回 mock 响应
 *   5. 查找本地静态文件 → 命中 → 流式返回
 *   6. 都没命中 → 透明代理到真实服务器 → 成功后保存到 cache/ 下次离线可用
 *
 * 缓存策略:
 *   - 响应体保存到 cache/<host>/<path>.cache
 *   - 响应头保存到 cache/<host>/<path>.headers.json
 *   - 仅缓存状态码 200 的响应
 *   - 面板可随时清空缓存
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const url = require('url');
const crypto = require('crypto');

const brandConfig = require('./brand-config');
const staticRouter = require('./static-router');
const proxy = require('./proxy');
const recorder = require('./recorder');
const monopolyServer = require('./monopoly-server');
const monopolyIcons = require('./monopoly-icons');
const { bundlePath, dataPath } = require('./data-paths');

// 当前品牌（启动时从 brands.json 读取，运行时可切换）
let currentBrand = brandConfig.getCurrentBrand();
if (!currentBrand) {
  // brands.json 损坏时降级到 trainer
  currentBrand = {
    id: 'trainer',
    name: '源码精灵',
    logo: '🎮',
    entryUrl: 'https://trainer-pc.codemao.cn/',
    windowTitle: { direct: '源码精灵 - 官方版', offline: '源码精灵 - 私服' },
    staticHosts: { 'trainer-pc.codemao.cn': { res: 'https://static-games.codemao.cn/trainer/pc/res' } },
    rulesDir: 'rules',
    cacheDir: 'cache',
    gameServerModule: 'game-server.js',
    hasPrivateServer: true,
  };
}

// ---------------- 缓存层 ----------------
// 按品牌切换目录（trainer 用 cache/，tob 用 cache-tob/）
let CACHE_DIR = dataPath(currentBrand.cacheDir);
if (!fs.existsSync(CACHE_DIR)) fs.mkdirSync(CACHE_DIR, { recursive: true });

// 当前品牌对应的 game-server 模块（按品牌动态加载）
// trainer 用 game-server.js，tob 用 game-server-tob.js
let gameServer = loadGameServer(currentBrand);

function loadGameServer(brand) {
  const modulePath = path.join(__dirname, brand.gameServerModule);
  const resolved = require.resolve(modulePath);
  delete require.cache[resolved];
  return require(modulePath);
}

// 切换品牌：重新加载缓存目录、规则路径、game-server 模块、static-router 配置
function switchBrand(id) {
  const result = brandConfig.setCurrentBrand(id);
  if (!result.ok) return result;
  currentBrand = brandConfig.getCurrentBrand();
  CACHE_DIR = dataPath(currentBrand.cacheDir);
  if (!fs.existsSync(CACHE_DIR)) fs.mkdirSync(CACHE_DIR, { recursive: true });
  gameServer = loadGameServer(currentBrand);
  if (typeof staticRouter.setBrandConfig === 'function') {
    staticRouter.setBrandConfig(currentBrand);
  }
  loadRules();
  console.log(`[server] 已切换到品牌: ${currentBrand.name} (${currentBrand.id})`);
  return { ok: true, brand: currentBrand };
}

// 游戏内无缝跨端跳转感知：
//   - 在源码精灵内点「通天塔」会 window.location.replace('https://tob.codemao.cn/')
//   - 在通天塔内点「源码精灵」会 window.location.replace('https://trainer-pc.codemao.cn/?source=babel')
// 仅在命中另一品牌主入口文档时自动无缝切换后端（含缓存目录/规则/私服与共享钱包），无需手动切面板
function maybeAutoSwitchBrand(origUrl) {
  try {
    const u = url.parse(origUrl);
    const host = (u.hostname || '').toLowerCase();
    const pn = (u.pathname || '/').toLowerCase();
    const isEntryDoc = (pn === '/' || pn === '' || pn === '/index.html' || pn === '/tower' || pn === '/tower/');
    if (!isEntryDoc) return;
    let targetBrand = null;
    if (host === 'tob.codemao.cn') targetBrand = 'tob';
    else if (host === 'trainer-pc.codemao.cn') targetBrand = 'trainer';
    if (targetBrand && currentBrand.id !== targetBrand) {
      console.log(`[server] 检测到游戏内跨端跳转 (${origUrl})，自动切换品牌: ${currentBrand.id} → ${targetBrand}`);
      switchBrand(targetBrand);
    }
  } catch (e) {}
}

// 启动时把品牌配置传给 static-router（用于域名重写规则参数化）
if (typeof staticRouter.setBrandConfig === 'function') {
  staticRouter.setBrandConfig(currentBrand);
}

// 一个 URL -> 两个文件
//   <cacheKey>.cache       => 原始响应体 (二进制)
//   <cacheKey>.headers.json => { statusCode, contentType, headers }
function urlToCacheKey(u) {
  const parsed = url.parse(u);
  const host = (parsed.hostname || 'unknown').replace(/[^a-z0-9._-]/gi, '_');
  // path 可能包含特殊字符，用 hash 保持唯一且短
  const pathHash = crypto.createHash('sha1').update(parsed.path || '/').digest('hex').substring(0, 16);
  // 保留一层可读路径名，便于人工排查
  const pathFirst = (parsed.pathname || '/').split('/').filter(Boolean)[0] || 'root';
  return `${host}/${pathFirst}_${pathHash}`;
}

function cachePathForKey(cacheKey) {
  return path.join(CACHE_DIR, cacheKey);
}

function cacheGet(u) {
  try {
    const key = urlToCacheKey(u);
    const base = cachePathForKey(key);
    const bodyFile = base + '.cache';
    const headersFile = base + '.headers.json';
    if (!fs.existsSync(bodyFile) || !fs.existsSync(headersFile)) return null;
    const meta = JSON.parse(fs.readFileSync(headersFile, 'utf8'));
    const body = fs.readFileSync(bodyFile);
    return { headers: meta.headers, body, contentType: meta.contentType, statusCode: meta.statusCode };
  } catch (e) {
    console.log('[cache] 读取失败:', u, e.message);
    return null;
  }
}

function cacheSet(u, statusCode, headers, body) {
  try {
    const key = urlToCacheKey(u);
    const base = cachePathForKey(key);
    const parent = path.dirname(base);
    if (!fs.existsSync(parent)) fs.mkdirSync(parent, { recursive: true });
    // 响应头：只存 Content-Type 相关和 CORS 必要头
    const savedHeaders = {};
    for (const k in headers) {
      if (!headers.hasOwnProperty(k)) continue;
      const kl = k.toLowerCase();
      if (kl === 'content-type' || kl === 'cache-control' ||
          kl.indexOf('access-control') === 0) {
        savedHeaders[k] = headers[k];
      }
    }
    const meta = {
      url: u,
      statusCode,
      contentType: (headers['content-type'] || headers['Content-Type'] || '').split(';')[0].trim(),
      headers: savedHeaders,
      savedAt: new Date().toISOString(),
    };
    fs.writeFileSync(base + '.headers.json', JSON.stringify(meta, null, 2));
    fs.writeFileSync(base + '.cache', body);
    return true;
  } catch (e) {
    console.log('[cache] 写入失败:', u, e.message);
    return false;
  }
}

function cacheClear() {
  let count = 0;
  function walk(dir) {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else {
        try { fs.unlinkSync(full); count++; } catch (e) {}
      }
    }
  }
  walk(CACHE_DIR);
  return count;
}

function cacheStats() {
  let totalFiles = 0;
  let totalBytes = 0;
  function walk(dir) {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.name.endsWith('.cache')) {
        totalFiles++;
        try { totalBytes += fs.statSync(full).size; } catch (e) {}
      }
    }
  }
  walk(CACHE_DIR);
  return { files: totalFiles, bytes: totalBytes };
}

// ----- HTML 注入脚本（作为 preload 的补充，处理 WebGL 图片跨源） -----
// 注意：虚拟时间由 preload.js 在页面脚本执行前替换，这里不再处理时间
// channelPrefix: '/p/'（私服）或 '/d/'（直连代理），用于 wood 地址改写
function patchScript(proxyBase) {
  // WebGL 图片：设置 crossOrigin 避免跨源污染
  try {
    var _imgSetSrc = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src');
    if (_imgSetSrc && _imgSetSrc.set) {
      Object.defineProperty(HTMLImageElement.prototype, 'src', {
        get: _imgSetSrc.get,
        set: function(val) {
          if (val && typeof val === 'string' && val.indexOf('http') === 0) {
            try { this.crossOrigin = 'anonymous'; } catch (e) {}
          }
          return _imgSetSrc.set.call(this, val);
        },
        configurable: true,
      });
    }
    var _createElement = document.createElement.bind(document);
    document.createElement = function(tagName) {
      var el = _createElement(tagName);
      if (tagName && tagName.toLowerCase && tagName.toLowerCase() === 'img') {
        try { el.crossOrigin = 'anonymous'; } catch (e) {}
      }
      return el;
    };
  } catch (e) {}
}

// 辅助：将 patchScript 注入到 HTML body 中
// 注入点优先级: <head ...> 后立即插入 > <body ...> 前 > 文档开头
// 同时改写 FRONT_CONFIG 里的 wood 编辑器地址为本地代理地址：
//   游戏用 iframe 加载 wood 编辑器，并用 Config.cfg.wood 作为 postMessage 的
//   targetOrigin。代理模式下 iframe 实际运行在本地 origin，若 wood 仍是远程地址，
//   postMessage 会因 target origin 不匹配被浏览器同步抛异常（通天塔操作题的
//   set_wood_in_tower / get_cache_file 等指令全部发不出去，编辑器无法作答）。
//   改写后 iframe src 与 postMessage target 一致，通信恢复。
function injectPatchScript(rawBodyBuf, proxyBase, channelPrefix) {
  var html = rawBodyBuf.toString('utf8');
  var prefix = channelPrefix || '/p/';
  html = html.replace(/("wood"\s*:\s*")((?:https?:)?\/\/[^"]+)(")/g, function (m, pre, woodUrl, post) {
    try {
      var abs = woodUrl.indexOf('//') === 0 ? 'https:' + woodUrl : woodUrl;
      return pre + proxyBase + prefix + encodeURIComponent(abs) + post;
    } catch (e) {
      return m;
    }
  });
  var scriptCode = patchScript.toString();
  var injectHtml = '<script>try{(' + scriptCode + ')(' + JSON.stringify(proxyBase) + ');}catch(e){console.error("patchScript failed:",e);}<\/script>';

  var finalHtml = html;
  var headMatch = finalHtml.match(/<head[^>]*>/i);
  if (headMatch && headMatch.length > 0) {
    finalHtml = finalHtml.replace(headMatch[0], headMatch[0] + injectHtml);
  } else {
    var bodyMatch = finalHtml.match(/<body[^>]*>/i);
    if (bodyMatch && bodyMatch.length > 0) {
      finalHtml = finalHtml.replace(bodyMatch[0], injectHtml + bodyMatch[0]);
    } else {
      finalHtml = injectHtml + finalHtml;
    }
  }
  return Buffer.from(finalHtml, 'utf8');
}

// ----- 私服 API 路径精确匹配 -----
// 只有精确匹配 game-server.KNOWN_API_PATHS 中的路径才走本地游戏服务器
// 其他 /trainer/...、/static/... 等一律当作静态资源/代理处理，避免把图片/CSS/JS 当成 API
function isGameApiRequest(origUrl) {
  try {
    const parsed = url.parse(origUrl);
    const pathname = parsed.pathname || '';
    // 去掉末尾的 / 以便精确匹配
    const normPath = pathname.length > 1 ? pathname.replace(/\/$/, '') : pathname;
    for (const p of gameServer.KNOWN_API_PATHS) {
      if (normPath === p) return p.substring(1); // 返回 "trainer/user/get_info"
    }
    // 动态前缀路由（如图鉴情报 /trainer/handbook/elf/<id>/intelligence），
    // 精确匹配优先，前缀其次
    for (const p of (gameServer.KNOWN_API_PREFIXES || [])) {
      if (normPath.startsWith(p)) return normPath.substring(1);
    }
  } catch (e) {}
  return null;
}

// ----- API mock 规则（轻量实现，避免多文件依赖） -----
// 按品牌读取 rules 目录：trainer 用 rules/，tob 用 rules-tob/
let RULES_PATH = bundlePath(currentBrand.rulesDir, 'api-rules.json');
let _rules = [];

function loadRules() {
  // 优先读取用户数据目录中录制生成的规则，否则回退内置只读规则
  const userRulesPath = dataPath(currentBrand.rulesDir, 'api-rules.json');
  const bundleRulesPath = bundlePath(currentBrand.rulesDir, 'api-rules.json');
  RULES_PATH = fs.existsSync(userRulesPath) ? userRulesPath : bundleRulesPath;
  try {
    const raw = JSON.parse(fs.readFileSync(RULES_PATH, 'utf8'));
    _rules = Array.isArray(raw) ? raw : [];
    // 按 URL 长度降序排序：更长的 URL（更精确）优先匹配
    // 修复 bug：/config 规则会子串匹配 /tob/website/configs，导致返回错误响应
    // 排序后 /tob/website/configs（长 19）排在 /config（长 7）之前，先匹配
    _rules.sort((a, b) => {
      const ua = (a.match && a.match.url) || '';
      const ub = (b.match && b.match.url) || '';
      return ub.length - ua.length;
    });
    console.log(`[server] mock rules loaded: ${_rules.length} (from ${currentBrand.rulesDir}/)`);
  } catch (e) {
    _rules = [];
    console.log(`[server] mock rules load failed: ${e.message}`);
  }
}

function matchRule(origUrl, method) {
  const m = (method || 'GET').toUpperCase();
  const parsed = url.parse(origUrl);
  const pathname = (parsed.pathname || '').replace(/\/$/, '');
  let autoMatch = null;
  let manualMatch = null;
  for (const rule of _rules) {
    if (rule.enabled === false) continue;
    const ruleMethod = ((rule.match && rule.match.method) || 'GET').toUpperCase();
    if (ruleMethod !== m) continue;
    const ruleUrl = (rule.match && rule.match.url) || '';
    if (!ruleUrl) continue;
    let isMatch = false;
    if (ruleUrl.startsWith('^')) {
      try {
        isMatch = new RegExp(ruleUrl).test(origUrl);
      } catch (e) { /* 正则写错就跳过 */ }
    } else if (origUrl.indexOf(ruleUrl) !== -1 || pathname === ruleUrl) {
      isMatch = true;
    }
    if (isMatch) {
      if (rule.id && rule.id.indexOf('auto_') === 0) {
        if (!autoMatch) autoMatch = rule;
      } else {
        if (!manualMatch) manualMatch = rule;
      }
    }
  }
  return autoMatch || manualMatch;
}

function buildRuleResponse(rule) {
  const status = rule.status || 200;
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  };
  if (rule.headers) Object.assign(headers, rule.headers);
  let body = '';
  if (rule.body !== undefined && rule.body !== null) {
    body = typeof rule.body === 'string' ? rule.body : JSON.stringify(rule.body);
  }
  return { status, headers, body };
}

// ----- CORS -----
function applyCors(req, headers) {
  // 如果原响应已经有 CORS 头（真实服务器返回的），就不添加，避免浏览器看到重复头
  const alreadyHasOrigin = Object.keys(headers || {}).some(k =>
    k.toLowerCase() === 'access-control-allow-origin'
  );
  if (alreadyHasOrigin) return headers;
  const origin = req.headers && req.headers.origin;
  if (origin) {
    headers['Access-Control-Allow-Origin'] = origin;
    headers['Access-Control-Allow-Credentials'] = 'true';
    headers['Access-Control-Allow-Methods'] = 'GET, POST, OPTIONS, PUT, DELETE, PATCH';
    headers['Access-Control-Allow-Headers'] = 'Content-Type, Authorization, Cookie, endpoint, x-cm-trainer, Accept, Origin, User-Agent, Referer, X-Requested-With, *';
    headers['Access-Control-Expose-Headers'] = '*';
    headers['Access-Control-Max-Age'] = '86400';
    headers['Vary'] = 'Origin';
  } else {
    headers['Access-Control-Allow-Origin'] = '*';
  }
  return headers;
}

// ----- 读请求 body -----
function readBody(req, cb) {
  const chunks = [];
  let total = 0;
  const MAX_BODY = 4 * 1024 * 1024; // 4MB，够用
  req.on('data', (chunk) => {
    total += chunk.length;
    if (total > MAX_BODY) {
      req.destroy();
      return cb(new Error('body too large'));
    }
    chunks.push(chunk);
  });
  req.on('end', () => {
    cb(null, Buffer.concat(chunks));
  });
  req.on('error', (err) => cb(err));
}

// 获取当前品牌入口 URL 的 origin（如 'https://trainer-pc.codemao.cn'、'https://tob.codemao.cn'）
// 用于把游戏页面里的相对路径补全为绝对路径
function getBrandOrigin() {
  try {
    const u = new URL(currentBrand.entryUrl);
    return u.origin;
  } catch (e) {
    return 'https://trainer-pc.codemao.cn';
  }
}

// 从 Referer 提取嵌入式 iframe 的真实 origin（如 /p/https%3A%2F%2Fwood.codemao.cn%2F → https://wood.codemao.cn）
function getOriginFromReferer(referer) {
  if (!referer) return null;
  try {
    const rp = url.parse(referer).pathname || '';
    const prefix = rp.startsWith('/p/') ? '/p/' : (rp.startsWith('/d/') ? '/d/' : null);
    if (!prefix) return null;
    let inner = rp.substring(3);
    try { inner = decodeURIComponent(inner); } catch (e) {}
    if (inner.startsWith('http://') || inner.startsWith('https://')) {
      const u = url.parse(inner);
      if (u.protocol && u.host) return `${u.protocol}//${u.host}`;
    }
  } catch (e) {}
  return null;
}

// ----- 解析 /p/<原URL encoded>（私服通道） -----
function decodeProxyPath(reqUrl, referer) {
  // 正常情况: /p/https%3A%2F%2Fstatic-games.codemao.cn%2F...（encode 过）
  // 或 /p/https://static-games.codemao.cn/...（encode 不完全）
  // 特殊情况: /p/client_config.json 等相对路径，优先归属 Referer 所在 iframe 的真实 origin（如 wood.codemao.cn）
  const parsed = url.parse(reqUrl);
  const p = parsed.pathname || '/';
  if (!p.startsWith('/p/')) return null;
  let rest = p.substring(3); // 去掉 /p/
  try { rest = decodeURIComponent(rest); } catch (e) {}
  if (parsed.search) rest += parsed.search;
  // 相对路径（没有协议）→ 优先按 Referer 真实 origin 补全，兜底当前品牌 origin
  if (!rest.startsWith('http://') && !rest.startsWith('https://')) {
    if (!rest.startsWith('/')) rest = '/' + rest;
    const baseOrigin = rest === '/client_config.json'
      ? 'https://wood.codemao.cn'
      : (getOriginFromReferer(referer) || getBrandOrigin());
    rest = baseOrigin + rest;
  }
  return rest;
}

// ----- 解析 /d/<原URL encoded>（直连通道） -----
// 与 decodeProxyPath 类似，但解析 /d/ 前缀
// 直连通道只做 CORS + 透明代理 + 录制，不做 mock/catch-all/game-server
function decodeDirectPath(reqUrl, referer) {
  const parsed = url.parse(reqUrl);
  const p = parsed.pathname || '/';
  if (!p.startsWith('/d/')) return null;
  let rest = p.substring(3); // 去掉 /d/
  try { rest = decodeURIComponent(rest); } catch (e) {}
  if (parsed.search) rest += parsed.search;
  // 相对路径（没有协议）→ 优先按 Referer 真实 origin 补全
  if (!rest.startsWith('http://') && !rest.startsWith('https://')) {
    if (!rest.startsWith('/')) rest = '/' + rest;
    const baseOrigin = rest === '/client_config.json'
      ? 'https://wood.codemao.cn'
      : (getOriginFromReferer(referer) || getBrandOrigin());
    rest = baseOrigin + rest;
  }
  return rest;
}

// ----- 日志（内存，控制面板可查） -----
const reqLog = [];
const MAX_REQ_LOG = 200;
function pushReqLog(entry) {
  reqLog.push(entry);
  if (reqLog.length > MAX_REQ_LOG) reqLog.shift();
}

// ----- HTTP 服务器 -----

function createServer() {
  loadRules();

  // 本地服务器地址（注入到 HTML 中供 patch script 使用）
  const serverHost = process.env.LOCAL_HOST || '127.0.0.1';
  const serverPort = process.env.LOCAL_PORT || 28553;
  const proxyBase = `http://${serverHost}:${serverPort}`;

  const server = http.createServer((req, res) => {
    const parsed = url.parse(req.url, true);
    const pathname = parsed.pathname || '/';
    console.log('[req]', req.method, pathname.substring(0, 120));

    // CORS 预检
    if (req.method === 'OPTIONS') {
      const corsHeaders = {};
      applyCors(req, corsHeaders);
      // 关键：回显客户端请求的所有头，解决 x-captcha-ticket 等自定义头被拒
      // （CORS 规范：Allow-Credentials: true 时，Allow-Headers 的 * 无效，必须明确列出）
      const reqHeaders = req.headers['access-control-request-headers'];
      if (reqHeaders) {
        corsHeaders['Access-Control-Allow-Headers'] = reqHeaders;
      }
      res.writeHead(204, corsHeaders);
      return res.end();
    }

    // --- 控制面板路由 ---
    if (pathname === '/__panel' || pathname === '/__panel/') {
      try {
        const html = fs.readFileSync(path.join(__dirname, '..', 'panel.html'), 'utf8');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(html);
      } catch (e) {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('panel.html not found: ' + e.message);
      }
    }

    // 私服独立运行面板（纯 HTTP，不依赖 Electron）
    if (pathname === '/__private_panel' || pathname === '/__private_panel/') {
      try {
        const html = fs.readFileSync(path.join(__dirname, 'private-panel.html'), 'utf8');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(html);
      } catch (e) {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('private-panel.html not found: ' + e.message);
      }
    }

    // 源码大富翁 · 故宫神兽典藏版（内嵌独立可玩页面，实时同步共享钱包）
    if (pathname === '/__monopoly' || pathname === '/__monopoly/') {
      try {
        const html = fs.readFileSync(path.join(__dirname, 'monopoly.html'), 'utf8');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(html);
      } catch (e) {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('monopoly.html not found: ' + e.message);
      }
    }

    // 源码大富翁棋盘格官方原版道具图（从官服图集按 SpriteFrame 精确裁剪并落盘缓存；离线或未知 ID 自动降级 SVG）
    if (pathname.startsWith('/__monopoly_icon/')) {
      const mPng = pathname.match(/^\/__monopoly_icon\/(\d+)\.png$/);
      if (mPng) {
        const itemId = Number(mPng[1]);
        monopolyIcons.getOfficialIconPng(itemId).then((pngBuf) => {
          if (pngBuf) {
            const headers = { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=86400' };
            applyCors(req, headers);
            res.writeHead(200, headers);
            return res.end(pngBuf);
          }
          const svg = monopolyServer.renderGiftIconSvg(itemId);
          const headers = { 'Content-Type': 'image/svg+xml; charset=utf-8', 'Cache-Control': 'public, max-age=3600' };
          applyCors(req, headers);
          res.writeHead(200, headers);
          return res.end(svg);
        }).catch((err) => {
          console.log('[monopoly-icons] 官方图集提取降级 SVG:', itemId, err.message);
          const svg = monopolyServer.renderGiftIconSvg(itemId);
          const headers = { 'Content-Type': 'image/svg+xml; charset=utf-8', 'Cache-Control': 'public, max-age=300' };
          applyCors(req, headers);
          res.writeHead(200, headers);
          return res.end(svg);
        });
        return;
      }
      const mIcon = pathname.match(/^\/__monopoly_icon\/(\d+)\.svg$/);
      const itemId = mIcon ? Number(mIcon[1]) : 800;
      const svg = monopolyServer.renderGiftIconSvg(itemId);
      const headers = { 'Content-Type': 'image/svg+xml; charset=utf-8', 'Cache-Control': 'public, max-age=86400' };
      applyCors(req, headers);
      res.writeHead(200, headers);
      return res.end(svg);
    }

    if (pathname === '/__reload') {
      loadRules();
      res.writeHead(200, applyCors(req, { 'Content-Type': 'application/json; charset=utf-8' }));
      return res.end(JSON.stringify({ ok: true, rules: _rules.length }));
    }

    if (pathname === '/__cache_clear') {
      const n = cacheClear();
      res.writeHead(200, applyCors(req, { 'Content-Type': 'application/json; charset=utf-8' }));
      return res.end(JSON.stringify({ ok: true, cleared: n }));
    }

    // --- 录制控制路由 ---
    if (pathname === '/__record/start' && req.method === 'POST') {
      const r = recorder.startRecording();
      res.writeHead(200, applyCors(req, { 'Content-Type': 'application/json; charset=utf-8' }));
      return res.end(JSON.stringify(r));
    }
    if (pathname === '/__record/stop' && req.method === 'POST') {
      const r = recorder.stopRecording();
      res.writeHead(200, applyCors(req, { 'Content-Type': 'application/json; charset=utf-8' }));
      return res.end(JSON.stringify(r));
    }
    if (pathname === '/__record/status') {
      const r = recorder.getStatus();
      res.writeHead(200, applyCors(req, { 'Content-Type': 'application/json; charset=utf-8' }));
      return res.end(JSON.stringify(r));
    }
    if (pathname === '/__record/generate' && req.method === 'POST') {
      const r = recorder.generateRules();
      loadRules(); // 重新加载规则
      res.writeHead(200, applyCors(req, { 'Content-Type': 'application/json; charset=utf-8' }));
      return res.end(JSON.stringify(r));
    }
    if (pathname === '/__record/contracts') {
      const c = recorder.getContracts();
      res.writeHead(200, applyCors(req, { 'Content-Type': 'application/json; charset=utf-8' }));
      return res.end(JSON.stringify(c));
    }
    if (pathname === '/__record/flow') {
      const f = recorder.getFlow();
      res.writeHead(200, applyCors(req, { 'Content-Type': 'application/json; charset=utf-8' }));
      return res.end(JSON.stringify(f));
    }
    if (pathname === '/__record/clear' && req.method === 'POST') {
      const r = recorder.clearRecordingData();
      loadRules(); // 重新加载规则（自动规则已被删除）
      res.writeHead(200, applyCors(req, { 'Content-Type': 'application/json; charset=utf-8' }));
      return res.end(JSON.stringify(r));
    }
    if (pathname === '/__record/catchall') {
      const r = recorder.getCatchAllList();
      res.writeHead(200, applyCors(req, { 'Content-Type': 'application/json; charset=utf-8' }));
      return res.end(JSON.stringify(r));
    }
    if (pathname === '/__record/catchall/clear' && req.method === 'POST') {
      const r = recorder.clearCatchAllList();
      res.writeHead(200, applyCors(req, { 'Content-Type': 'application/json; charset=utf-8' }));
      return res.end(JSON.stringify(r));
    }

    // --- 技术文件内容查看路由（供面板展开查看） ---
    if (pathname === '/__file/rules') {
      const r = recorder.getRulesContent();
      res.writeHead(200, applyCors(req, { 'Content-Type': 'application/json; charset=utf-8' }));
      return res.end(JSON.stringify(r));
    }
    if (pathname === '/__file/contracts') {
      const r = recorder.getContracts();
      res.writeHead(200, applyCors(req, { 'Content-Type': 'application/json; charset=utf-8' }));
      return res.end(JSON.stringify(r));
    }
    if (pathname === '/__file/session') {
      const r = recorder.getSessionContent();
      res.writeHead(200, applyCors(req, { 'Content-Type': 'application/json; charset=utf-8' }));
      return res.end(JSON.stringify(r));
    }
    if (pathname === '/__file/flow') {
      const r = recorder.getFlow();
      res.writeHead(200, applyCors(req, { 'Content-Type': 'application/json; charset=utf-8' }));
      return res.end(JSON.stringify(r));
    }

    // --- 私服服务端路由：/api/* 与 /v2/activity-chess/*（源码大富翁原版接口） ---
    if (pathname.startsWith('/api/') || pathname.startsWith('/v2/activity-chess/')) {
      readBody(req, (err, body) => {
        if (err) {
          res.writeHead(500, applyCors(req, { 'Content-Type': 'application/json; charset=utf-8' }));
          return res.end(JSON.stringify({ code: 1, msg: err.message }));
        }
        let parsedBody = null;
        const ct = (req.headers['content-type'] || '');
        if ((ct.includes('application/json') || body.length > 0) && body.length > 0) {
          try { parsedBody = JSON.parse(body.toString('utf8')); } catch (e) {}
        }
        const monopolyRet = monopolyServer.handleApi(req.method, pathname, parsedBody, parsed.query);
        if (monopolyRet !== null) {
          const [status, result] = monopolyRet;
          const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };
          applyCors(req, headers);
          res.writeHead(status, headers);
          res.end(JSON.stringify(result));
          pushReqLog({ t: new Date().toISOString(), method: req.method, url: pathname, hit: 'monopoly' });
          return;
        }
        const ret = gameServer.handleApi(req.method, pathname, parsedBody, parsed.query);
        // handleApi 返回 null 表示未命中（tob 第一阶段所有非 GM/登录接口都返回 null）
        // 这种情况返回 404，告诉调用方此品牌未实现该 API
        if (ret === null) {
          const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };
          applyCors(req, headers);
          res.writeHead(404, headers);
          return res.end(JSON.stringify({ code: 404, msg: 'Not implemented', path: pathname, brand: currentBrand.id }));
        }
        const [status, result] = ret;
        const headers = {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        };
        applyCors(req, headers);
        res.writeHead(status, headers);
        res.end(JSON.stringify(result));
        pushReqLog({ t: new Date().toISOString(), method: req.method, url: pathname, hit: 'game-server' });
      });
      return;
    }

    // --- 品牌切换路由 ---
    if (pathname === '/__current_brand') {
      const b = brandConfig.getCurrentBrand();
      const headers = { 'Content-Type': 'application/json; charset=utf-8' };
      applyCors(req, headers);
      res.writeHead(200, headers);
      return res.end(JSON.stringify({
        id: b.id,
        name: b.name,
        logo: b.logo,
        version: b.version,
        entryUrl: b.entryUrl,
        hasPrivateServer: !!b.hasPrivateServer,
      }));
    }
    if (pathname === '/__list_brands') {
      const list = brandConfig.listBrands();
      const headers = { 'Content-Type': 'application/json; charset=utf-8' };
      applyCors(req, headers);
      res.writeHead(200, headers);
      return res.end(JSON.stringify(list));
    }
    if (pathname === '/__set_brand' && req.method === 'POST') {
      readBody(req, (err, body) => {
        if (err) {
          res.writeHead(500, applyCors(req, { 'Content-Type': 'application/json; charset=utf-8' }));
          return res.end(JSON.stringify({ ok: false, error: err.message }));
        }
        let parsedBody = null;
        try { parsedBody = JSON.parse(body.toString('utf8') || '{}'); } catch (e) {}
        const brandId = parsedBody.brand;
        if (!brandId) {
          res.writeHead(400, applyCors(req, { 'Content-Type': 'application/json; charset=utf-8' }));
          return res.end(JSON.stringify({ ok: false, error: 'missing brand field' }));
        }
        const result = switchBrand(brandId);
        const headers = { 'Content-Type': 'application/json; charset=utf-8' };
        applyCors(req, headers);
        if (result.ok) {
          res.writeHead(200, headers);
          return res.end(JSON.stringify({
            ok: true,
            brand: {
              id: result.brand.id,
              name: result.brand.name,
              logo: result.brand.logo,
              version: result.brand.version,
              entryUrl: result.brand.entryUrl,
              hasPrivateServer: !!result.brand.hasPrivateServer,
            },
          }));
        } else {
          res.writeHead(400, headers);
          return res.end(JSON.stringify(result));
        }
      });
      return;
    }

    if (pathname === '/__status') {
      const cs = cacheStats();
      const gs = gameServer.gameState;
      res.writeHead(200, applyCors(req, { 'Content-Type': 'application/json; charset=utf-8' }));
      return res.end(JSON.stringify({
        brand: {
          id: currentBrand.id,
          name: currentBrand.name,
          logo: currentBrand.logo,
          version: currentBrand.version,
          entryUrl: currentBrand.entryUrl,
          hasPrivateServer: !!currentBrand.hasPrivateServer,
        },
        rules: _rules.length,
        assets: staticRouter.countAssets(),
        cache: cs,
        gameServer: {
          online: gs.online,
          user: gs.user ? {
            nick: gs.user.nick,
            gold: gs.user.gold,
            user_id: gs.user.user_id,
            elfsCount: Array.isArray(gs.user.elfs) ? gs.user.elfs.length : null,
          } : null,
          sessions: gs.online ? 1 : 0,
        },
        recent: reqLog.slice(-30),
      }));
    }

    // --- 直连通道：/d/<原URL> ---
    // 井水不犯河水：只做 CORS + 透明代理 + 录制，跳过 mock/catch-all/game-server/缓存/静态
    const directUrl = decodeDirectPath(req.url, req.headers && req.headers.referer);
    if (directUrl) {
      readBody(req, (err, body) => {
        if (err) {
          res.writeHead(500, applyCors(req, { 'Content-Type': 'text/plain; charset=utf-8' }));
          return res.end('body read error: ' + err.message);
        }
        // 重写 Origin/Referer，避免真实服务器因 Origin 不匹配返回 403
        const parsedDirect = url.parse(directUrl);
        const realOrigin = `${parsedDirect.protocol}//${parsedDirect.host}`;
        const proxyHeaders = Object.assign({}, req.headers);
        if (proxyHeaders['origin']) proxyHeaders['origin'] = realOrigin;
        if (proxyHeaders['referer']) proxyHeaders['referer'] = realOrigin + '/';

        pushReqLog({ t: new Date().toISOString(), method: req.method, url: directUrl, hit: 'direct' });
        proxy.request(
          directUrl,
          { method: req.method, headers: proxyHeaders, body: body },
          (proxyRes) => {
            const filtered = proxy.filterResHeaders(proxyRes.headers);
            // 直连通道过滤掉 CSP 头：tob 站点的 CSP 限制在 127.0.0.1:28553 origin 下
            // 会让所有 script/style/connect 都被浏览器拒绝，导致白屏
            // trainer 没这个问题是 trainer 站点没设严格 CSP
            delete filtered['content-security-policy'];
            delete filtered['content-security-policy-report-only'];
            delete filtered['Content-Security-Policy'];
            delete filtered['Content-Security-Policy-Report-Only'];
            // 直连通道强制覆盖 CORS 头：
            // 真实服务器返回的 Access-Control-Allow-Origin 是它的原 origin（如 https://tob-api.codemao.cn）
            // 但浏览器看到的请求 origin 是 http://127.0.0.1:28553，不匹配会被 CORS 拒绝
            // applyCors 的"原响应已有 ACAO 就不覆盖"逻辑对 tob 跨子域不适用，必须强制覆盖
            const forceOrigin = req.headers && req.headers.origin;
            if (forceOrigin) {
              delete filtered['access-control-allow-origin'];
              delete filtered['Access-Control-Allow-Origin'];
              delete filtered['access-control-allow-credentials'];
              delete filtered['Access-Control-Allow-Credentials'];
              delete filtered['access-control-allow-methods'];
              delete filtered['Access-Control-Allow-Methods'];
              delete filtered['access-control-allow-headers'];
              delete filtered['Access-Control-Allow-Headers'];
              delete filtered['access-control-expose-headers'];
              delete filtered['Access-Control-Expose-Headers'];
            }
            // 直连通道重写 Set-Cookie 的 Domain：
            // 真实服务器返回的 Set-Cookie 带 Domain=.codemao.cn 之类，浏览器看到的响应来自 127.0.0.1:28553
            // Domain 不匹配会被浏览器拒绝存储 → 登录态丢失 → /user/getuserinfo 403
            // trainer 没这个问题是因为 API 都在 trainer-pc.codemao.cn 同一子域，cookie 不依赖跨子域
            // tob 跨子域（tob.codemao.cn + tob-api.codemao.cn + collection.codemao.cn）必须依赖跨子域 cookie
            ['set-cookie', 'Set-Cookie'].forEach((k) => {
              if (filtered[k]) {
                const cookies = Array.isArray(filtered[k]) ? filtered[k] : [filtered[k]];
                filtered[k] = cookies.map((c) => {
                  // 去掉 Domain=xxx，让浏览器绑定到当前 host（127.0.0.1）
                  // 同时去掉 SameSite=None（如果有的话），因为不是 HTTPS
                  return String(c)
                    .replace(/;\s*Domain=[^;]+/gi, '')
                    .replace(/;\s*SameSite=[^;]+/gi, '')
                    .replace(/;\s*Secure/gi, '');
                });
              }
            });
            applyCors(req, filtered);
            const contentType = (filtered['content-type'] || '').toLowerCase();
            const isHtml = contentType.includes('text/html') || contentType.includes('application/xhtml');

            const chunks = [];
            proxyRes.on('data', chunk => chunks.push(chunk));
            proxyRes.on('end', () => {
              let rawBody = Buffer.concat(chunks);
              let finalBuf = rawBody;

              // HTML 注入 patchScript（处理 WebGL 跨源图片）
              if (isHtml && proxyRes.statusCode === 200) {
                finalBuf = injectPatchScript(rawBody, proxyBase, '/d/');
              }

              filtered['Content-Length'] = String(finalBuf.length);
              delete filtered['transfer-encoding'];
              res.writeHead(proxyRes.statusCode || 200, filtered);
              res.end(finalBuf);

              // 录制：JSON API 响应（直连模式才录制）
              if (recorder.isRecording() && proxyRes.statusCode === 200) {
                const ct = (filtered['content-type'] || '').toString().toLowerCase();
                if (ct.indexOf('application/json') !== -1 || ct.indexOf('text/json') !== -1) {
                  try {
                    const parsedUrl = url.parse(directUrl);
                    const apiUrl = parsedUrl.pathname || directUrl;
                    let reqBodyParsed = null;
                    if (body && body.length > 0) {
                      try { reqBodyParsed = JSON.parse(body.toString('utf8')); } catch (e) {}
                    }
                    recorder.record(
                      req.method, apiUrl, directUrl,
                      reqBodyParsed, req.headers,
                      proxyRes.statusCode, filtered,
                      rawBody.toString('utf8')
                    );
                  } catch (e) {
                    console.error('[recorder] record failed:', e.message);
                  }
                }
              }
            });
            proxyRes.on('error', err => {
              console.error('[server] direct proxy body error:', directUrl, err.message);
              if (!res.headersSent) {
                res.writeHead(502, applyCors(req, { 'Content-Type': 'text/plain; charset=utf-8' }));
              }
              res.end();
            });
          },
          (proxyErr) => {
            console.error('[server] direct proxy error:', directUrl, proxyErr.message);
            res.writeHead(502, applyCors(req, { 'Content-Type': 'text/plain; charset=utf-8' }));
            res.end('Proxy error: ' + proxyErr.message);
          }
        );
      });
      return;
    }

    // --- 代理路由：/p/<原URL>（私服通道） ---
    const origUrl = decodeProxyPath(req.url, req.headers && req.headers.referer);
    if (!origUrl) {
      res.writeHead(400, applyCors(req, { 'Content-Type': 'text/plain; charset=utf-8' }));
      return res.end('Bad request: expected /p/ or /d/ prefix but got ' + req.url);
    }

    // 游戏内点击「通天塔 / 源码精灵」跨端跳转时自动无缝切换品牌
    maybeAutoSwitchBrand(origUrl);

    // 读取 body（可能为空，GET 一般没有 body）
    readBody(req, (err, body) => {
      if (err) {
        res.writeHead(500, applyCors(req, { 'Content-Type': 'text/plain; charset=utf-8' }));
        return res.end('body read error: ' + err.message);
      }

      // 0. 源码大富翁原版接口 (/v2/activity-chess/*) 与定制课官方大富翁前端免登录兜底
      const parsedOrigForMonopoly = url.parse(origUrl, true);
      const origPathNorm = parsedOrigForMonopoly.pathname || '';
      if (origPathNorm.startsWith('/v2/activity-chess/')) {
        let parsedBody = null;
        if (body.length > 0) {
          try { parsedBody = JSON.parse(body.toString('utf8')); } catch (e) {}
        }
        const mRet = monopolyServer.handleApi(req.method, origPathNorm, parsedBody, parsedOrigForMonopoly.query);
        if (mRet !== null) {
          const [status, result] = mRet;
          const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };
          applyCors(req, headers);
          res.writeHead(status, headers);
          res.end(JSON.stringify(result));
          pushReqLog({ t: new Date().toISOString(), method: req.method, url: origUrl, hit: 'monopoly' });
          return;
        }
      }
      // 定制课官方页面 (octopus-client.codemao.cn/#/activity_center) 免登会话兜底，避免 401/403 跳去 /login
      if (
        origPathNorm === '/tiger/v3/web/accounts/profile' ||
        origPathNorm === '/tiger/v3/web/accounts/info' ||
        origPathNorm === '/tiger/v3/web/accounts/auth' ||
        origPathNorm === '/tiger/v3/web/accounts/tokens' ||
        origPathNorm.startsWith('/v2/client/v3/homepage') ||
        origPathNorm.startsWith('/notifications/')
      ) {
        const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };
        applyCors(req, headers);
        let mockData = { code: 0, data: {} };
        if (origPathNorm === '/tiger/v3/web/accounts/profile') {
          mockData = {
            id: 1000001,
            nickname: '彪悍勇猛白日海',
            fullname: '彪悍勇猛白日海',
            avatar_url: 'https://online-education.codemao.cn/teaching/2/octopus_client/images/gift_codemao_img__7311d.png',
            sex: 1,
            birthday: 0,
            description: 'CM-TTer 本地离线私服训练师',
            qq: '',
          };
        } else if (origPathNorm === '/tiger/v3/web/accounts/info' || origPathNorm === '/tiger/v3/web/accounts/auth') {
          mockData = { user_id: 1000001, phone_number: '', has_password: true, oauths: [] };
        } else if (origPathNorm === '/tiger/v3/web/accounts/tokens') {
          mockData = { token: 'cm-tter-offline-token' };
        }
        res.writeHead(200, headers);
        res.end(JSON.stringify(mockData));
        pushReqLog({ t: new Date().toISOString(), method: req.method, url: origUrl, hit: 'octopus-auth' });
        return;
      }

      // 1. game-server：处理核心 API（登录/用户信息/邮件/红点等）
      // 必须在缓存与 mock 规则之前！核心 API 永远由私服接管，
      // 避免历史代理缓存或 auto 录制官服数据覆盖私服自定义状态
      const gameApiPath = isGameApiRequest(origUrl);
      if (gameApiPath !== null) {
        let parsedBody = null;
        if (body.length > 0) {
          try { parsedBody = JSON.parse(body.toString('utf8')); } catch (e) {}
        }
        const parsedUrl = url.parse(origUrl, true);
        const ret = gameServer.handleApi(req.method, '/api/' + gameApiPath, parsedBody, parsedUrl.query);
        if (ret !== null) {
          const [status, result] = ret;
          const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };
          applyCors(req, headers);
          res.writeHead(status, headers);
          res.end(JSON.stringify(result));
          pushReqLog({ t: new Date().toISOString(), method: req.method, url: origUrl, hit: 'game-server' });
          return;
        }
      }

      // 2. 命中本地缓存 → 返回（HTML 需要动态注入脚本）
      const cached = cacheGet(origUrl);
      if (cached) {
        const headers = {};
        applyCors(req, headers);
        const ct = cached.contentType || (cached.headers && (cached.headers['content-type'] || cached.headers['Content-Type'])) || 'application/octet-stream';
        headers['Content-Type'] = ct;
        const cc = cached.headers && (cached.headers['cache-control'] || cached.headers['Cache-Control']);
        if (cc) headers['Cache-Control'] = cc;
        let finalBuf = cached.body;
        const cType = ct.toLowerCase();
        if (cType.indexOf('text/html') !== -1 || cType.indexOf('application/xhtml') !== -1) {
          finalBuf = injectPatchScript(cached.body, proxyBase, '/p/');
        }
        headers['Content-Length'] = String(finalBuf.length);
        res.writeHead(cached.statusCode || 200, headers);
        res.end(finalBuf);
        pushReqLog({ t: new Date().toISOString(), method: req.method, url: origUrl, hit: 'cache' });
        return;
      }

      // 3. 命中 mock 规则 → 返回 mock（仅处理 game-server 未覆盖的 API）
      const rule = matchRule(origUrl, req.method);
      if (rule) {
        const resp = buildRuleResponse(rule);
        applyCors(req, resp.headers);
        res.writeHead(resp.status, resp.headers);
        pushReqLog({ t: new Date().toISOString(), method: req.method, url: origUrl, hit: 'mock', rule: rule.id });
        return res.end(resp.body);
      }

      // 4. catch-all 兜底：所有 API 请求（不仅限于 /trainer/ 和 /report/），未命中 mock/cache/game-server → 本地返回
      // 关键：私服模式绝不允许 API 请求代理到外网（外网不通会挂起直到超时，前端卡在"加载中..."）
      // 按品牌分流：
      //   trainer：保留原逻辑（/trainer/ /report/ /tiger/ 专属判断 + 裸数组端点 + 伪造登录态）
      //   tob 等其他品牌：保守降级（仅判断"看起来像 API"→ 返回空对象，不套用 trainer 专属路径判断）
      const parsedOrig = url.parse(origUrl);
      const pn = (parsedOrig.pathname || '').replace(/\/$/, '');
      const accept = (req.headers['accept'] || '').toLowerCase();
      const isStaticExt = /\.(js|css|png|jpg|jpeg|gif|svg|webp|ico|woff|woff2|ttf|eot|otf|mp3|wav|ogg|m4a|json|html|htm|map|atlas|plist|pkm|pvr|ccz|txt|xml|bin|fnt|mp4|webm|wasm|data|unity3d|ab|atlas|skeleton|skel)$/i.test(pn);

      let isApiPath = false;
      let catchAllBody = null;

      if (currentBrand.id === 'trainer') {
        // trainer 品牌：保留原 catch-all 逻辑
        const isTrainerApi = (pn.indexOf('/trainer/') !== -1 || pn.indexOf('/report/') !== -1) && pn.indexOf('/trainer/pc/') === -1;
        const isAuthApi = pn.indexOf('/tiger/') !== -1;
        const isJsonApi = (req.method !== 'GET' || accept.indexOf('json') !== -1) && !isStaticExt && pn.indexOf('/trainer/pc/') === -1;
        isApiPath = isTrainerApi || isAuthApi || isJsonApi;

        if (isApiPath) {
          // 裸数组响应的端点
          if (pn.endsWith('/trainer/notice') || pn.endsWith('/trainer/user/blocks')
            || pn.endsWith('/trainer/user/reward/info') || pn.endsWith('/trainer/handbook/elf')
            || pn.endsWith('/trainer/user/elfs') || pn.endsWith('/trainer/mail/info')) {
            catchAllBody = '[]';
          } else if (isAuthApi) {
            // /tiger/ 认证接口：返回一个假的已登录状态，避免游戏卡在登录检查
            catchAllBody = JSON.stringify({
              id: 1000001,
              nickname: '彪悍勇猛白日海',
              username: 'trainer_local',
              avatar_url: '',
              token: 'offline-token',
              expires_at: Date.now() + 86400000,
            });
          } else {
            // 大部分端点返回裸对象（与真实服务器一致，不用 {code,data} 包裹）
            const bareObj = {};
            if (pn.indexOf('/redpoint') !== -1) {
              Object.assign(bareObj, { intelligence:false, mail:false, egg:false, sign:false, ad:false, answer:false, notice:false, class_mail:false, tob_mail:false, rocket_mail:false, newretail_mail:false });
            } else if (pn.indexOf('/config') !== -1) {
              Object.assign(bareObj, { version:'1.0.0', maintenance:false });
            } else if (pn.indexOf('/incubated') !== -1) {
              Object.assign(bareObj, { incubated_egg_id:0, remain_seconds:0, acceTimes:0, shared:0, egg_list:[{egg_id:201,count:0},{egg_id:202,count:1},{egg_id:203,count:0},{egg_id:205,count:0}] });
            }
            catchAllBody = JSON.stringify(bareObj);
          }
        }
      } else {
        // tob 等其他品牌：保守降级，不套用 trainer 专属的 /trainer/ /report/ /tiger/ 路径判断
        // 仅判断"看起来像 API"：非 GET 或 Accept 含 json，且非静态资源，且非 /trainer/pc/
        const isJsonApi = (req.method !== 'GET' || accept.indexOf('json') !== -1) && !isStaticExt && pn.indexOf('/trainer/pc/') === -1;
        isApiPath = isJsonApi;
        if (isApiPath) {
          // 统一返回空对象（裸格式，与真实服务器一致，不包裹 code/data）
          catchAllBody = '{}';
        }
      }

      if (isApiPath) {
        const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };
        applyCors(req, headers);
        headers['Content-Length'] = String(Buffer.byteLength(catchAllBody));
        res.writeHead(200, headers);
        pushReqLog({ t: new Date().toISOString(), method: req.method, url: origUrl, hit: 'catch-all' });
        recorder.recordCatchAll(req.method, origUrl);
        return res.end(catchAllBody);
      }

      // 3. 本地有静态文件 → 返回文件
      const info = staticRouter.resolve(origUrl);
      if (info && info.exists) {
        const headers = {
          'Content-Type': info.mime,
          'Cache-Control': 'no-store',
          'Content-Length': String(info.size),
        };
        applyCors(req, headers);
        res.writeHead(200, headers);
        fs.createReadStream(info.filePath).pipe(res);
        pushReqLog({ t: new Date().toISOString(), method: req.method, url: origUrl, hit: 'local' });
        return;
      }

      // 4. 都没有 → 透明回源代理 → 成功后保存到 cache 下次离线可用
      // 重写 Origin/Referer，避免真实服务器因 Origin 不匹配返回 403
      const realOriginOrig = `${parsedOrig.protocol}//${parsedOrig.host}`;
      const proxyHeadersOrig = Object.assign({}, req.headers);
      if (proxyHeadersOrig['origin']) proxyHeadersOrig['origin'] = realOriginOrig;
      if (proxyHeadersOrig['referer']) proxyHeadersOrig['referer'] = realOriginOrig + '/';

      pushReqLog({ t: new Date().toISOString(), method: req.method, url: origUrl, hit: 'proxy' });
      proxy.request(
        origUrl,
        { method: req.method, headers: proxyHeadersOrig, body: body },
        (proxyRes) => {
          const filtered = proxy.filterResHeaders(proxyRes.headers);
          applyCors(req, filtered);
          const contentType = (filtered['content-type'] || '').toLowerCase();
          const isHtml = contentType.includes('text/html') || contentType.includes('application/xhtml');

          // 过滤 CSP 头（与 /d/ 通道一致）
          // tob 等站点会设严格 CSP（script-src 限制为自身域名），
          // 代理后浏览器 origin 变成 127.0.0.1:28553，原 CSP 会拒绝所有 JS → 白屏
          // trainer 站点没设严格 CSP，删除无影响
          delete filtered['content-security-policy'];
          delete filtered['content-security-policy-report-only'];
          delete filtered['Content-Security-Policy'];
          delete filtered['Content-Security-Policy-Report-Only'];

          // 读响应体（要缓存必须先拿到完整 body）
          const chunks = [];
          proxyRes.on('data', chunk => chunks.push(chunk));
          proxyRes.on('end', () => {
            let rawBody = Buffer.concat(chunks);
            let finalBuf = rawBody;

            // HTML 注入脚本（注入点在 <head> 之后，所有游戏脚本之前）
            if (isHtml && proxyRes.statusCode === 200) {
              finalBuf = injectPatchScript(rawBody, proxyBase, '/p/');
            }

            // 返回给客户端
            filtered['Content-Length'] = String(finalBuf.length);
            delete filtered['transfer-encoding'];
            res.writeHead(proxyRes.statusCode || 200, filtered);
            res.end(finalBuf);

            // 私服通道不录制（录制只在直连通道 /d/ 进行，井水不犯河水）

            // 200 成功响应 → 保存原始 body（未注入）到缓存，后续读取时动态注入
            // 这样注入逻辑改了也不用清缓存
            if (proxyRes.statusCode === 200 && req.method === 'GET') {
              cacheSet(origUrl, proxyRes.statusCode, filtered, rawBody);
            }
          });
          proxyRes.on('error', err => {
            console.error('[server] proxy body error:', origUrl, err.message);
            if (!res.headersSent) {
              res.writeHead(502, applyCors(req, { 'Content-Type': 'text/plain; charset=utf-8' }));
            }
            res.end();
          });
        },
        (proxyErr) => {
          console.error('[server] proxy error:', origUrl, proxyErr.message);
          res.writeHead(502, applyCors(req, { 'Content-Type': 'text/plain; charset=utf-8' }));
          res.end('Proxy error: ' + proxyErr.message);
        }
      );
    });
  });

  return server;
}

module.exports = { createServer, loadRules };
