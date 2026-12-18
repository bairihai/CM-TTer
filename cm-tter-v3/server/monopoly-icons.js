/**
 * 源码大富翁 · 官方原版道具/神兽图标实时裁剪与缓存模块（零第三方依赖）
 *
 * 从编程猫官方 CDN 原始图集（static-games.codemao.cn / online-education.codemao.cn）
 * 按 settings.5c622.js 中登记的官方 SpriteFrame 坐标实时裁剪、复原旋转并合成原版
 * 145x146 方框道具卡 PNG，本地落盘缓存于 server/cache/monopoly-icons/（已 .gitignore），
 * 离线后永久秒开且仓库零二进制膨胀。
 */

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const https = require('https');
const { dataPath } = require('./data-paths');

const ICON_CACHE_DIR = dataPath('cache', 'monopoly-icons');

const ATLAS_SOURCES = {
  blocks: 'https://static-games.codemao.cn/trainer/pc/res/raw-assets/17/1757067d7.2b0e5.png',
  elves1: 'https://static-games.codemao.cn/trainer/pc/res/raw-assets/1f/1fdbe728f.1631b.png',
  elves2: 'https://static-games.codemao.cn/trainer/pc/res/raw-assets/16/16937c883.fe6b6.png',
  gobtn:  'https://online-education.codemao.cn/teaching/2/octopus_client/images/go_btn__bf7c7.png',
};

// 官方 SpriteFrame 精确坐标（直接解析自官方 trainer/pc/res/import/*.json）
const ICON_SPECS = {
  // 源码晶石（原图已自带官方 145x146 方框与阴影）
  800:  { atlas: 'blocks', rect: [623, 329, 145, 146], rot: 1, preframed: true },
  // 经验卡（原图已自带官方方框）
  801:  { atlas: 'blocks', rect: [458, 1386, 144, 146], rot: 1, preframed: true },
  // 答题券（原图已自带官方方框）
  301:  { atlas: 'blocks', rect: [307, 1235, 145, 146], rot: 1, preframed: true },

  // 官方 6 种源码蛋（Blocks/201..205, 210，配原版深青方框与稀有度底色）
  201:  { atlas: 'blocks', rect: [566, 1773, 124, 120], rot: 0, bg: [84, 176, 130],  trim: [62, 148, 96] },
  202:  { atlas: 'blocks', rect: [696, 1774, 124, 120], rot: 0, bg: [134, 96, 186],  trim: [108, 72, 162] },
  203:  { atlas: 'blocks', rect: [436, 1665, 124, 120], rot: 0, bg: [216, 176, 86],  trim: [186, 136, 46] },
  204:  { atlas: 'blocks', rect: [588, 1645, 124, 122], rot: 0, bg: [92, 178, 224],  trim: [58, 140, 194] },
  205:  { atlas: 'blocks', rect: [432, 1917, 124, 119], rot: 0, bg: [214, 102, 76],  trim: [180, 68, 48] },
  210:  { atlas: 'blocks', rect: [306, 1899, 124, 120], rot: 1, bg: [82, 144, 206],  trim: [212, 168, 62] },

  // 故宫 7 大神兽定向专属蛋（官方 genuisIcon 9012..9072_show_img，故宫朱红金框）
  211:  { atlas: 'elves1', rect: [642, 386, 124, 124], rot: 0, bg: [184, 62, 58],   trim: [232, 184, 72] }, // 甪端 9012
  212:  { atlas: 'elves1', rect: [514, 642, 124, 124], rot: 0, bg: [184, 62, 58],   trim: [232, 184, 72] }, // 麒麟 9022
  213:  { atlas: 'elves2', rect: [258, 258, 123, 124], rot: 1, bg: [184, 62, 58],   trim: [232, 184, 72] }, // 鹿 9032
  214:  { atlas: 'elves1', rect: [898, 386, 124, 124], rot: 0, bg: [184, 62, 58],   trim: [232, 184, 72] }, // 龙 9042
  215:  { atlas: 'elves1', rect: [770, 2,   124, 124], rot: 0, bg: [184, 62, 58],   trim: [232, 184, 72] }, // 凤 9052
  216:  { atlas: 'elves2', rect: [386, 508, 124, 115], rot: 0, bg: [184, 62, 58],   trim: [232, 184, 72] }, // 仙鹤 9062
  217:  { atlas: 'elves2', rect: [605, 887, 124, 112], rot: 1, bg: [184, 62, 58],   trim: [232, 184, 72] }, // 象 9072

  // 绝版限定精灵蛋（官方 2101 闪耀涂涂狐 / 2231 卓越派派龟）
  218:  { atlas: 'elves2', rect: [834, 631, 121, 120], rot: 0, bg: [142, 92, 198],  trim: [236, 186, 86] },
  219:  { atlas: 'elves2', rect: [2,   130, 124, 124], rot: 0, bg: [58, 152, 194],  trim: [236, 186, 86] },

  // 幸运骰子（裁剪自官方大富翁前进按钮的双骰原图，避开下方文字）
  9901: { atlas: 'gobtn',  rect: [28,  0,   284, 152], rot: 0, bg: [106, 192, 228], trim: [62, 146, 192], fitBox: [116, 116] },
};

