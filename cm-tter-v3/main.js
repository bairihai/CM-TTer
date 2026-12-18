/**
 * cm-tter-v3 主进程
 *
 * 做三件事，都很简单：
 *   1. 启动本地 HTTP 服务器（server/index.js），固定在 127.0.0.1:28553
 *   2. 打开控制面板窗口，加载本地 /__panel
 *   3. 用户点"打开游戏"时新建游戏窗口，
 *      webRequest.onBeforeRequest 把所有请求重写到 http://127.0.0.1:28553/p/<原URL>
 *
 * 没有 multi-mode 分支，没有复杂判断。所有"怎么处理请求"的决策都在 server/index.js。
 */

const { app, BrowserWindow, ipcMain, shell } = require('electron');
const path = require('path');
const net = require('net');
const fs = require('fs');
const { createUpdater, isPortableRuntime, RELEASES_URL } = require('./updater');

const LOCAL_HOST = '127.0.0.1';
const LOCAL_PORT = 28553;

// 单实例锁：重复双击快捷方式时聚焦现有窗口，防止端口冲突
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
}

// 必须在 require('./server') 之前确定可写数据目录：
//   - 安装版（NSIS）: %APPDATA%\CM-TTer\data（升级版本时存档与缓存完整保留）
//   - 便携绿色版    : <exe同级>\CM-TTer-Data（可随身拷贝带走）
//   - 源码开发模式  : 维持原 .electron-data 与 server/ 目录
const IS_PORTABLE = isPortableRuntime(app);
let USER_DATA_ROOT;
if (app.isPackaged) {
  if (IS_PORTABLE) {
    const portableBase = process.env.PORTABLE_EXECUTABLE_DIR || path.dirname(app.getPath('exe'));
    USER_DATA_ROOT = path.join(portableBase, 'CM-TTer-Data');
    app.setPath('userData', path.join(USER_DATA_ROOT, 'electron-profile'));
    process.env.CMTTER_DATA_DIR = path.join(USER_DATA_ROOT, 'server-data');
  } else {
    USER_DATA_ROOT = app.getPath('userData');
    process.env.CMTTER_DATA_DIR = path.join(USER_DATA_ROOT, 'data');
  }
  try { fs.mkdirSync(process.env.CMTTER_DATA_DIR, { recursive: true }); } catch (e) {}
} else {
  const APP_DATA_DIR = path.join(__dirname, '.electron-data');
  try { fs.mkdirSync(APP_DATA_DIR, { recursive: true }); } catch (e) {}
  app.setPath('userData', APP_DATA_DIR);
  USER_DATA_ROOT = path.join(__dirname, 'server');
}

const { createServer } = require('./server');
const brandConfig = require('./server/brand-config');
const dataPaths = require('./server/data-paths');

// 应用图标（优先打包内置的 build/icon.png，开发模式回退 readme/icon.png）
const ICON_PATH = fs.existsSync(path.join(__dirname, 'build', 'icon.png'))
  ? path.join(__dirname, 'build', 'icon.png')
  : path.join(__dirname, '..', 'readme', 'icon.png');

let mainWindow = null;
let gameWindow = null;
let monopolyWindow = null;
let localServer = null;
let updater = null;

// 当前品牌（启动时从 brands.json 读取，运行时可通过 set-brand IPC 切换）
let currentBrand = brandConfig.getCurrentBrand();
if (!currentBrand) {
  // brands.json 损坏时降级到 trainer
  currentBrand = {
    id: 'trainer',
    name: '源码精灵',
    logo: '🎮',
    version: 'v3',
    entryUrl: 'https://trainer-pc.codemao.cn/',
    windowTitle: { direct: '源码精灵 - 官方版', offline: '源码精灵 - 私服' },
    hasPrivateServer: true,
  };
}

// --- 全局诊断监听（用于排查窗口异常关闭/崩溃） ---
process.on('uncaughtException', (err) => {
  console.error('[main] uncaughtException:', err && err.stack ? err.stack : err);
});
process.on('unhandledRejection', (reason) => {
  console.error('[main] unhandledRejection:', reason);
});
app.on('child-process-gone', (_e, details) => {
  console.error('[main] child-process-gone:', JSON.stringify(details));
});
app.on('render-process-gone', (_e, webContents, details) => {
  console.error('[main] render-process-gone:', JSON.stringify(details), 'url=', webContents.getURL());
});

