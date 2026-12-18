/**
 * CM-TTer 浏览器端 Service Worker 虚拟私服
 *
 * 零后端服务器架构：
 *   - 引擎：importScripts('/sw-engine.js') 同时运行源码精灵 + 通天塔 + 源码大富翁 + 共享钱包
 *   - 存档：内存同步读写 + IndexedDB (cmtter_web_vfs) 异步持久化，刷新页面/休眠唤醒零丢档
 *   - 静态资源：通过 /asset-manifest.json 将所有 https://*.codemao.cn/* 静态资产映射到同域 /cdn/*
 *   - CORS：所有合成响应与同域静态资产均附加精确 Allow-Origin + Allow-Credentials，彻底避免前端报错
 */

/* global self, importScripts, indexedDB, Response, URL, fetch, Headers, CMTTER_BOOT_ENGINE */

importScripts('/sw-engine.js');

const SW_VERSION = 'cmtter-web-v1.0.2';
const IDB_NAME = 'cmtter_web_vfs';
const IDB_STORE = 'files';

const BLOCKED_TRACKER_HOSTS = new Set([
  'assets.growingio.com',
  'shence-data.codemao.cn',
  'www.google-analytics.com',
  'hm.baidu.com',
  'api.growingio.com',
  'beacon-api.aliyuncs.com',
]);

let bootPromise = null;
let engine = null;
let assetManifest = null;
let idbHandle = null;

function openIdb() {
  if (idbHandle) return Promise.resolve(idbHandle);
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE);
      }
    };
    req.onsuccess = () => { idbHandle = req.result; resolve(idbHandle); };
    req.onerror = () => reject(req.error);
  });
}

async function idbLoadAll() {
  const db = await openIdb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readonly');
    const store = tx.objectStore(IDB_STORE);
    const out = {};
    const cursorReq = store.openCursor();
    cursorReq.onsuccess = (ev) => {
      const cur = ev.target.result;
      if (cur) {
        out[cur.key] = cur.value;
        cur.continue();
      } else {
        resolve(out);
      }
    };
    cursorReq.onerror = () => reject(cursorReq.error);
  });
}

function idbWrite(key, value) {
  openIdb().then((db) => {
    const tx = db.transaction(IDB_STORE, 'readwrite');
    const store = tx.objectStore(IDB_STORE);
    if (value === null || value === undefined) store.delete(key);
    else store.put(value, key);
  }).catch(() => {});
}