// ---- 纯 Node 零依赖 PNG 编解码器（支持 8-bit RGBA / RGB / Indexed）----

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function decodePng(buf) {
  if (!buf || buf.length < 33 || buf.readUInt32BE(0) !== 0x89504e47) {
    throw new Error('Not a valid PNG buffer');
  }
  let pos = 8;
  let width = 0, height = 0, bitDepth = 0, colorType = 0, interlace = 0;
  let palette = null, trns = null;
  const idats = [];

  while (pos + 8 <= buf.length) {
    const length = buf.readUInt32BE(pos);
    const type = buf.toString('ascii', pos + 4, pos + 8);
    const dataStart = pos + 8;
    const dataEnd = dataStart + length;
    if (dataEnd > buf.length) break;
    if (type === 'IHDR') {
      width = buf.readUInt32BE(dataStart);
      height = buf.readUInt32BE(dataStart + 4);
      bitDepth = buf[dataStart + 8];
      colorType = buf[dataStart + 9];
      interlace = buf[dataStart + 12];
    } else if (type === 'PLTE') {
      palette = buf.subarray(dataStart, dataEnd);
    } else if (type === 'tRNS') {
      trns = buf.subarray(dataStart, dataEnd);
    } else if (type === 'IDAT') {
      idats.push(buf.subarray(dataStart, dataEnd));
    } else if (type === 'IEND') {
      break;
    }
    pos = dataEnd + 4;
  }

  if (bitDepth !== 8 || interlace !== 0 || (colorType !== 6 && colorType !== 2 && colorType !== 3)) {
    throw new Error(`Unsupported PNG format: bitDepth=${bitDepth} colorType=${colorType} interlace=${interlace}`);
  }

  const bpp = colorType === 6 ? 4 : (colorType === 2 ? 3 : 1);
  const stride = width * bpp;
  const raw = zlib.inflateSync(Buffer.concat(idats));
  const recon = Buffer.alloc(height * stride);

  let inOff = 0;
  for (let y = 0; y < height; y++) {
    const filter = raw[inOff++];
    const rowStart = y * stride;
    const prevStart = (y - 1) * stride;
    for (let i = 0; i < stride; i++) {
      const x = raw[inOff++];
      const a = i >= bpp ? recon[rowStart + i - bpp] : 0;
      const b = y > 0 ? recon[prevStart + i] : 0;
      const c = (y > 0 && i >= bpp) ? recon[prevStart + i - bpp] : 0;
      let val = x;
      if (filter === 1) val = (x + a) & 0xff;
      else if (filter === 2) val = (x + b) & 0xff;
      else if (filter === 3) val = (x + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) val = (x + paethPredictor(a, b, c)) & 0xff;
      recon[rowStart + i] = val;
    }
  }

  if (colorType === 6) {
    return { width, height, data: recon };
  }

  const rgba = Buffer.alloc(width * height * 4);
  if (colorType === 2) {
    for (let i = 0, j = 0; i < width * height; i++, j += 3) {
      const o = i * 4;
      rgba[o] = recon[j];
      rgba[o + 1] = recon[j + 1];
      rgba[o + 2] = recon[j + 2];
      rgba[o + 3] = 255;
    }
  } else if (colorType === 3 && palette) {
    for (let i = 0; i < width * height; i++) {
      const idx = recon[i];
      const o = i * 4;
      rgba[o] = palette[idx * 3] || 0;
      rgba[o + 1] = palette[idx * 3 + 1] || 0;
      rgba[o + 2] = palette[idx * 3 + 2] || 0;
      rgba[o + 3] = (trns && idx < trns.length) ? trns[idx] : 255;
    }
  }
  return { width, height, data: rgba };
}