// 虚拟时间配置（由控制面板设置，默认启用 = 下一个周日 20:30）
let vtimeConfig = {
  enable: true,
  mode: 'next-sunday-2030', // 'fixed' | 'next-sunday-2030'
  target: '', // ISO 字符串，mode=fixed 时使用
};

function startLocalServer() {
  return new Promise((resolve, reject) => {
    try {
      // 注入环境变量，供 server/index.js 中的 patchScript 使用
      process.env.LOCAL_HOST = LOCAL_HOST;
      process.env.LOCAL_PORT = String(LOCAL_PORT);
      localServer = createServer();
      localServer.on('error', (err) => {
        console.error('[main] server error:', err.message);
        localServer = null;
        reject(err);
      });
      localServer.listen(LOCAL_PORT, LOCAL_HOST, () => {
        console.log(`[main] local server listening on http://${LOCAL_HOST}:${LOCAL_PORT}`);
        resolve();
      });
    } catch (e) {
      reject(e);
    }
  });
}

// 停止本地私服服务器（允许随时启停）
function stopLocalServer() {
  return new Promise((resolve) => {
    if (!localServer) {
      resolve({ ok: true, alreadyStopped: true });
      return;
    }
    const server = localServer;   // 保存引用
    localServer = null;            // 立即标记为 null，阻止重复停止/启动
    server.close(() => {
      console.log('[main] local server stopped');
      resolve({ ok: true, alreadyStopped: false });
    });
  });
}

function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 960,
    height: 680,
    minWidth: 720,
    minHeight: 540,
    autoHideMenuBar: true,
    title: 'CM-TTer · ' + currentBrand.name + (currentBrand.version ? ' ' + currentBrand.version : ''),
    icon: ICON_PATH,
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false,
    },
  });

  // 先检测私服是否在运行，决定加载哪个页面
  const socket = new net.Socket();
  socket.setTimeout(500);
  socket.on('connect', () => {
    socket.destroy();
    // 私服在运行，加载在线面板
    mainWindow.loadURL(`http://${LOCAL_HOST}:${LOCAL_PORT}/__panel`);
  });
  socket.on('timeout', () => {
    socket.destroy();
    // 私服未运行，加载离线提示页
    mainWindow.loadFile(path.join(__dirname, 'offline.html'));
  });
  socket.on('error', () => {
    socket.destroy();
    // 私服未运行，加载离线提示页
    mainWindow.loadFile(path.join(__dirname, 'offline.html'));
  });
  socket.connect(LOCAL_PORT, LOCAL_HOST);

  mainWindow.on('closed', () => {
    console.log('[main] mainWindow closed');
    mainWindow = null;
    if (gameWindow && !gameWindow.isDestroyed()) {
      gameWindow.close();
    }
  });
  mainWindow.webContents.on('render-process-gone', (_e, details) => {
    console.error('[main] mainWindow render-process-gone:', JSON.stringify(details));
  });
  mainWindow.on('close', (e) => {
    console.log('[main] mainWindow close event, defaultPrevented=', e.defaultPrevented);
  });
}

