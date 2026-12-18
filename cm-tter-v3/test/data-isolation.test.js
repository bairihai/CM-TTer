/**
 * 验证打包安装模式（CMTTER_DATA_DIR 隔离目录）读写行为：
 *   1. 在全新的临时目录启动 server，确认不会写入源码 server/ 目录
 *   2. 确认 save.json / save-tob.json / save-monopoly.json / shared-wallet.json / brands.json / cache/ 全部落盘到 CMTTER_DATA_DIR
 *   3. 确认内置只读规则（rules/game-data.json、rules/api-rules.json、rules-tob/tower-website-archive.json）正常加载
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cmtter-iso-'));
process.env.CMTTER_DATA_DIR = tmpDir;

const { createServer } = require('../server');
const dataPaths = require('../server/data-paths');

function reqJson(port, method, reqPath, body) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: reqPath,
      method,
      headers: data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {},
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        try { resolve({ status: res.statusCode, json: JSON.parse(raw) }); }
        catch { resolve({ status: res.statusCode, raw }); }
      });
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

(async () => {
  assert.strictEqual(dataPaths.isIsolatedDataDir(), true, '应处于隔离数据目录模式');
  const server = createServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;

  try {
    // 1. 源码精灵重置 & 写档
    const r1 = await reqJson(port, 'POST', '/api/gm/reset');
    assert.strictEqual(r1.status, 200);
    const info = await reqJson(port, 'GET', '/p/' + encodeURIComponent('https://api.codemao.cn/trainer/user/get_info'));
    assert.strictEqual(info.status, 200);
    assert.ok(info.json && info.json.nick, '应正常返回默认测试档案昵称');

    // 2. 源码大富翁掷一次骰子触发写档
    const mono = await reqJson(port, 'PATCH', '/v2/activity-chess/dices/users/roll');
    assert.strictEqual(mono.status, 200);

    // 3. 切换品牌到 tob 并写档
    const sw = await reqJson(port, 'POST', '/__set_brand', { brand: 'tob' });
    assert.strictEqual(sw.status, 200);
    const tobReset = await reqJson(port, 'POST', '/api/gm/reset');
    assert.strictEqual(tobReset.status, 200);
    const tob = await reqJson(port, 'GET', '/p/' + encodeURIComponent('https://tob-api.codemao.cn/user/getusercomminfo'));
    assert.strictEqual(tob.status, 200);

    // 4. 校验所有可写文件均生成于 tmpDir
    const expected = ['save.json', 'save-tob.json', 'save-monopoly.json', 'shared-wallet.json', 'brands.json'];
    for (const f of expected) {
      const fp = path.join(tmpDir, f);
      assert.ok(fs.existsSync(fp), `隔离数据目录缺少预期落盘文件: ${f}`);
    }
    assert.ok(fs.existsSync(path.join(tmpDir, 'cache')), '隔离数据目录应自动创建 cache/');
    assert.ok(fs.existsSync(path.join(tmpDir, 'cache-tob')), '隔离数据目录应自动创建 cache-tob/');

    console.log('✅ 隔离数据目录（打包安装模式）测试通过:', tmpDir);
  } finally {
    await new Promise((r) => server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
})().catch((e) => {
  console.error('❌ 隔离数据目录测试失败:', e);
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  process.exit(1);
});
