/**
 * 运行时可写数据目录与只读程序资源路径解析
 *
 * - 开发 / 源码运行模式（未设置 CMTTER_DATA_DIR）：
 *     可写目录 === server/（100% 兼容现有本地开发、standalone.js 与 npm test）
 * - 打包安装模式（main.js 在 app.isPackaged 时自动注入 CMTTER_DATA_DIR=%APPDATA%\CM-TTer\data）：
 *     只读内置规则/模板留在 app.asar 内（bundlePath），
 *     存档（save*.json / shared-wallet.json）、品牌状态（brands.json）、
 *     缓存（cache / cache-tob）、录制与用户扩展题库（local-bank.json）
 *     统一落盘到可写用户数据目录（dataPath），避免 asar 只读报错，
 *     并在安装程序覆盖更新版本时完整保留玩家存档与缓存。
 */

const fs = require('fs');
const path = require('path');

const BUNDLE_DIR = __dirname;

function getDataDir() {
  const dir = process.env.CMTTER_DATA_DIR
    ? path.resolve(process.env.CMTTER_DATA_DIR)
    : BUNDLE_DIR;
  try {
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  } catch (e) {
    // 极端权限问题由后续写入逻辑上报
  }
  return dir;
}

function isIsolatedDataDir() {
  return path.resolve(getDataDir()) !== path.resolve(BUNDLE_DIR);
}

function bundlePath(...parts) {
  return path.join(BUNDLE_DIR, ...parts);
}

function dataPath(...parts) {
  return path.join(getDataDir(), ...parts);
}

/**
 * 解析可选用户扩展题库 local-bank.json：
 * 优先查找用户数据目录（支持安装版玩家放入 %APPDATA%\CM-TTer\data\rules\local-bank.json），
 * 其次回退到内置程序目录（兼容开发模式与测试脚本）。
 */
function resolveLocalBankPath(rulesSubdir) {
  const inData = dataPath(rulesSubdir, 'local-bank.json');
  if (fs.existsSync(inData)) return inData;
  const inBundle = bundlePath(rulesSubdir, 'local-bank.json');
  if (fs.existsSync(inBundle)) return inBundle;
  return inData;
}

module.exports = {
  BUNDLE_DIR,
  getDataDir,
  isIsolatedDataDir,
  bundlePath,
  dataPath,
  resolveLocalBankPath,
};