function openGameWindow(mode) {
  const effectiveMode = mode || 'offline';
  const isDirect = effectiveMode === 'direct';

  if (gameWindow && !gameWindow.isDestroyed()) {
    gameWindow.focus();
    return;
  }

  // 把虚拟时间配置写入环境变量，preload.js 会读取
  process.env.CM_VTIME_ENABLE = vtimeConfig.enable ? '1' : '0';
  process.env.CM_VTIME_MODE = vtimeConfig.mode;
  process.env.CM_VTIME_TARGET = vtimeConfig.target || '';

  gameWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    autoHideMenuBar: true,
    title: isDirect ? currentBrand.windowTitle.direct : currentBrand.windowTitle.offline,
    icon: ICON_PATH,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: false, // 必须关闭，否则 preload 修改的 Date 在隔离上下文，游戏页面看不到
      preload: path.join(__dirname, 'preload.js'),
      // 用独立 partition session，让游戏窗口的 webRequest/cookie/storage
      // 与控制面板窗口完全隔离，避免互相影响（特别是 webRequest 注册在
      // session 上，若共享 default session 会波及控制面板窗口）
      partition: 'persist:game',
    },
  });

  // 双通道彻底分离（井水不犯河水）：
  //   直连模式 → /d/<原URL>  只做 CORS + 透明代理 + 录制，跳过 mock/catch-all/game-server
  //   私服模式 → /p/<原URL>  走完整私服逻辑：game-server → 缓存 → mock → catch-all → 静态 → 代理
  // 两种模式都加载 preload.js（虚拟时间防沉迷保留）
  const proxyBase = `http://${LOCAL_HOST}:${LOCAL_PORT}`;
  const prefix = isDirect ? '/d/' : '/p/';
  let activeEntryOrigin = null;
  try { activeEntryOrigin = new URL(currentBrand.entryUrl).origin; } catch (e) {}

  // 游戏内跨端跳转（源码精灵 ↔ 通天塔）时同步更新相对路径基准与窗口标题
  function syncActiveBrandByUrl(rawUrl) {
    if (isDirect) return;
    try {
      const u = new URL(rawUrl);
      const host = (u.hostname || '').toLowerCase();
      const pn = (u.pathname || '/').toLowerCase();
      if (pn !== '/' && pn !== '' && pn !== '/index.html') return;
      let targetId = null;
      if (host === 'tob.codemao.cn') targetId = 'tob';
      else if (host === 'trainer-pc.codemao.cn') targetId = 'trainer';
      if (!targetId) return;
      const targetBrand = brandConfig.getBrandById(targetId);
      if (targetBrand) {
        activeEntryOrigin = new URL(targetBrand.entryUrl).origin;
        if (currentBrand.id !== targetId) {
          currentBrand = targetBrand;
          if (gameWindow && !gameWindow.isDestroyed()) {
            gameWindow.setTitle(targetBrand.windowTitle.offline);
          }
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.setTitle('CM-TTer · ' + targetBrand.name + (targetBrand.version ? ' ' + targetBrand.version : ''));
          }
          console.log(`[main] 游戏内跨端跳转：已同步切换主进程品牌 → ${targetBrand.name} (${targetId})`);
        }
      }
    } catch (e) {}
  }

  // 把原始 URL 编码为代理通道 URL，但保留 hash（#/xxx）原样拼在末尾。
  // 关键：hash 不能 encode 进路径——tower 等页面是 hash 路由的 SPA，
  // iframe src 形如 <origin>/tower/#/problemContent，若把 # 编码成 %23，
  // 浏览器认为该 iframe 没有 hash → SPA 读不到路由 → 回落默认首页 →
  // problemContent 组件不挂载 → 不给游戏发 init 消息 → 答题面板永远空白。
  // hash 不会随 HTTP 请求发给服务器，服务端 /p/ 解析不受影响。
  function toProxyUrl(rawUrl) {
    const hashIdx = rawUrl.indexOf('#');
    const hash = hashIdx !== -1 ? rawUrl.substring(hashIdx) : '';
    const noHash = hashIdx !== -1 ? rawUrl.substring(0, hashIdx) : rawUrl;
    return `${proxyBase}${prefix}${encodeURIComponent(noHash)}${hash}`;
  }

  // 品牌配置 directProxy：直连模式是否走本地代理
  //   true  → 走 /d/ 代理（用于录制真实 API 响应，trainer 用）
  //   false → 浏览器直接访问官方服务器（tob 用，因为 tob-api 服务器对代理敏感：
  //           Node.js 的 TLS 指纹和 Chromium 不同，会被服务器风控拒绝返回 403/400）
  //   默认 true（向后兼容）
  const directProxy = currentBrand.directProxy !== false;

  if (isDirect && !directProxy) {
    // 直连模式 + 该品牌不走代理：浏览器直接加载 entryUrl，所有请求放行
    // 虚拟时间通过 preload.js 注入（不依赖代理）
    // 录制功能在直连模式下不可用，需切换到私服模式使用本地 mock
    gameWindow.webContents.session.webRequest.onBeforeRequest(
      { urls: ['*://*/*'] },
      (details, cb) => cb({ cancel: false })
    );
    console.log(`[main] 直连模式（无代理）：浏览器直接访问 ${activeEntryOrigin}`);
  } else {
    gameWindow.webContents.session.webRequest.onBeforeRequest(
      { urls: ['*://*/*'] },
      (details, cb) => {
        // 已经是代理通道的请求（/p/ /d/ /__ 等）放行
        if (details.url.startsWith(proxyBase + '/p/') ||
            details.url.startsWith(proxyBase + '/d/') ||
            details.url.startsWith(proxyBase + '/__') ||
            details.url.startsWith(proxyBase + '/api/')) {
          return cb({ cancel: false });
        }
        // 相对路径请求：host 是本地 server 但不是 /p/ /d/ /__ /api 前缀
        if (details.url.startsWith(proxyBase)) {
          const relPath = details.url.substring(proxyBase.length);
          const targetUrl = activeEntryOrigin + relPath;
          return cb({ redirectURL: toProxyUrl(targetUrl) });
        }
        if (!details.url.startsWith('http')) {
          return cb({ cancel: false });
        }
        // 感知游戏内跨端跳转（源码精灵 ↔ 通天塔），同步更新相对路径基准与窗口标题
        syncActiveBrandByUrl(details.url);
        // 直连模式：非 codemao.cn 域放行（避免 beacon.tingyun.com 等第三方域代理失败）
        if (isDirect) {
          try {
            const u = new URL(details.url);
            const host = u.hostname || '';
            if (host !== 'codemao.cn' && !host.endsWith('.codemao.cn')) {
              return cb({ cancel: false });
            }
          } catch (e) {
            return cb({ cancel: false });
          }
        }
        const encoded = toProxyUrl(details.url);
        cb({ redirectURL: encoded });
      }
    );
    console.log(`[main] ${isDirect ? '直连' : '私服'}模式：请求重写到 ${prefix} 通道${isDirect ? '（仅同源 ' + activeEntryOrigin + '）' : ''}`);
  }

  // 把控制台输出打到主进程，便于调试
  gameWindow.webContents.on('console-message', (_e, level, message) => {
    const isError = level === 3 || level === 'error';
    const isWarn = level === 2 || level === 'warning';
    const prefix = isError ? '[game-err]' : isWarn ? '[game-warn]' : '[game]';
    const short = message.length > 500 ? message.substring(0, 500) + '...' : message;
    console.log(prefix, short);
  });

  gameWindow.webContents.on('did-start-loading', () => {
    console.log('[main] game did-start-loading');
  });
  gameWindow.webContents.on('did-finish-load', () => {
    console.log('[main] game did-finish-load');
  });
  gameWindow.webContents.on('did-fail-load', (_e, errorCode, errorDescription, validatedURL) => {
    if (errorCode === -3) return;
    console.log(`[main] did-fail-load: code=${errorCode} desc=${errorDescription} url=${validatedURL}`);
  });

  // 直连模式且走 /d/ 代理时，打开游戏窗口即自动开始录制（README 承诺的"自动抓包录制"）。
  // 关窗自动停止；录制数据保留在服务器内存，回面板点「生成规则」即可转为 mock 规则。
  // directProxy=false 的品牌（如 tob）直连时不经过本地服务器，录制无意义，跳过。
  const autoRecord = isDirect && directProxy;
  if (autoRecord) {
    httpPost('/__record/start').then(() => {
      console.log('[main] 直连模式：已自动开始录制（关窗时自动停止）');
    });
  }

  gameWindow.loadURL(currentBrand.entryUrl);

  gameWindow.webContents.on('render-process-gone', (_e, details) => {
    console.error('[main] gameWindow render-process-gone:', JSON.stringify(details));
  });
  gameWindow.on('close', (e) => {
    console.log('[main] gameWindow close event, defaultPrevented=', e.defaultPrevented);
    console.log('[main] gameWindow close stack:', new Error().stack);
  });
  gameWindow.on('closed', () => {
    console.log('[main] gameWindow closed');
    gameWindow = null;
    // 与开窗时的自动开始录制配对：关窗即停止，录制条数在面板实时可见
    if (autoRecord) {
      httpPost('/__record/stop').then((r) => {
        console.log(`[main] 直连模式：已自动停止录制，共 ${r && typeof r.count === 'number' ? r.count : '?'} 条`);
      });
    }
  });
}

