/**
 * 透明回源代理
 *
 * 把浏览器请求原样转发到真实服务器，并把响应原样 pipe 回客户端。
 *
 * 修复记录：
 * - family: 4 强制 IPv4，避免连接 ::1 (IPv6 localhost)
 * - 超时 30s（静态资源较大）
 * - 过滤 Access-Control-* 头，避免 CORS 冲突
 */

const http = require('http');
const https = require('https');
const url = require('url');

const HTTPS_AGENT = new https.Agent({ keepAlive: true, maxSockets: 64 });
const HTTP_AGENT = new http.Agent({ keepAlive: true, maxSockets: 64 });

// hop-by-hop 头不应该被代理转发
const HOP_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailers',
  'transfer-encoding',
  'upgrade',
  'host',             // 目标服务器自己决定 Host
  'content-length',   // Node.js 会根据 body 重新计算
  'accept-encoding',  // 禁止压缩，便于 Node.js 直接 pipe 原数据
]);

// 响应头 CORS 策略（关键！）
//
// 1. Access-Control-Allow-Origin：必须保留原响应的
//    - WebGL 加载跨源图片时，要求响应里有 ACAO 且值匹配请求源
//    - 如果我们"过滤掉→再在 applyCors 补一个 *"，WebGL 会认为是跨源污染
//    - applyCors 已做去重：若原响应已有 ACAO，不再重复添加
//
// 2. 其他 Access-Control-*：保留原响应的（真实服务器的更精准）
//    - applyCors 去重逻辑：原响应已有 ACAO → 我们不再添加任何 CORS 头
//    - 原响应没有 ACAO → 我们添加自己的一整套 CORS 头兜底
//
// 3. content-length：必须去掉（Node.js 会根据实际 pipe 的字节数自动设）
function filterReqHeaders(headers) {
  const out = {};
  for (const key in headers) {
    if (!headers.hasOwnProperty(key)) continue;
    if (HOP_HEADERS.has(key.toLowerCase())) continue;
    out[key] = headers[key];
  }
  return out;
}

function filterResHeaders(headers) {
  const out = {};
  for (const key in headers) {
    if (!headers.hasOwnProperty(key)) continue;
    const kl = key.toLowerCase();
    if (HOP_HEADERS.has(kl)) continue;
    out[key] = headers[key];
  }
  return out;
}

/**
 * 发起代理请求
 *
 * @param {string} origUrl - 真实服务器 URL
 * @param {object} opts
 * @param {string} opts.method - HTTP method
 * @param {object} opts.headers - 请求头
 * @param {Buffer|string} opts.body - 请求 body
 * @param {function(IncomingMessage)} onResponse - 回调
 * @param {function(Error)} onError - 错误回调
 */
function request(origUrl, opts, onResponse, onError) {
  const method = (opts.method || 'GET').toUpperCase();
  const parsed = url.parse(origUrl);
  const isHttps = parsed.protocol === 'https:';
  const client = isHttps ? https : http;
  const agent = isHttps ? HTTPS_AGENT : HTTP_AGENT;

  // 强制 IPv4，避免连接 ::1 (IPv6 localhost) 导致 ECONNREFUSED
  const family = 4;

  const headers = filterReqHeaders(opts.headers || {});
  if (!headers['user-agent']) {
    headers['user-agent'] = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36';
  }
  headers['accept'] = headers['accept'] || '*/*';

  const reqOpts = {
    hostname: parsed.hostname,
    port: parsed.port || (isHttps ? 443 : 80),
    path: parsed.path,
    method: method,
    headers: headers,
    agent: agent,
    family: family,    // 强制 IPv4
    timeout: 5000,     // 5s 超时（私服模式快速失败，避免挂起）
  };

  const proxyReq = client.request(reqOpts, (proxyRes) => {
    onResponse(proxyRes);
  });

  proxyReq.on('error', (err) => {
    console.error('[proxy] request error:', parsed.hostname, err.message);
    if (typeof onError === 'function') onError(err);
  });

  proxyReq.on('timeout', () => {
    proxyReq.destroy();
    console.error('[proxy] timeout:', parsed.hostname, parsed.path);
    if (typeof onError === 'function') onError(new Error('proxy timeout'));
  });

  if (opts.body && opts.body.length > 0) {
    proxyReq.write(opts.body);
  }
  proxyReq.end();
}

module.exports = { request, filterReqHeaders, filterResHeaders };