async function idbClearAll() {
  const db = await openIdb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readwrite');
    tx.objectStore(IDB_STORE).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function ensureReady() {
  if (engine && assetManifest) return;
  if (!bootPromise) {
    bootPromise = (async () => {
      const [savedFiles, manifestResp] = await Promise.all([
        idbLoadAll().catch(() => ({})),
        fetch('/asset-manifest.json', { cache: 'no-cache' }).then((r) => r.json()),
      ]);
      assetManifest = manifestResp || { exact: {}, byPath: {} };
      engine = CMTTER_BOOT_ENGINE(savedFiles, (k, v) => {
        idbWrite(k, v);
      });
    })().catch((err) => {
      bootPromise = null;
      throw err;
    });
  }
  await bootPromise;
}

function corsHeaders(extra) {
  const h = Object.assign({
    'Access-Control-Allow-Origin': self.location.origin,
    'Access-Control-Allow-Credentials': 'true',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': '*',
  }, extra || {});
  return h;
}

function jsonResp(status, data) {
  return new Response(JSON.stringify(data), {
    status,
    headers: corsHeaders({
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    }),
  });
}

function parseQueryObj(urlObj) {
  const q = {};
  for (const [k, v] of urlObj.searchParams.entries()) {
    q[k] = v;
  }
  return q;
}

async function readJsonBody(request) {
  if (request.method === 'GET' || request.method === 'HEAD') return null;
  try {
    const text = await request.text();
    if (!text) return null;
    return JSON.parse(text);
  } catch (e) {
    return null;
  }
}

function matchGameServerApi(serverMod, pathname) {
  const norm = pathname.length > 1 ? pathname.replace(/\/$/, '') : pathname;
  for (const p of (serverMod.KNOWN_API_PATHS || [])) {
    if (norm === p) return p.slice(1);
  }
  for (const p of (serverMod.KNOWN_API_PREFIXES || [])) {
    if (norm.startsWith(p)) return norm.slice(1);
  }
  return null;
}

function matchMockRule(rules, origUrl, method) {
  const m = (method || 'GET').toUpperCase();
  let pathname = '';
  try { pathname = new URL(origUrl).pathname.replace(/\/$/, ''); } catch (e) {}
  let autoMatch = null;
  let manualMatch = null;
  for (const rule of rules) {
    if (rule.enabled === false) continue;
    const ruleMethod = ((rule.match && rule.match.method) || 'GET').toUpperCase();
    if (ruleMethod !== m) continue;
    const ruleUrl = (rule.match && rule.match.url) || '';
    if (!ruleUrl) continue;
    if (pathname === ruleUrl || pathname.indexOf(ruleUrl) !== -1 || origUrl.indexOf(ruleUrl) !== -1) {
      if (rule.source === 'auto') {
        if (!autoMatch) autoMatch = rule;
      } else {
        if (!manualMatch) manualMatch = rule;
      }
    }
  }
  return manualMatch || autoMatch;
}

function buildRuleResp(rule) {
  const r = rule.response || {};
  const status = r.status || 200;
  let body = '';
  let ct = 'application/json; charset=utf-8';
  if (r.body !== undefined) {
    if (typeof r.body === 'string') {
      body = r.body;
      ct = (r.headers && (r.headers['content-type'] || r.headers['Content-Type'])) || 'text/plain; charset=utf-8';
    } else {
      body = JSON.stringify(r.body);
    }
  }
  return new Response(body, {
    status,
    headers: corsHeaders({ 'Content-Type': ct, 'Cache-Control': 'no-store' }),
  });
}

function lookupStaticAsset(rawUrl) {
  if (!assetManifest) return null;
  if (assetManifest.exact[rawUrl]) return assetManifest.exact[rawUrl];
  let u;
  try { u = new URL(rawUrl); } catch (e) { return null; }
  const noQuery = `${u.protocol}//${u.host}${u.pathname}`;
  if (assetManifest.byPath[noQuery]) return assetManifest.byPath[noQuery];

  // trainer-pc.codemao.cn/res/* → static-games.codemao.cn/trainer/pc/res/*
  if (u.hostname === 'trainer-pc.codemao.cn' && u.pathname.startsWith('/res/')) {
    const rewritten = `https://static-games.codemao.cn/trainer/pc${u.pathname}`;
    if (assetManifest.byPath[rewritten]) return assetManifest.byPath[rewritten];
  }
  // dev-static-games 兼容
  if (u.hostname === 'dev-static-games.codemao.cn') {
    const alt = `https://static-games.codemao.cn${u.pathname}`;
    if (assetManifest.byPath[alt]) return assetManifest.byPath[alt];
  }
  return null;
}

async function serveLocalCdnAsset(rec) {
  const resp = await fetch(`/cdn/${rec.p}`);
  if (!resp.ok) return resp;
  const buf = await resp.arrayBuffer();
  return new Response(buf, {
    status: 200,
    headers: corsHeaders({
      'Content-Type': rec.t || resp.headers.get('Content-Type') || 'application/octet-stream',
      'Cache-Control': 'public, max-age=86400',
    }),
  });
}

async function handleWebShellApi(request, urlObj) {
  const pn = urlObj.pathname;
  if (pn === '/__web_api/ping') {
    return jsonResp(200, { ok: true, version: SW_VERSION });
  }
  if (pn === '/__web_api/summary') {
    const wallet = engine.sharedWallet.readWallet ? engine.sharedWallet.readWallet() : {};
    const tInfo = engine.trainerServer.handleApi('GET', '/api/trainer/user/get_info', null, {});
    const tobInfo = engine.tobServer.handleApi('GET', '/api/ranking_race/get_info', null, {});
    return jsonResp(200, {
      ok: true,
      nick: (tInfo && tInfo[1] && tInfo[1].nick) || wallet.nick || '彪悍勇猛白日海',
      gold: (tInfo && tInfo[1] && tInfo[1].gold) || 0,
      coin: (tInfo && tInfo[1] && tInfo[1].coin) || 0,
      dice: wallet.dice || 0,
      eggCount: Array.isArray(wallet.egg_list) ? wallet.egg_list.reduce((s, e) => s + (Number(e.count) || 0), 0) : 0,
      tobScore: (tobInfo && tobInfo[1] && tobInfo[1].score) || 0,
    });
  }
  if (pn === '/__web_api/export') {
    return jsonResp(200, {
      format: 'cm-tter-web-save-v1',
      exportedAt: new Date().toISOString(),
      files: engine.vfs.getWritableSnapshot(),
    });
  }
  if (pn === '/__web_api/import' && request.method === 'POST') {
    const body = await readJsonBody(request);
    if (!body || !body.files || typeof body.files !== 'object') {
      return jsonResp(400, { ok: false, error: '无效存档格式' });
    }
    await idbClearAll();
    const clean = {};
    for (const [k, v] of Object.entries(body.files)) {
      if (k.startsWith('/server/') && typeof v === 'string') {
        clean[k] = v;
        idbWrite(k, v);
      }
    }
    engine = CMTTER_BOOT_ENGINE(clean, (k, v) => idbWrite(k, v));
    return jsonResp(200, { ok: true, count: Object.keys(clean).length });
  }
  if (pn === '/__web_api/reset' && request.method === 'POST') {
    await idbClearAll();
    engine = CMTTER_BOOT_ENGINE({}, (k, v) => idbWrite(k, v));
    engine.trainerServer.handleApi('POST', '/api/gm/reset', {}, {});
    engine.tobServer.handleApi('POST', '/api/gm/reset', {}, {});
    return jsonResp(200, { ok: true });
  }
  if (pn.startsWith('/__web_api/gm/')) {
    const rest = pn.slice('/__web_api/gm/'.length); // e.g. trainer/unlock_all_elves or tob/set_qualifier_score
    const slash = rest.indexOf('/');
    const brand = slash === -1 ? 'trainer' : rest.slice(0, slash);
    const action = slash === -1 ? rest : rest.slice(slash + 1);
    const body = await readJsonBody(request);
    const query = parseQueryObj(urlObj);
    let ret = null;
    if (brand === 'monopoly') {
      ret = engine.monopolyServer.handleApi(request.method, '/api/monopoly/' + action, body, query);
    } else if (brand === 'tob') {
      ret = engine.tobServer.handleApi(request.method, '/api/gm/' + action, body, query);
    } else {
      ret = engine.trainerServer.handleApi(request.method, '/api/gm/' + action, body, query);
    }
    if (ret) return jsonResp(ret[0], ret[1]);
    return jsonResp(404, { ok: false, error: '未知 GM 指令: ' + pn });
  }
  return jsonResp(404, { ok: false, error: 'Unknown web API' });
}

async function handleRequest(request) {
  const urlObj = new URL(request.url);
  const isSameOrigin = urlObj.origin === self.location.origin;
  const pn = urlObj.pathname;

  // 1. CORS 预检请求一律秒放行
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders() });
  }

  // 2. 屏蔽第三方统计/埋点外链，避免拖慢或报错
  if (BLOCKED_TRACKER_HOSTS.has(urlObj.hostname.toLowerCase())) {
    return new Response('', { status: 200, headers: corsHeaders({ 'Content-Type': 'application/javascript; charset=utf-8' }) });
  }

  // 3. 跨端切换锚点（如通天塔点回源码精灵）
  if (isSameOrigin && pn.startsWith('/__switch/')) {
    const target = pn.slice('/__switch/'.length).replace(/[^a-z0-9_-]/gi, '') || 'trainer';
    const html = `<!doctype html><html><body style="background:#0f1419;color:#fff;font-family:sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0">正在切换至 ${target}…<script>if(window.parent&&window.parent!==window){window.parent.postMessage({type:'CMTTER_SWITCH_GAME',game:${JSON.stringify(target)}},'*');}else{location.href='/games/${target}/';}</script></body></html>`;
    return new Response(html, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
  }

  // 4. 确保引擎与静态索引已就绪
  await ensureReady();

  // 5. 大厅控制与存档管理接口
  if (isSameOrigin && pn.startsWith('/__web_api/')) {
    return await handleWebShellApi(request, urlObj);
  }

  // 6. 大富翁图标路由（优先静态 PNG，缺失时实时 SVG 兜底）
  if (isSameOrigin && pn.startsWith('/__monopoly_icon/')) {
    const mPng = pn.match(/^\/__monopoly_icon\/(\d+)\.png$/);
    if (mPng) {
      const r = await fetch(request);
      if (r.ok) return r;
      const svg = engine.monopolyServer.renderGiftIconSvg(Number(mPng[1]));
      return new Response(svg, { status: 200, headers: corsHeaders({ 'Content-Type': 'image/svg+xml; charset=utf-8' }) });
    }
    const mSvg = pn.match(/^\/__monopoly_icon\/(\d+)\.svg$/);
    if (mSvg) {
      const svg = engine.monopolyServer.renderGiftIconSvg(Number(mSvg[1]));
      return new Response(svg, { status: 200, headers: corsHeaders({ 'Content-Type': 'image/svg+xml; charset=utf-8' }) });
    }
  }

  // 6.5 同域 /p/<encodedUrl> 兼容路由（供 monopoly-server 返回的 /p/... 道具图等直接命中本地 CDN）
  if (isSameOrigin && pn.startsWith('/p/')) {
    let decoded = '';
    try { decoded = decodeURIComponent(pn.slice(3)); } catch (e) {}
    if (decoded && decoded.startsWith('http')) {
      const rec = lookupStaticAsset(decoded);
      if (rec) return await serveLocalCdnAsset(rec);
      // 命中大富翁专属图回源或兜底
      try { return await fetch(decoded); } catch (e) {
        return new Response('', { status: 404, headers: corsHeaders() });
      }
    }
  }

  // 6.6 同域游戏子路径相对资源自动映射到原域名缓存（如 /games/monopoly/static/assets/animation/aidian/1041.json）
  if (isSameOrigin && pn.startsWith('/games/')) {
    const mGameSub = pn.match(/^\/games\/(trainer|monopoly|tob|tower|wood)\/(.+)$/);
    if (mGameSub && mGameSub[2] !== 'index.html') {
      const originByGame = {
        trainer: 'https://trainer-pc.codemao.cn/',
        monopoly: 'https://octopus-client.codemao.cn/',
        tob: 'https://tob.codemao.cn/',
        tower: 'https://tob.codemao.cn/tower/',
        wood: 'https://wood.codemao.cn/',
      };
      const mappedOrig = originByGame[mGameSub[1]] + mGameSub[2] + (urlObj.search || '');
      const rec = lookupStaticAsset(mappedOrig);
      if (rec) return await serveLocalCdnAsset(rec);
    }
  }

  // 6.7 同域相对 /config 兜底（供通天塔官网等前端请求）
  if (isSameOrigin && pn === '/config') {
    const rule = matchMockRule(engine.apiRulesTob, 'https://tob.codemao.cn/config', request.method)
      || matchMockRule(engine.apiRulesTrainer, 'https://trainer-pc.codemao.cn/config', request.method);
    if (rule) return buildRuleResp(rule);
    return jsonResp(200, { version: '1.0.0', maintenance: false });
  }

  // 7. 同域直接调用的私服 / 大富翁 API（供 monopoly-lite 等同域页面使用）
  if (isSameOrigin && (pn.startsWith('/v2/activity-chess/') || pn.startsWith('/api/monopoly/') || pn.startsWith('/api/gm/'))) {
    const body = await readJsonBody(request);
    const query = parseQueryObj(urlObj);
    const mRet = engine.monopolyServer.handleApi(request.method, pn, body, query);
    if (mRet) return jsonResp(mRet[0], mRet[1]);
    const tRet = engine.trainerServer.handleApi(request.method, pn, body, query);
    if (tRet) return jsonResp(tRet[0], tRet[1]);
    const tobRet = engine.tobServer.handleApi(request.method, pn, body, query);
    if (tobRet) return jsonResp(tobRet[0], tobRet[1]);
  }

  // 8. 其余同域静态页面与脚本直接放行到静态托管层
  if (isSameOrigin) {
    return fetch(request);
  }

  // ==================== 跨域 codemao 请求全量虚拟私服接管 ====================
  const origUrl = request.url;
  const host = urlObj.hostname.toLowerCase();
  const query = parseQueryObj(urlObj);

  // 9. 源码大富翁原版接口 (/v2/activity-chess/*)
  if (pn.startsWith('/v2/activity-chess/')) {
    const body = await readJsonBody(request);
    const mRet = engine.monopolyServer.handleApi(request.method, pn, body, query);
    if (mRet) return jsonResp(mRet[0], mRet[1]);
  }

  // 10. 定制课官方大富翁前端免登会话兜底
  if (
    pn === '/tiger/v3/web/accounts/profile' ||
    pn === '/tiger/v3/web/accounts/info' ||
    pn === '/tiger/v3/web/accounts/auth' ||
    pn === '/tiger/v3/web/accounts/tokens' ||
    pn.startsWith('/v2/client/v3/homepage') ||
    pn.startsWith('/notifications/')
  ) {
    let mockData = { code: 0, data: {} };
    if (pn === '/tiger/v3/web/accounts/profile') {
      mockData = {
        id: 1000001,
        nickname: '彪悍勇猛白日海',
        fullname: '彪悍勇猛白日海',
        avatar_url: 'https://online-education.codemao.cn/teaching/2/octopus_client/images/gift_codemao_img__7311d.png',
        sex: 1,
        birthday: 0,
        description: 'CM-TTer 网页版离线私服训练师',
        qq: '',
      };
    } else if (pn === '/tiger/v3/web/accounts/info' || pn === '/tiger/v3/web/accounts/auth') {
      mockData = { user_id: 1000001, phone_number: '', has_password: true, oauths: [] };
    } else if (pn === '/tiger/v3/web/accounts/tokens') {
      mockData = { token: 'cm-tter-web-offline-token' };
    }
    return jsonResp(200, mockData);
  }

  // 11. 精确命中通天塔私服 API（tob-api / arena-admin / /tiger/tob / /games/now 等）
  const tobApi = matchGameServerApi(engine.tobServer, pn);
  if (tobApi !== null && (host.includes('tob') || host.includes('arena-admin') || pn.startsWith('/tiger/tob') || pn.startsWith('/games/') || pn.startsWith('/ranking_race/') || pn.startsWith('/checkin/') || pn.startsWith('/scorereward/') || pn.startsWith('/user/') || pn.startsWith('/line/') || pn.startsWith('/stage/') || pn.startsWith('/question/') || pn.startsWith('/shop/') || pn.startsWith('/bag/') || pn.startsWith('/skin/'))) {
    const body = await readJsonBody(request);
    const ret = engine.tobServer.handleApi(request.method, '/api/' + tobApi, body, query);
    if (ret) return jsonResp(ret[0], ret[1]);
  }

  // 12. 精确命中源码精灵私服 API
  const trainerApi = matchGameServerApi(engine.trainerServer, pn);
  if (trainerApi !== null) {
    const body = await readJsonBody(request);
    const ret = engine.trainerServer.handleApi(request.method, '/api/' + trainerApi, body, query);
    if (ret) return jsonResp(ret[0], ret[1]);
  }

  // 13. 命中本地打包静态资源（dist/cdn/*）→ 100% 离线秒返 + 补齐 CORS 头
  const staticRec = lookupStaticAsset(origUrl);
  if (staticRec) {
    return await serveLocalCdnAsset(staticRec);
  }

  // 14. 命中 api-rules.json 规则兜底
  const rule = matchMockRule(engine.apiRulesTrainer, origUrl, request.method)
    || matchMockRule(engine.apiRulesTob, origUrl, request.method);
  if (rule) {
    return buildRuleResp(rule);
  }

  // 15. Catch-all API 兜底（绝不放行未实现 API 到外网超时）
  const pnNoSlash = pn.replace(/\/$/, '');
  const isStaticExt = /\.(js|css|png|jpg|jpeg|gif|svg|webp|ico|woff|woff2|ttf|eot|otf|mp3|wav|ogg|m4a|json|html|htm|map|atlas|plist|pkm|pvr|ccz|txt|xml|bin|fnt|mp4|webm|wasm|data)$/i.test(pnNoSlash);
  const accept = (request.headers.get('accept') || '').toLowerCase();
  const isApiHost = host === 'api.codemao.cn' || host === 'tob-api.codemao.cn' || host === 'arena-admin.codemao.cn' || host === 'api-student-codemaster.codemao.cn' || host === 'codemaster-common-api.codemao.cn' || host === 'api-marketing.codemao.cn';
  const isTrainerApi = (pnNoSlash.includes('/trainer/') || pnNoSlash.includes('/report/')) && !pnNoSlash.includes('/trainer/pc/');
  const isAuthApi = pnNoSlash.includes('/tiger/');
  const isJsonApi = (request.method !== 'GET' || accept.includes('json')) && !isStaticExt && !pnNoSlash.includes('/trainer/pc/');

  if (isApiHost || isTrainerApi || isAuthApi || isJsonApi) {
    if (
      pnNoSlash.endsWith('/trainer/notice') || pnNoSlash.endsWith('/trainer/user/blocks') ||
      pnNoSlash.endsWith('/trainer/user/reward/info') || pnNoSlash.endsWith('/trainer/handbook/elf') ||
      pnNoSlash.endsWith('/trainer/user/elfs') || pnNoSlash.endsWith('/trainer/mail/info')
    ) {
      return jsonResp(200, []);
    }
    if (isAuthApi) {
      return jsonResp(200, {
        id: 1000001,
        nickname: '彪悍勇猛白日海',
        username: 'trainer_web',
        avatar_url: '',
        token: 'offline-web-token',
        expires_at: Date.now() + 86400000,
      });
    }
    if (pnNoSlash.includes('/redpoint')) {
      return jsonResp(200, { intelligence: false, mail: false, egg: false, sign: false, ad: false, answer: false, notice: false, class_mail: false, tob_mail: false, rocket_mail: false, newretail_mail: false });
    }
    return jsonResp(200, {});
  }

  // 16. 极冷门未缓存的静态资源回源兜底
  try {
    return await fetch(request);
  } catch (e) {
    return new Response('', { status: 404, headers: corsHeaders() });
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', (event) => {
  event.respondWith(handleRequest(event.request));
});