// --- IPC（给控制面板用） ---

ipcMain.on('open-game', (_e, mode) => openGameWindow(mode));

// 获取/设置虚拟时间配置
ipcMain.handle('get-vtime', async () => {
  return Object.assign({}, vtimeConfig);
});

ipcMain.handle('set-vtime', async (_e, cfg) => {
  vtimeConfig = {
    enable: !!cfg.enable,
    mode: cfg.mode === 'fixed' ? 'fixed' : 'next-sunday-2030',
    target: cfg.target || '',
  };
  // 如果游戏窗口已打开，需要重新加载才能让新 preload 生效
  if (gameWindow && !gameWindow.isDestroyed()) {
    gameWindow.webContents.reload();
  }
  return { ok: true, config: vtimeConfig };
});

// 计算虚拟时间预览（和 preload.js 逻辑一致）
function computeVtimePreview() {
  if (!vtimeConfig.enable) {
    return { enabled: false, mode: vtimeConfig.mode, target: vtimeConfig.target, timeStr: '(已禁用)', timestamp: 0 };
  }
  const OrigDate = Date;
  if (vtimeConfig.mode === 'fixed' && vtimeConfig.target) {
    const t = new OrigDate(vtimeConfig.target).getTime();
    return { enabled: true, mode: 'fixed', target: vtimeConfig.target, timeStr: new OrigDate(t).toLocaleString('zh-CN'), timestamp: t };
  }
  // next-sunday-2030
  const now = new OrigDate();
  const day = now.getDay();
  const hour = now.getHours();
  const min = now.getMinutes();
  let days;
  if (day === 0) {
    if (hour < 20 || (hour === 20 && min < 30)) days = 0;
    else days = 7;
  } else {
    days = 7 - day;
  }
  const target = new OrigDate(now.getFullYear(), now.getMonth(), now.getDate() + days, 20, 30, 0, 0);
  return { enabled: true, mode: 'next-sunday-2030', target: '', timeStr: target.toLocaleString('zh-CN'), timestamp: target.getTime() };
}

