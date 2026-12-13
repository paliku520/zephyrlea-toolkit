'use strict';

/**
 * 从 assets/iron-origin.jpg 生成多尺寸 Windows 图标 assets/iron-origin.ico。
 *
 * 用法（必须用 electron 跑，因为要用 nativeImage 做缩放）：
 *   node_modules/.bin/electron scripts/make-icon.js
 *   node_modules/.bin/electron scripts/make-icon.js --dump   # 额外导出 32px PNG 供肉眼核对方向
 *
 * 尺寸：16 / 24 / 32 / 48 / 64 用 DIB（BMP）条目，128 / 256 用 PNG 压缩条目
 * （PNG 条目在 Vista 以后才被支持，小尺寸用 DIB 兼容性最好）。
 */

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { app, nativeImage } = require('electron');

const ASSETS = path.resolve(__dirname, '..', 'assets');
const SRC = path.join(ASSETS, 'iron-origin.jpg');
const OUT = path.join(ASSETS, 'iron-origin.ico');

const SIZES = [16, 24, 32, 48, 64, 128, 256];
const PNG_FROM = 128; // 这个尺寸及以上用 PNG 条目

/* ---------------- PNG 编码（仅用于 --dump 自检） ---------------- */

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buffer) {
  let crc = -1;
  for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ -1) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([length, body, crc]);
}

/** BGRA（自上而下）→ PNG */
function pngFromBGRA(bgra, width, height) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0; // filter: none
    for (let x = 0; x < width; x += 1) {
      const src = y * stride + x * 4;
      const dst = rowStart + 1 + x * 4;
      raw[dst] = bgra[src + 2];
      raw[dst + 1] = bgra[src + 1];
      raw[dst + 2] = bgra[src];
      raw[dst + 3] = 255;
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/* ---------------- ICO ---------------- */

/** 32bpp 的 DIB 条目：BITMAPINFOHEADER + 自下而上的 BGRA + 全零 AND 掩码。 */
function dibEntry(image, size) {
  const bitmap = image.toBitmap(); // Electron 的 toBitmap：自上而下的 BGRA
  const expected = size * size * 4;
  if (bitmap.length !== expected) {
    throw new Error(`位图大小不符：期望 ${expected}，实际 ${bitmap.length}（${size}px）`);
  }

  const header = Buffer.alloc(40);
  header.writeUInt32LE(40, 0); // biSize
  header.writeInt32LE(size, 4); // biWidth
  header.writeInt32LE(size * 2, 8); // biHeight：图像 + 掩码
  header.writeUInt16LE(1, 12); // biPlanes
  header.writeUInt16LE(32, 14); // biBitCount
  header.writeUInt32LE(0, 16); // biCompression = BI_RGB
  header.writeUInt32LE(expected, 20); // biSizeImage

  const pixels = Buffer.alloc(expected);
  for (let y = 0; y < size; y += 1) {
    // ICO 的 DIB 是自下而上，Electron 给的是自上而下，逐行翻过来
    bitmap.copy(pixels, y * size * 4, (size - 1 - y) * size * 4, (size - y) * size * 4);
  }

  // AND 掩码：32bpp 下按 alpha 走，这里全 0（不透明）
  const maskStride = Math.ceil(size / 32) * 4;
  const mask = Buffer.alloc(maskStride * size);

  return Buffer.concat([header, pixels, mask]);
}

function buildIco(entries) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(entries.length, 4);

  const directory = Buffer.alloc(entries.length * 16);
  let offset = 6 + entries.length * 16;

  entries.forEach((entry, index) => {
    const base = index * 16;
    directory.writeUInt8(entry.size >= 256 ? 0 : entry.size, base); // 宽（256 记作 0）
    directory.writeUInt8(entry.size >= 256 ? 0 : entry.size, base + 1); // 高
    directory.writeUInt8(0, base + 2); // 调色板数量
    directory.writeUInt8(0, base + 3); // reserved
    directory.writeUInt16LE(1, base + 4); // planes
    directory.writeUInt16LE(32, base + 6); // bpp
    directory.writeUInt32LE(entry.payload.length, base + 8);
    directory.writeUInt32LE(offset, base + 12);
    offset += entry.payload.length;
  });

  return Buffer.concat([header, directory, ...entries.map((entry) => entry.payload)]);
}

/* ---------------- 主流程 ---------------- */

function parseIco(buffer) {
  const count = buffer.readUInt16LE(4);
  const items = [];
  for (let i = 0; i < count; i += 1) {
    const base = 6 + i * 16;
    const width = buffer.readUInt8(base) || 256;
    const height = buffer.readUInt8(base + 1) || 256;
    const bpp = buffer.readUInt16LE(base + 6);
    const length = buffer.readUInt32LE(base + 8);
    const offset = buffer.readUInt32LE(base + 12);
    const isPng = buffer.slice(offset, offset + 4).toString('hex') === '89504e47';
    items.push({ size: `${width}x${height}`, bpp, bytes: length, kind: isPng ? 'PNG' : 'DIB' });
  }
  return items;
}

app.disableHardwareAcceleration();

app.whenReady().then(() => {
  const dump = process.argv.includes('--dump');

  const source = nativeImage.createFromPath(SRC);
  if (source.isEmpty()) {
    console.error('[icon] 读取源图失败:', SRC);
    app.exit(1);
    return;
  }
  console.log(`[icon] 源图 ${source.getSize().width}x${source.getSize().height} ${SRC}`);

  const entries = SIZES.map((size) => {
    const resized = source.resize({ width: size, height: size, quality: 'best' });
    const payload = size >= PNG_FROM ? resized.toPNG() : dibEntry(resized, size);
    return { size, payload };
  });

  const ico = buildIco(entries);
  fs.writeFileSync(OUT, ico);

  console.log(`[icon] 已写入 ${OUT}  ${(ico.length / 1024).toFixed(1)} KB`);
  for (const item of parseIco(ico)) {
    console.log(`       ${item.size.padStart(7)}  ${item.kind}  ${String(item.bytes).padStart(6)} B  ${item.bpp}bpp`);
  }

  if (dump) {
    const sample = SIZES.includes(32) ? 32 : SIZES[0];
    const resized = source.resize({ width: sample, height: sample, quality: 'best' });
    const bitmap = resized.toBitmap();
    const flipped = Buffer.alloc(bitmap.length);
    for (let y = 0; y < sample; y += 1) {
      bitmap.copy(flipped, y * sample * 4, (sample - 1 - y) * sample * 4, (sample - y) * sample * 4);
    }
    const dir = path.resolve(__dirname, '..', '.tmp');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'icon-direct.png'), pngFromBGRA(bitmap, sample, sample));
    fs.writeFileSync(path.join(dir, 'icon-flipped.png'), pngFromBGRA(flipped, sample, sample));
    console.log('[icon] 自检图: .tmp/icon-direct.png / .tmp/icon-flipped.png');
  }

  app.quit();
});
