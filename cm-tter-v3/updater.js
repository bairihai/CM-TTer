/**
 * CM-TTer 现代自动更新器
 *
 * - NSIS 安装版（app.isPackaged && 非便携模式）：
 *     使用 electron-updater 对接 GitHub Releases（bairihai/CM-TTer）
 *     支持静默检查、面板内下载进度条、校验与一键重启安装。
 * - 便携绿色版（存在 PORTABLE_EXECUTABLE_DIR 或 portable.flag）或源码开发模式：
 *     通过 GitHub Releases API 轻量比对语义化版本，提示并一键跳转最新 Release 页面。
 */

const https = require('https');
const fs = require('fs');
const path = require('path');

const REPO_OWNER = 'bairihai';
const REPO_NAME = 'CM-TTer';
const RELEASES_URL = `https://github.com/${REPO_OWNER}/${REPO_NAME}/releases/latest`;
const API_LATEST_URL = `https://api.github.com/repos/${REPO_OWNER}/${REPO_NAME}/releases/latest`;

function parseSemver(v) {
  const m = String(v || '').trim().replace(/^v/i, '').match(/^(\d+)\.(\d+)\.(\d+)/);
  if (!m) return [0, 0, 0];
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function isNewerVersion(remoteVer, localVer) {
  const r = parseSemver(remoteVer);
  const l = parseSemver(localVer);
  for (let i = 0; i < 3; i++) {
    if (r[i] !== l[i]) return r[i] > l[i];
  }
  return false;
}

function fetchLatestGithubRelease(timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    const req = https.get(API_LATEST_URL, {
      headers: {
        'User-Agent': `CM-TTer-Updater`,
        'Accept': 'application/vnd.github+json',
      },
      timeout: timeoutMs,
    }, (res) => {
      if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        return reject(new Error(`Redirect ${res.statusCode}`));
      }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        if (res.statusCode !== 200) {
          return reject(new Error(`GitHub API HTTP ${res.statusCode}`));
        }
        try {
          const json = JSON.parse(raw);
          resolve({
            version: String(json.tag_name || '').replace(/^v/i, ''),
            tagName: json.tag_name || '',
            releaseName: json.name || json.tag_name || '',
            releaseUrl: json.html_url || RELEASES_URL,
            publishedAt: json.published_at || '',
          });
        } catch (e) {
          reject(new Error('解析更新信息失败'));
        }
      });
    });
    req.on('timeout', () => { req.destroy(); reject(new Error('连接 GitHub 超时')); });
    req.on('error', (err) => reject(err));
  });
}

function isPortableRuntime(app) {
  if (process.env.PORTABLE_EXECUTABLE_DIR) return true;
  if (!app.isPackaged) return false;
  try {
    const exeDir = path.dirname(app.getPath('exe'));
    return fs.existsSync(path.join(exeDir, 'portable.flag'));
  } catch (e) {
    return false;
  }
}

