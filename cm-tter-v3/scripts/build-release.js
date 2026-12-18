/**
 * CM-TTer 规范 Windows 发行构建脚本
 *
 * 产物（全部输出至 cm-tter-v3/dist/）：
 *   1. CM-TTer-Setup-<ver>.exe            — 现代 NSIS 安装程序（自动创建快捷方式，支持自动更新）
 *   2. CM-TTer-Setup-<ver>.exe.blockmap   — 差分更新块索引（供 electron-updater 使用）
 *   3. latest.yml                         — 自动更新清单（供 electron-updater 使用）
 *   4. CM-TTer-<ver>-win-x64-portable.zip — 免安装便携绿色版（自带 portable.flag，数据存在同级 CM-TTer-Data/）
 *   5. SHA256SUMS.txt                     — 发行文件 SHA-256 校验表
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { execFileSync, spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const VERSION = pkg.version;

/**
 * 规避 Windows 非管理员/未开开发者模式下 7za 解压 winCodeSign-2.6.0.7z 中
 * 无用的 darwin/ macOS 符号链接失败（exit 2）的经典问题：
 * 提前将 winCodeSign-2.6.0 解压到 electron-builder 缓存目录（排除 darwin/），
 * 完整保留 rcedit-x64.exe 为 CM-TTer.exe 写入高清图标与版本元数据。
 */
function ensureWinCodeSignCache() {
  if (process.platform !== 'win32') return;
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const cacheRoot = path.join(localAppData, 'electron-builder', 'Cache', 'winCodeSign');
  const targetDir = path.join(cacheRoot, 'winCodeSign-2.6.0');
  const rceditExe = path.join(targetDir, 'rcedit-x64.exe');
  if (fs.existsSync(rceditExe)) return;

  const sevenBin = require('7zip-bin');
  fs.mkdirSync(cacheRoot, { recursive: true });
  const mirror = (process.env.ELECTRON_BUILDER_BINARIES_MIRROR || 'https://github.com/electron-userland/electron-builder-binaries/releases/download/').replace(/\/?$/, '/');
  const url = `${mirror}winCodeSign-2.6.0/winCodeSign-2.6.0.7z`;
  const archive = path.join(cacheRoot, 'winCodeSign-2.6.0.7z');

  if (!fs.existsSync(archive)) {
    console.log(`[build-release] 预下载 winCodeSign-2.6.0: ${url}`);
    execFileSync('curl.exe', ['-fL', '-sS', '--ssl-no-revoke', '-o', archive, url], { stdio: 'inherit' });
  }
  console.log('[build-release] 预解压 winCodeSign-2.6.0（排除 darwin 符号链接）...');
  fs.mkdirSync(targetDir, { recursive: true });
  execFileSync(sevenBin.path7za, ['x', '-bd', '-y', '-x!darwin', archive, `-o${targetDir}`], { stdio: 'inherit' });
}

function run(cmd, args, opts = {}) {
  console.log(`\n> ${cmd} ${args.join(' ')}`);
  const res = spawnSync(cmd, args, {
    cwd: ROOT,
    stdio: 'inherit',
    shell: process.platform === 'win32',
    ...opts,
  });
  if (res.status !== 0) {
    throw new Error(`命令执行失败 (exit=${res.status}): ${cmd} ${args.join(' ')}`);
  }
}

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  const buf = Buffer.alloc(1024 * 1024);
  try {
    let bytesRead;
    while ((bytesRead = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      hash.update(buf.subarray(0, bytesRead));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

function main() {
  console.log(`=== 构建 CM-TTer v${VERSION} Windows 发行版 ===`);

  // 1. 清理旧 dist，并确保 Windows winCodeSign 缓存就绪
  if (fs.existsSync(DIST)) {
    fs.rmSync(DIST, { recursive: true, force: true });
  }
  ensureWinCodeSignCache();

  // 2. 用 electron-builder 生成 NSIS 安装程序 + latest.yml + blockmap + win-unpacked
  run('npx', ['electron-builder', '--win', 'nsis', 'dir', '--x64', '--publish', 'never']);

  // 3. 基于 win-unpacked 构造规范便携绿色版 zip（内置 portable.flag）
  const unpackedDir = path.join(DIST, 'win-unpacked');
  if (!fs.existsSync(unpackedDir)) {
    throw new Error('未找到 dist/win-unpacked，无法构建便携版');
  }
  const portableStageRoot = path.join(DIST, '_portable-stage');
  const portableFolderName = `CM-TTer-${VERSION}-win-x64-portable`;
  const portableDir = path.join(portableStageRoot, portableFolderName);
  fs.mkdirSync(portableStageRoot, { recursive: true });
  fs.cpSync(unpackedDir, portableDir, { recursive: true });
  fs.writeFileSync(
    path.join(portableDir, 'portable.flag'),
    'CM-TTer Portable Mode Marker — Data will be stored in ./CM-TTer-Data/\n',
    'utf8'
  );

  const portableZipName = `${portableFolderName}.zip`;
  const portableZipPath = path.join(DIST, portableZipName);

  // 优先使用 7za（electron-builder 自带 7zip-bin）以获得高压缩率与高速打包
  let packedWith7z = false;
  try {
    const sevenBin = require('7zip-bin');
    if (sevenBin && sevenBin.path7za && fs.existsSync(sevenBin.path7za)) {
      execFileSync(sevenBin.path7za, ['a', '-tzip', '-mx=7', portableZipPath, portableFolderName], {
        cwd: portableStageRoot,
        stdio: 'inherit',
      });
      packedWith7z = true;
    }
  } catch (e) {
    console.log('[build-release] 7zip-bin 不可用，回退 PowerShell Compress-Archive:', e.message);
  }
  if (!packedWith7z) {
    run('powershell', [
      '-NoProfile',
      '-Command',
      `Compress-Archive -Path "${portableDir}" -DestinationPath "${portableZipPath}" -Force`,
    ]);
  }
  fs.rmSync(portableStageRoot, { recursive: true, force: true });

  // 4. 校验关键产物并生成 SHA256SUMS.txt
  const setupExeName = `CM-TTer-Setup-${VERSION}.exe`;
  const blockmapName = `${setupExeName}.blockmap`;
  const latestYmlName = 'latest.yml';
  const expectedFiles = [setupExeName, blockmapName, latestYmlName, portableZipName];
  for (const name of expectedFiles) {
    const fp = path.join(DIST, name);
    if (!fs.existsSync(fp)) {
      throw new Error(`缺少预期构建产物: ${fp}`);
    }
  }

  const checksumTargets = [setupExeName, portableZipName];
  const lines = checksumTargets.map((name) => {
    const hash = sha256File(path.join(DIST, name));
    return `${hash}  ${name}`;
  });
  fs.writeFileSync(path.join(DIST, 'SHA256SUMS.txt'), lines.join('\n') + '\n', 'utf8');

  console.log('\n=== 构建完成，发行产物清单 ===');
  for (const name of [...expectedFiles, 'SHA256SUMS.txt']) {
    const st = fs.statSync(path.join(DIST, name));
    console.log(`  ${name.padEnd(42)} ${(st.size / 1048576).toFixed(2)} MB`);
  }
}

main();