ipcMain.handle('get-vtime-preview', async () => {
  return computeVtimePreview();
});

ipcMain.on('open-devtools', () => {
  if (gameWindow && !gameWindow.isDestroyed()) gameWindow.webContents.openDevTools();
});

// --- 录制相关 IPC ---
function httpGet(path) {
  return new Promise((resolve) => {
    const http = require('http');
    const req = http.get(`http://${LOCAL_HOST}:${LOCAL_PORT}${path}`, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => {
        try { resolve(JSON.parse(data)); } catch (e) { resolve({ error: e.message }); }
      });
    });
    req.on('error', (e) => resolve({ error: e.message }));
  });
}

ipcMain.handle('get-rec-status', async () => httpGet('/__record/status'));
ipcMain.handle('get-contracts', async () => httpGet('/__record/contracts'));
ipcMain.handle('get-flow', async () => httpGet('/__record/flow'));

// 清空录制数据
function httpPost(path) {
  return new Promise((resolve) => {
    const http = require('http');
    const body = '{}';
    const req = http.request({
      hostname: LOCAL_HOST,
      port: LOCAL_PORT,
      path,
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
    }, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => {
        try { resolve(JSON.parse(data)); } catch (e) { resolve({ error: e.message }); }
      });
    });
    req.on('error', (e) => resolve({ error: e.message }));
    req.write(body);
    req.end();
  });
}

ipcMain.handle('clear-recording', async () => httpPost('/__record/clear'));

// 未录制 API 列表
ipcMain.handle('get-catchall', async () => httpGet('/__record/catchall'));
ipcMain.handle('clear-catchall', async () => httpPost('/__record/catchall/clear'));

// 读取技术文件内容（供面板展开查看）
ipcMain.handle('get-file-rules', async () => httpGet('/__file/rules'));
ipcMain.handle('get-file-session', async () => httpGet('/__file/session'));

ipcMain.handle('get-status', async () => {
  // 让 Node.js 本地发起一个 /__status 请求，得到状态
  return new Promise((resolve) => {
    const http = require('http');
    const req = http.get(`http://${LOCAL_HOST}:${LOCAL_PORT}/__status`, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => {
        try { resolve(JSON.parse(data)); } catch (e) { resolve({ error: e.message }); }
      });
    });
    req.on('error', (e) => resolve({ error: e.message }));
  });
});

