/**
 * 私服独立运行入口（不依赖 Electron）
 *
 * 用法：
 *   node standalone.js              # 默认 127.0.0.1:28553
 *   node standalone.js 8080         # 指定端口
 *   node standalone.js 0.0.0.0 8080 # 指定 host 和 port
 *
 * 启动后：
 *   - 私服 API:    http://<host>:<port>/api/*
 *   - 管理面板:    http://<host>:<port>/__private_panel
 *   - 状态查询:    http://<host>:<port>/__status
 *   - GM 状态:     http://<host>:<port>/api/gm/state
 *
 * 可用 curl / Postman / 浏览器直接测试 API。
 */

const { createServer } = require('./server');

// 参数解析：第一个参数是 port，第二个是 host
const PORT = parseInt(process.argv[2] || '28553', 10);
const BIND_HOST = process.argv[3] || '127.0.0.1';

// 注入环境变量，供 server/index.js 中的 patchScript 使用
process.env.LOCAL_HOST = BIND_HOST;
process.env.LOCAL_PORT = String(PORT);

const server = createServer();

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`[standalone] 端口 ${PORT} 已被占用，请换一个端口：node standalone.js <port>`);
  } else {
    console.error('[standalone] 服务器错误:', err.message);
  }
  process.exit(1);
});

server.listen(PORT, BIND_HOST, () => {
  console.log('========================================');
  console.log('  源码精灵私服 - 独立运行模式');
  console.log('========================================');
  console.log(`  API 地址:    http://${BIND_HOST}:${PORT}/api/*`);
  console.log(`  管理面板:    http://${BIND_HOST}:${PORT}/__private_panel`);
  console.log(`  状态查询:    http://${BIND_HOST}:${PORT}/__status`);
  console.log(`  GM 状态:     http://${BIND_HOST}:${PORT}/api/gm/state`);
  console.log('----------------------------------------');
  console.log('  按 Ctrl+C 停止');
  console.log('========================================');
});

// 优雅退出
process.on('SIGINT', () => {
  console.log('\n[standalone] 正在停止...');
  server.close(() => {
    console.log('[standalone] 已停止');
    process.exit(0);
  });
});