function encodePng(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter None
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const idat = zlib.deflateSync(raw, { level: 6 });
  return Buffer.concat([
    sig,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', idat),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

function cropAndRotate(img, rect, rot) {
  const [rx, ry, rw, rh] = rect;
  if (!rot) {
    const out = Buffer.alloc(rw * rh * 4);
    for (let y = 0; y < rh; y++) {
      const sy = ry + y;
      if (sy < 0 || sy >= img.height) continue;
      for (let x = 0; x < rw; x++) {
        const sx = rx + x;
        if (sx < 0 || sx >= img.width) continue;
        const si = (sy * img.width + sx) * 4;
        const di = (y * rw + x) * 4;
        out[di] = img.data[si];
        out[di + 1] = img.data[si + 1];
        out[di + 2] = img.data[si + 2];
        out[di + 3] = img.data[si + 3];
      }
    }
    return { width: rw, height: rh, data: out };
  }
  // Cocos Creator rotated === 1: 图集中存放区域宽=rh、高=rw（顺时针旋了 90°），逆时针旋 90° 复原为 rw x rh
  const out = Buffer.alloc(rw * rh * 4);
  for (let dy = 0; dy < rh; dy++) {
    for (let dx = 0; dx < rw; dx++) {
      // 逆时针 90°: dst(dx, dy) <- src(rx + (rh - 1 - dy), ry + dx)
      const sx = rx + (rh - 1 - dy);
      const sy = ry + dx;
      if (sx < 0 || sx >= img.width || sy < 0 || sy >= img.height) continue;
      const si = (sy * img.width + sx) * 4;
      const di = (dy * rw + dx) * 4;
      out[di] = img.data[si];
      out[di + 1] = img.data[si + 1];
      out[di + 2] = img.data[si + 2];
      out[di + 3] = img.data[si + 3];
    }
  }
  return { width: rw, height: rh, data: out };
}

function resizeBilinear(img, targetW, targetH) {
  const out = Buffer.alloc(targetW * targetH * 4);
  const scaleX = img.width / targetW;
  const scaleY = img.height / targetH;
  for (let y = 0; y < targetH; y++) {
    const gy = Math.max(0, Math.min(img.height - 1, (y + 0.5) * scaleY - 0.5));
    const y0 = Math.floor(gy);
    const y1 = Math.min(img.height - 1, y0 + 1);
    const wy = gy - y0;
    for (let x = 0; x < targetW; x++) {
      const gx = Math.max(0, Math.min(img.width - 1, (x + 0.5) * scaleX - 0.5));
      const x0 = Math.floor(gx);
      const x1 = Math.min(img.width - 1, x0 + 1);
      const wx = gx - x0;
      const i00 = (y0 * img.width + x0) * 4;
      const i10 = (y0 * img.width + x1) * 4;
      const i01 = (y1 * img.width + x0) * 4;
      const i11 = (y1 * img.width + x1) * 4;
      const di = (y * targetW + x) * 4;
      for (let c = 0; c < 4; c++) {
        const top = img.data[i00 + c] * (1 - wx) + img.data[i10 + c] * wx;
        const bot = img.data[i01 + c] * (1 - wx) + img.data[i11 + c] * wx;
        out[di + c] = Math.round(top * (1 - wy) + bot * wy);
      }
    }
  }
  return { width: targetW, height: targetH, data: out };
}

function alphaBlend(dst, dstW, dstH, src, ox, oy) {
  for (let y = 0; y < src.height; y++) {
    const dy = oy + y;
    if (dy < 0 || dy >= dstH) continue;
    for (let x = 0; x < src.width; x++) {
      const dx = ox + x;
      if (dx < 0 || dx >= dstW) continue;
      const si = (y * src.width + x) * 4;
      const sa = src.data[si + 3] / 255;
      if (sa <= 0) continue;
      const di = (dy * dstW + dx) * 4;
      if (sa >= 0.999) {
        dst[di] = src.data[si];
        dst[di + 1] = src.data[si + 1];
        dst[di + 2] = src.data[si + 2];
        dst[di + 3] = 255;
      } else {
        const da = dst[di + 3] / 255;
        const outA = sa + da * (1 - sa);
        if (outA > 0) {
          dst[di] = Math.round((src.data[si] * sa + dst[di] * da * (1 - sa)) / outA);
          dst[di + 1] = Math.round((src.data[si + 1] * sa + dst[di + 1] * da * (1 - sa)) / outA);
          dst[di + 2] = Math.round((src.data[si + 2] * sa + dst[di + 2] * da * (1 - sa)) / outA);
          dst[di + 3] = Math.round(outA * 255);
        }
      }
    }
  }
}

function fillRect(buf, W, H, x0, y0, x1, y1, r, g, b, a) {
  for (let y = Math.max(0, y0); y < Math.min(H, y1); y++) {
    for (let x = Math.max(0, x0); x < Math.min(W, x1); x++) {
      const i = (y * W + x) * 4;
      buf[i] = r;
      buf[i + 1] = g;
      buf[i + 2] = b;
      buf[i + 3] = a;
    }
  }
}

// 合成与官方 Blocks/800 完全一致的 145x146 方框道具卡
function composeOfficialCard(sprite, bg, trim) {
  const W = 145, H = 146;
  const canvas = Buffer.alloc(W * H * 4);
  // 1. 右下角官方浅投影 (rgba 47, 87, 107, 38)
  fillRect(canvas, W, H, 5, 6, 145, 146, 47, 87, 107, 38);
  // 2. 官方 5px 深青外框 (#2e5668)
  fillRect(canvas, W, H, 0, 0, 140, 140, 46, 86, 104, 255);
  // 3. 官方 3px 稀有度内描边
  fillRect(canvas, W, H, 5, 5, 135, 135, trim[0], trim[1], trim[2], 255);
  // 4. 124x124 内部渐变底色（顶部微亮、底部微深，还原官方质感）
  for (let y = 8; y < 132; y++) {
    const t = (y - 8) / 123;
    const factor = 1.08 - t * 0.16;
    const r = Math.max(0, Math.min(255, Math.round(bg[0] * factor)));
    const g = Math.max(0, Math.min(255, Math.round(bg[1] * factor)));
    const b = Math.max(0, Math.min(255, Math.round(bg[2] * factor)));
    for (let x = 8; x < 132; x++) {
      const i = (y * W + x) * 4;
      canvas[i] = r;
      canvas[i + 1] = g;
      canvas[i + 2] = b;
      canvas[i + 3] = 255;
    }
  }
  // 5. 居中叠加官方原图 Sprite
  const ox = 8 + Math.floor((124 - sprite.width) / 2);
  const oy = 8 + Math.floor((124 - sprite.height) / 2);
  alphaBlend(canvas, W, H, sprite, ox, oy);
  return { width: W, height: H, data: canvas };
}

// ---- 下载与缓存调度 ----

const decodedAtlasCache = new Map();
const inflightAtlas = new Map();

function ensureDir() {
  if (!fs.existsSync(ICON_CACHE_DIR)) fs.mkdirSync(ICON_CACHE_DIR, { recursive: true });
}

function fetchHttpsBuffer(targetUrl, redirects = 0) {
  return new Promise((resolve, reject) => {
    const req = https.get(targetUrl, {
      family: 4,
      timeout: 12000,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36',
        'Accept': 'image/png,image/*,*/*;q=0.8',
      },
    }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirects < 3) {
        res.resume();
        return resolve(fetchHttpsBuffer(res.headers.location, redirects + 1));
      }
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error(`HTTP ${res.statusCode} for ${targetUrl}`));
      }
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve(Buffer.concat(chunks)));
    });
    req.on('timeout', () => { req.destroy(new Error('Request timeout')); });
    req.on('error', reject);
  });
}