ipcMain.handle('reload-rules', async () => {
  const http = require('http');
  return new Promise((resolve) => {
    const req = http.get(`http://${LOCAL_HOST}:${LOCAL_PORT}/__reload`, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => {
        try { resolve(JSON.parse(data)); } catch (e) { resolve({ error: e.message }); }
      });
    });
    req.on('error', (e) => resolve({ error: e.message }));
  });
});

ipcMain.handle('clear-cache', async () => {
  const http = require('http');
  return new Promise((resolve) => {
    const req = http.get(`http://${LOCAL_HOST}:${LOCAL_PORT}/__cache_clear`, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => {
        try { resolve(JSON.parse(data)); } catch (e) { resolve({ error: e.message }); }
      });
    });
    req.on('error', (e) => resolve({ error: e.message }));
  });
});

ipcMain.handle('get-gm-state', async () => {
  return new Promise((resolve) => {
    const http = require('http');
    const req = http.get(`http://${LOCAL_HOST}:${LOCAL_PORT}/api/gm/state`, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => {
        try { resolve(JSON.parse(data)); } catch (e) { resolve({ error: e.message }); }
      });
    });
    req.on('error', (e) => resolve({ error: e.message }));
  });
});

ipcMain.handle('gm-set', async (_e, patch) => {
  return new Promise((resolve) => {
    const http = require('http');
    const body = JSON.stringify(patch);
    const req = http.request({
      hostname: LOCAL_HOST,
      port: LOCAL_PORT,
      path: '/api/gm/set',
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
    }, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => {
        try { resolve(JSON.parse(data)); } catch (e) { resolve({ error: e.message }); }
      });
    });
    req.on('error', (e) => resolve({ error: e.message }));
    req.write(body);
    req.end();
  });
});

ipcMain.handle('gm-reset', async () => {
  return new Promise((resolve) => {
    const http = require('http');
    const req = http.get(`http://${LOCAL_HOST}:${LOCAL_PORT}/api/gm/reset`, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => {
        try { resolve(JSON.parse(data)); } catch (e) { resolve({ error: e.message }); }
      });
    });
    req.on('error', (e) => resolve({ error: e.message }));
  });
});

// --- 私服控制 IPC ---

// HTTP POST 辅助（带 JSON body），用于主进程调用 server 端的 /__set_brand 等端点
function httpPostJson(p, bodyObj) {
  return new Promise((resolve) => {
    const http = require('http');
    const body = JSON.stringify(bodyObj || {});
    const req = http.request({
      hostname: LOCAL_HOST, port: LOCAL_PORT, path: p, method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
    }, (res) => {
      let d = '';
      res.on('data', c => d += c);
      res.on('end', () => { try { resolve(JSON.parse(d)); } catch (e) { resolve({ error: e.message }); } });
    });
    req.on('error', () => resolve({ error: 'request failed' }));
    req.write(body); req.end();
  });
}

// --- 品牌切换 IPC ---
// 主进程读取 brands.json 返回当前品牌（不依赖 server 是否运行）
ipcMain.handle('get-current-brand', async () => {
  const b = brandConfig.getCurrentBrand();
  if (!b) return { error: 'no brand' };
  return {
    id: b.id,
    name: b.name,
    logo: b.logo,
    version: b.version,
    entryUrl: b.entryUrl,
    hasPrivateServer: !!b.hasPrivateServer,
  };
});

// 返回所有品牌列表（供 UI 渲染切换器）
ipcMain.handle('list-brands', async () => {
  return brandConfig.listBrands();
});

// 切换品牌：调用 server 端 /__set_brand 完成 switchBrand，
// 然后更新主进程内存中的 currentBrand，并关闭当前游戏窗口
ipcMain.handle('set-brand', async (_e, brandId) => {
  const result = await httpPostJson('/__set_brand', { brand: brandId });
  if (!result || !result.ok) {
    return { ok: false, error: (result && result.error) || '切换失败' };
  }
  // 更新主进程内存中的 currentBrand
  currentBrand = brandConfig.getCurrentBrand();
  // 关闭当前游戏窗口（让用户重新打开，以加载新品牌的 entryUrl 和 preload 配置）
  if (gameWindow && !gameWindow.isDestroyed()) {
    gameWindow.close();
  }
  return { ok: true, brand: result.brand };
});