function createUpdater({ app, getMainWindow, beforeInstall }) {
  const currentVersion = app.getVersion();
  const portable = isPortableRuntime(app);
  const canAutoInstall = app.isPackaged && !portable;

  let autoUpdater = null;
  if (canAutoInstall) {
    try {
      ({ autoUpdater } = require('electron-updater'));
      autoUpdater.autoDownload = false;
      autoUpdater.autoInstallOnAppQuit = true;
      autoUpdater.allowPrerelease = false;
    } catch (e) {
      console.log('[updater] electron-updater 加载失败，降级为手动检查:', e.message);
      autoUpdater = null;
    }
  }

  let state = {
    status: 'idle', // idle | checking | available | not-available | downloading | downloaded | error
    currentVersion,
    latestVersion: null,
    releaseUrl: RELEASES_URL,
    releaseName: '',
    percent: 0,
    bytesPerSecond: 0,
    transferred: 0,
    total: 0,
    canAutoInstall: Boolean(autoUpdater),
    mode: autoUpdater ? 'installer' : (portable ? 'portable' : 'dev'),
    message: '',
    silent: false,
  };

  function emitState(patch) {
    state = Object.assign({}, state, patch);
    const win = typeof getMainWindow === 'function' ? getMainWindow() : null;
    if (win && !win.isDestroyed() && win.webContents) {
      win.webContents.send('update-status', state);
    }
    return state;
  }

  if (autoUpdater) {
    autoUpdater.on('checking-for-update', () => {
      emitState({ status: 'checking', message: '正在检查更新…' });
    });
    autoUpdater.on('update-available', (info) => {
      const ver = info && info.version ? info.version : '';
      emitState({
        status: 'available',
        latestVersion: ver,
        releaseName: (info && info.releaseName) || (ver ? `v${ver}` : ''),
        releaseUrl: ver ? `https://github.com/${REPO_OWNER}/${REPO_NAME}/releases/tag/v${ver}` : RELEASES_URL,
        message: `发现新版本 v${ver}`,
        silent: false,
      });
    });
    autoUpdater.on('update-not-available', (info) => {
      const ver = (info && info.version) || currentVersion;
      emitState({
        status: 'not-available',
        latestVersion: ver,
        message: `已是最新版本 v${currentVersion}`,
      });
    });
    autoUpdater.on('download-progress', (p) => {
      emitState({
        status: 'downloading',
        percent: Math.round((p && p.percent) || 0),
        bytesPerSecond: (p && p.bytesPerSecond) || 0,
        transferred: (p && p.transferred) || 0,
        total: (p && p.total) || 0,
        message: `正在下载更新 ${Math.round((p && p.percent) || 0)}%…`,
        silent: false,
      });
    });
    autoUpdater.on('update-downloaded', (info) => {
      const ver = (info && info.version) || state.latestVersion || '';
      emitState({
        status: 'downloaded',
        latestVersion: ver,
        percent: 100,
        message: `新版本 v${ver} 已下载就绪，重启后自动完成更新（存档完整保留）`,
        silent: false,
      });
    });
    autoUpdater.on('error', (err) => {
      const msg = (err && err.message) ? err.message.split('\n')[0] : '检查更新失败';
      console.log('[updater] error:', msg);
      emitState({
        status: 'error',
        message: `更新服务暂不可达：${msg}`,
      });
    });
  }

  async function checkForUpdates({ silent = false } = {}) {
    if (state.status === 'checking' || state.status === 'downloading') {
      return state;
    }
    emitState({ status: 'checking', silent, message: '正在检查更新…' });

    if (autoUpdater) {
      try {
        await autoUpdater.checkForUpdates();
        return state;
      } catch (e) {
        return emitState({
          status: 'error',
          silent,
          message: `检查更新失败：${(e && e.message) ? e.message.split('\n')[0] : '网络异常'}`,
        });
      }
    }

    // 便携版 / 开发模式：走 GitHub Releases API 比对
    try {
      const latest = await fetchLatestGithubRelease();
      if (latest.version && isNewerVersion(latest.version, currentVersion)) {
        return emitState({
          status: 'available',
          latestVersion: latest.version,
          releaseName: latest.releaseName,
          releaseUrl: latest.releaseUrl,
          message: `发现新版本 v${latest.version}`,
          silent: false,
        });
      }
      return emitState({
        status: 'not-available',
        latestVersion: latest.version || currentVersion,
        releaseUrl: latest.releaseUrl,
        message: `已是最新版本 v${currentVersion}`,
        silent,
      });
    } catch (e) {
      return emitState({
        status: 'error',
        silent,
        message: `无法连接 GitHub：${(e && e.message) || '网络异常'}`,
      });
    }
  }

  async function downloadUpdate() {
    if (!autoUpdater) {
      return { ok: false, fallbackUrl: state.releaseUrl || RELEASES_URL };
    }
    try {
      emitState({ status: 'downloading', percent: 0, message: '准备下载更新…', silent: false });
      await autoUpdater.downloadUpdate();
      return { ok: true };
    } catch (e) {
      emitState({
        status: 'error',
        silent: false,
        message: `下载失败：${(e && e.message) ? e.message.split('\n')[0] : '网络异常'}`,
      });
      return { ok: false, error: e && e.message, fallbackUrl: state.releaseUrl || RELEASES_URL };
    }
  }

  async function quitAndInstall() {
    if (!autoUpdater || state.status !== 'downloaded') {
      return { ok: false, error: '尚未下载完成' };
    }
    try {
      if (typeof beforeInstall === 'function') {
        await beforeInstall();
      }
    } catch (e) { /* ignore */ }
    setImmediate(() => {
      autoUpdater.quitAndInstall(false, true);
    });
    return { ok: true };
  }

  return {
    getState: () => state,
    checkForUpdates,
    downloadUpdate,
    quitAndInstall,
    RELEASES_URL,
  };
}

module.exports = {
  createUpdater,
  isPortableRuntime,
  RELEASES_URL,
};
