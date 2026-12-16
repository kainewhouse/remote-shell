// Draws the ">_" app icon as PNGs with no dependencies.
const fs = require('fs'), zlib = require('zlib'), path = require('path');
function png(size, file) {
  // Coordinates are fractions of the full square. The OS supplies the mask.
  const raw = Buffer.alloc((size * 3 + 1) * size);
  const ivory = [252, 249, 246], lime = [150, 244, 9];
  // Sample each pixel on a 4x4 grid for smooth diagonal edges at both sizes.
  for (let y = 0; y < size; y++) {
    const v = (y + 0.5) / size;
    const bg = [21 - 13 * v, 28 - 16 * v, 45 - 22 * v];
    for (let x = 0; x < size; x++) {
      let prompt = 0, cursor = 0;
      for (let sy = 0; sy < 4; sy++) for (let sx = 0; sx < 4; sx++) {
        const u = (x + (sx + 0.5) / 4) / size;
        const t = (y + (sy + 0.5) / 4) / size;
        const d = u + Math.abs(t - 0.5);
        // Two diagonal strokes with clipped, square-ended tips and a wide underscore.
        if (u >= 0.164 && t >= 0.22 && t <= 0.78 && d >= 0.36 && d <= 0.568) prompt++;
        if (u >= 0.565 && u <= 0.836 && t >= 0.682 && t <= 0.78) cursor++;
      }
      const offset = y * (size * 3 + 1) + 1 + x * 3;
      for (let c = 0; c < 3; c++) {
        raw[offset + c] = Math.round((bg[c] * (16 - prompt - cursor) + ivory[c] * prompt + lime[c] * cursor) / 16);
      }
    }
  }
  const crc = b => { let c, t = []; for (let n = 0; n < 256; n++) { c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } c = 0xffffffff; for (const x of b) c = t[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const l = Buffer.alloc(4); l.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 2;
  fs.writeFileSync(file, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]));
}
if (process.argv[2] === '--iconset') {
  const out = process.argv[3];
  fs.mkdirSync(out, { recursive: true });
  for (const n of [16, 32, 128, 256, 512]) {
    png(n, path.join(out, `icon_${n}x${n}.png`));
    png(n * 2, path.join(out, `icon_${n}x${n}@2x.png`));
  }
} else {
  const out = path.join(__dirname, '..', 'public');
  png(180, path.join(out, 'icon-180.png'));
  png(512, path.join(out, 'icon-512.png'));
}