// 主动探测私服是否在运行（TCP connect 探测端口）
ipcMain.handle('check-server', async () => {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    socket.setTimeout(1000);
    socket.on('connect', () => {
      socket.destroy();
      resolve({ running: true, host: LOCAL_HOST, port: LOCAL_PORT });
    });
    socket.on('timeout', () => { socket.destroy(); resolve({ running: false }); });
    socket.on('error', () => { socket.destroy(); resolve({ running: false }); });
    socket.connect(LOCAL_PORT, LOCAL_HOST);
  });
});

// 在主进程中启动本地服务器
ipcMain.handle('start-server', async () => {
  if (localServer) return { ok: true, alreadyRunning: true };
  try {
    await startLocalServer();
    return { ok: true, alreadyRunning: false };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

// 停止本地私服服务器（允许随时停止）
ipcMain.handle('stop-server', async () => {
  return await stopLocalServer();
});

// 用系统默认浏览器打开私服面板
ipcMain.on('open-private-panel', () => {
  shell.openExternal(`http://${LOCAL_HOST}:${LOCAL_PORT}/__private_panel`);
});

// 打开官方原版源码大富翁窗口（直连 octopus-client.codemao.cn/#/activity_center，全程走 /p/ 私服代理）
ipcMain.on('open-official-monopoly', () => {
  if (monopolyWindow && !monopolyWindow.isDestroyed()) {
    monopolyWindow.focus();
    return;
  }
  const proxyBase = `http://${LOCAL_HOST}:${LOCAL_PORT}`;
  const targetOrigin = 'https://octopus-client.codemao.cn';
  const entry = `${proxyBase}/p/${encodeURIComponent(targetOrigin + '/')}#/activity_center`;

  monopolyWindow = new BrowserWindow({
    width: 1280,
    height: 760,
    title: '源码大富翁 · 官方原版前端（CM-TTer 私服）',
    autoHideMenuBar: true,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: false,
      partition: 'persist:monopoly',
      webSecurity: false,
    },
  });
  monopolyWindow.setMenu(null);

  // 关键：octopus-client 的 index.html 检测到 UA 含 "Electron" 时会跳过 window.require=()=>(...) 垫片，
  // 导致 nodeIntegration:false 下 main.js 调 window.require("electron") 直接抛错卡在三点加载动画！
  // 去掉 UA 中的 Electron 标识即可与 Chrome 浏览器直开行为 100% 一致。
  const cleanUA = monopolyWindow.webContents
    .getUserAgent()
    .replace(/\s*Electron\/\S+/gi, '')
    .replace(/\s*cm-tter-v3\/\S+/gi, '');
  monopolyWindow.webContents.setUserAgent(cleanUA);

  monopolyWindow.webContents.session.webRequest.onBeforeRequest(
    { urls: ['*://*/*'] },
    (details, cb) => {
      if (
        details.url.startsWith(proxyBase + '/p/') ||
        details.url.startsWith(proxyBase + '/d/') ||
        details.url.startsWith(proxyBase + '/__') ||
        details.url.startsWith(proxyBase + '/api/') ||
        !details.url.startsWith('http')
      ) {
        return cb({ cancel: false });
      }
      if (details.url.startsWith(proxyBase)) {
        const rel = details.url.substring(proxyBase.length);
        return cb({ redirectURL: `${proxyBase}/p/${encodeURIComponent(targetOrigin + rel)}` });
      }
      const hashIdx = details.url.indexOf('#');
      const hash = hashIdx !== -1 ? details.url.substring(hashIdx) : '';
      const noHash = hashIdx !== -1 ? details.url.substring(0, hashIdx) : details.url;
      cb({ redirectURL: `${proxyBase}/p/${encodeURIComponent(noHash)}${hash}` });
    }
  );

  monopolyWindow.webContents.on('console-message', (_e, level, msg) => {
    if (level >= 2) console.log('[monopoly]', msg.substring(0, 300));
  });

  monopolyWindow.loadURL(entry, { userAgent: cleanUA });
  monopolyWindow.on('closed', () => { monopolyWindow = null; });
});

// 解析 README.md 路径（打包版优先 resources/README.md）
function resolveReadmePath() {
  const candidates = [
    path.join(process.resourcesPath || '', 'README.md'),
    path.join(__dirname, 'README.md'),
    path.join(__dirname, '..', 'README.md'),
  ];
  for (const p of candidates) {
    if (p && fs.existsSync(p)) return p;
  }
  return path.join(__dirname, '..', 'README.md');
}

// 打开文件资源管理器（打包版自动定位到真实可写数据/存档/缓存目录）
ipcMain.on('open-folder', (_e, folderName) => {
  const dataDir = dataPaths.getDataDir();
  const brand = brandConfig.getCurrentBrand();
  const cacheSub = (brand && brand.cacheDir) || 'cache';
  const rulesSub = (brand && brand.rulesDir) || 'rules';
  let target;
  if (folderName === 'data' || folderName === 'server') {
    target = dataDir;
  } else if (folderName === 'rules') {
    target = dataPaths.isIsolatedDataDir()
      ? dataPaths.dataPath(rulesSub)
      : path.join(__dirname, 'server', rulesSub);
  } else if (folderName === 'cache') {
    target = dataPaths.dataPath(cacheSub);
  } else {
    target = dataPaths.isIsolatedDataDir() ? dataDir : path.join(__dirname);
  }
  try {
    if (!fs.existsSync(target)) fs.mkdirSync(target, { recursive: true });
  } catch (e) {}
  shell.openPath(target);
});

// 应用元信息（版本号、运行模式、数据目录、更新状态）
ipcMain.handle('get-app-info', () => ({
  version: app.getVersion(),
  isPackaged: app.isPackaged,
  isPortable: IS_PORTABLE,
  dataDir: dataPaths.getDataDir(),
  releasesUrl: RELEASES_URL,
  updateState: updater ? updater.getState() : null,
}));

// 现代自动更新 IPC
ipcMain.handle('check-for-updates', async (_e, opts) => {
  if (!updater) return { status: 'error', message: '更新模块未就绪' };
  return await updater.checkForUpdates(opts || { silent: false });
});

ipcMain.handle('download-update', async () => {
  if (!updater) return { ok: false, fallbackUrl: RELEASES_URL };
  return await updater.downloadUpdate();
});

ipcMain.handle('install-update', async () => {
  if (!updater) return { ok: false, error: '更新模块未就绪' };
  return await updater.quitAndInstall();
});

ipcMain.on('open-releases-page', (_e, targetUrl) => {
  const safeUrl = (typeof targetUrl === 'string' && targetUrl.startsWith('https://github.com/'))
    ? targetUrl
    : RELEASES_URL;
  shell.openExternal(safeUrl);
});

// 读取项目根目录的 README.md 内容（用于在面板内快速查看）
ipcMain.handle('get-readme', async () => {
  const readmePath = resolveReadmePath();
  try {
    const content = fs.readFileSync(readmePath, 'utf8');
    return { ok: true, content, path: readmePath };
  } catch (e) {
    return { ok: false, error: e.message, path: readmePath };
  }
});

// 在系统文件管理器中高亮显示 README.md
ipcMain.on('show-readme-in-folder', () => {
  const readmePath = resolveReadmePath();
  shell.showItemInFolder(readmePath);
});

// --- 启动 ---

app.on('second-instance', () => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
});

app.whenReady().then(async () => {
  if (!gotSingleInstanceLock) return;

  // 初始化现代自动更新器
  updater = createUpdater({
    app,
    getMainWindow: () => mainWindow,
    beforeInstall: async () => {
      if (gameWindow && !gameWindow.isDestroyed()) gameWindow.destroy();
      if (monopolyWindow && !monopolyWindow.isDestroyed()) monopolyWindow.destroy();
      await stopLocalServer();
    },
  });

  // 随主程序自动启动私服，避免用户每次都需手动点"启动私服"
  // 若启动失败（如端口被 standalone.js 占用），createMainWindow 内的 TCP 探测会兼容此情况
  try {
    await startLocalServer();
    console.log('[main] private server auto-started');
  } catch (e) {
    console.log('[main] private server auto-start failed (will probe existing):', e.message);
  }
  createMainWindow();

  // 启动 4 秒后静默检查一次更新（仅当存在新版本时在面板温和提示）
  setTimeout(() => {
    if (updater) updater.checkForUpdates({ silent: true }).catch(() => {});
  }, 4000);

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
  });
});

app.on('window-all-closed', () => {
  console.log('[main] window-all-closed, platform=', process.platform);
  if (process.platform !== 'darwin') {
    if (localServer) {
      try { localServer.close(); } catch (e) { /* ignore */ }
    }
    app.quit();
  }
});