async function getDecodedAtlas(atlasKey) {
  if (decodedAtlasCache.has(atlasKey)) return decodedAtlasCache.get(atlasKey);
  if (inflightAtlas.has(atlasKey)) return inflightAtlas.get(atlasKey);

  const p = (async () => {
    ensureDir();
    const localFile = path.join(ICON_CACHE_DIR, `atlas_${atlasKey}.png`);
    let buf = null;
    if (fs.existsSync(localFile)) {
      buf = fs.readFileSync(localFile);
    } else {
      const srcUrl = ATLAS_SOURCES[atlasKey];
      if (!srcUrl) throw new Error(`Unknown atlas: ${atlasKey}`);
      buf = await fetchHttpsBuffer(srcUrl);
      if (buf.length < 100 || buf.readUInt32BE(0) !== 0x89504e47) {
        throw new Error(`Invalid PNG returned for atlas ${atlasKey}`);
      }
      fs.writeFileSync(localFile, buf);
    }
    const decoded = decodePng(buf);
    decodedAtlasCache.set(atlasKey, decoded);
    return decoded;
  })();

  inflightAtlas.set(atlasKey, p);
  try {
    return await p;
  } finally {
    inflightAtlas.delete(atlasKey);
  }
}

async function getOfficialIconPng(itemId) {
  const id = Number(itemId) || 800;
  const spec = ICON_SPECS[id];
  if (!spec) return null;

  ensureDir();
  const cachedFile = path.join(ICON_CACHE_DIR, `${id}.png`);
  if (fs.existsSync(cachedFile)) {
    return fs.readFileSync(cachedFile);
  }

  const atlas = await getDecodedAtlas(spec.atlas);
  let sprite = cropAndRotate(atlas, spec.rect, spec.rot);
  if (spec.fitBox) {
    const [maxW, maxH] = spec.fitBox;
    const scale = Math.min(maxW / sprite.width, maxH / sprite.height);
    const tw = Math.max(1, Math.round(sprite.width * scale));
    const th = Math.max(1, Math.round(sprite.height * scale));
    sprite = resizeBilinear(sprite, tw, th);
  }

  const finalImg = spec.preframed
    ? sprite
    : composeOfficialCard(sprite, spec.bg, spec.trim);

  const pngBuf = encodePng(finalImg.width, finalImg.height, finalImg.data);
  try {
    fs.writeFileSync(cachedFile, pngBuf);
  } catch (e) {}
  return pngBuf;
}

module.exports = {
  getOfficialIconPng,
  ICON_SPECS,
  ICON_CACHE_DIR,
};
