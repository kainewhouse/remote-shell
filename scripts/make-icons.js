// Draws the ">_" app icon as PNGs with no dependencies.
const fs = require('fs'), zlib = require('zlib'), path = require('path');
function png(size, file) {
  const px = Buffer.alloc(size * size * 4);
  const set = (x, y, [r, g, b]) => { if (x < 0 || y < 0 || x >= size || y >= size) return; const i = (y * size + x) * 4; px[i] = r; px[i + 1] = g; px[i + 2] = b; px[i + 3] = 255; };
  const bg = [21, 21, 38], fg = [29, 171, 91], u = [43, 208, 122];
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) set(x, y, bg);
  const s = size / 100, w = 9 * s;
  const seg = (x1, y1, x2, y2, c) => { // thick line
    const n = Math.ceil(Math.hypot(x2 - x1, y2 - y1) * s * 2);
    for (let i = 0; i <= n; i++) { const t = i / n, cx = (x1 + (x2 - x1) * t) * s, cy = (y1 + (y2 - y1) * t) * s;
      for (let dy = -w / 2; dy <= w / 2; dy++) for (let dx = -w / 2; dx <= w / 2; dx++) if (dx * dx + dy * dy <= w * w / 4) set(Math.round(cx + dx), Math.round(cy + dy), c); }
  };
  seg(24, 32, 46, 50, fg); seg(46, 50, 24, 68, fg); seg(54, 70, 78, 70, u);
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) px.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  const crc = b => { let c, t = []; for (let n = 0; n < 256; n++) { c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } c = 0xffffffff; for (const x of b) c = t[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const l = Buffer.alloc(4); l.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6;
  fs.writeFileSync(file, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]));
}
const out = path.join(__dirname, '..', 'public');
png(180, path.join(out, 'icon-180.png')); png(512, path.join(out, 'icon-512.png'));
