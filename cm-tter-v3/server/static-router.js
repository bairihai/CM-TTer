/**
 * 静态资源路由
 *
 * 把 URL 映射到本地 assets/<域名>/<路径>。
 * 例如：
 *   https://static-games.codemao.cn/trainer/pc/main.js
 *   → assets/static-games.codemao.cn/trainer/pc/main.js
 *
 * 域名重写规则由品牌配置驱动（brand.staticHosts）：
 *   trainer: trainer-pc.codemao.cn/res/* → static-games.codemao.cn/trainer/pc/res/*
 *   tob: 暂无重写规则（staticHosts 为空对象）
 */

const fs = require('fs');
const path = require('path');

const ASSETS_ROOT = path.join(__dirname, '..', 'assets');

// 当前品牌的静态资源域名重写规则
// 形如 { 'trainer-pc.codemao.cn': { 'res': 'https://static-games.codemao.cn/trainer/pc/res' } }
let brandStaticHosts = {};

// 设置当前品牌的静态资源重写规则（由 server/index.js 在启动和切换品牌时调用）
function setBrandConfig(brand) {
  brandStaticHosts = (brand && brand.staticHosts) || {};
  console.log(`[static-router] 品牌静态资源重写规则: ${JSON.stringify(brandStaticHosts)}`);
}

const MIME_MAP = {
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.ttf': 'font/ttf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.plist': 'application/xml; charset=utf-8',
};

function getMime(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  return MIME_MAP[ext] || 'application/octet-stream';
}

/**
 * 把 URL (字符串) 拆成 { domain, rest, filePath, exists, stat }
 * 返回 null 表示不是合法的 URL（忽略）
 */
function resolve(origUrl) {
  try {
    const u = new URL(origUrl);
    let domain = u.hostname;
    let rest = (u.pathname || '/').replace(/^\/+/, '');

    // 路径穿越保护
    if (rest.indexOf('..') !== -1) return null;

    // 按品牌配置的 staticHosts 重写域名
    // 形如 trainer: { 'trainer-pc.codemao.cn': { 'res': 'https://static-games.codemao.cn/trainer/pc/res' } }
    //   → 把 trainer-pc.codemao.cn/res/* 重写为 static-games.codemao.cn/trainer/pc/res/*
    const hostRewrites = brandStaticHosts[domain];
    if (hostRewrites && typeof hostRewrites === 'object') {
      for (const prefix of Object.keys(hostRewrites)) {
        if (rest.startsWith(prefix + '/') || rest === prefix) {
          const targetUrl = hostRewrites[prefix];
          try {
            const tu = new URL(targetUrl);
            domain = tu.hostname;
            rest = (tu.pathname || '').replace(/^\/+/, '') + '/' + rest.substring(prefix.length).replace(/^\/+/, '');
            rest = rest.replace(/\/+/g, '/').replace(/^\/+/, '');
            break;
          } catch (e) { /* 目标 URL 解析失败，跳过重写 */ }
        }
      }
    }

    const filePath = path.join(ASSETS_ROOT, domain, rest);

    let stat = null;
    try { stat = fs.statSync(filePath); } catch (e) { /* 文件不存在 */ }

    if (stat && stat.isFile()) {
      return {
        domain,
        rest,
        filePath,
        mime: getMime(filePath),
        exists: true,
        size: stat.size,
      };
    }

    // 如果是根路径 / ，尝试 index.html / 3_.html 作为 fallback
    if (rest === '' || rest === '/') {
      for (const fallback of ['index.html', '3_.html', 'index.htm']) {
        const fbPath = path.join(ASSETS_ROOT, domain, fallback);
        try {
          const s = fs.statSync(fbPath);
          if (s.isFile()) {
            return {
              domain,
              rest: fallback,
              filePath: fbPath,
              mime: getMime(fbPath),
              exists: true,
              size: s.size,
            };
          }
        } catch (e) { /* 继续尝试 */ }
      }
    }

    // 文件不存在，但返回路径信息，便于调用方做回源代理
    return {
      domain,
      rest,
      filePath,
      mime: getMime(filePath),
      exists: false,
      size: 0,
    };
  } catch (e) {
    return null;
  }
}

/**
 * 统计 assets 目录下的文件数（粗略，用于状态面板显示）
 */
function countAssets() {
  let count = 0;
  function walk(dir) {
    try {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      for (const e of entries) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) walk(full);
        else if (e.isFile()) count++;
      }
    } catch (e) { /* 目录不存在则空 */ }
  }
  walk(ASSETS_ROOT);
  return count;
}

module.exports = { resolve, getMime, countAssets, setBrandConfig, ASSETS_ROOT };
