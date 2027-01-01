// Generates cover.png (800x534) for gladys-mhi-ac-ctrl: plain Node, no dependency.
// Usage: node scripts/cover.mjs cover.png
import { writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const W = 800;
const H = 534;
const px = Buffer.alloc(W * H * 3);
const set = (x, y, [r, g, b], a = 1) => {
  if (x < 0 || y < 0 || x >= W || y >= H) return;
  const i = (y * W + x) * 3;
  px[i] = px[i] * (1 - a) + r * a;
  px[i + 1] = px[i + 1] * (1 - a) + g * a;
  px[i + 2] = px[i + 2] * (1 - a) + b * a;
};

// Background: diagonal gradient, teal to night blue.
for (let y = 0; y < H; y += 1) {
  for (let x = 0; x < W; x += 1) {
    const t = (x / W + y / H) / 2;
    set(x, y, [16 + 14 * t, 92 - 50 * t, 120 - 20 * t]);
  }
}
const white = [255, 255, 255];

const disc = (cx, cy, r, color, alpha = 1) => {
  for (let y = Math.floor(cy - r - 1); y <= cy + r + 1; y += 1) {
    for (let x = Math.floor(cx - r - 1); x <= cx + r + 1; x += 1) {
      const a = Math.max(0, Math.min(1, r - Math.hypot(x - cx, y - cy) + 0.5));
      if (a > 0) set(x, y, color, a * alpha);
    }
  }
};
const box = (x0, y0, x1, y1, r, color, alpha = 1) => {
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      const cx = Math.min(Math.max(x + 0.5, x0 + r), x1 - r);
      const cy = Math.min(Math.max(y + 0.5, y0 + r), y1 - r);
      const a = Math.max(0, Math.min(1, r - Math.hypot(x + 0.5 - cx, y + 0.5 - cy) + 0.5));
      if (a > 0) set(x, y, color, a * alpha);
    }
  }
};
disc(400, 267, 260, white, 0.04);

// The indoor unit: a white body, its air outlet, a status light.
const grey = [205, 212, 222];
const dark = [52, 60, 76];
box(130, 90, 670, 250, 30, [248, 249, 252]);
box(130, 190, 670, 194, 2, grey);
box(165, 206, 635, 226, 10, dark);
disc(630, 120, 7, [47, 158, 68]);

// The air: three waves, cold to warm.
const wave = (x0, color) => {
  for (let k = 0; k <= 220; k += 1) {
    disc(x0 + 16 * Math.sin(k / 18), 272 + k * 0.62, 7, color);
  }
};
wave(220, [90, 170, 240]);
wave(290, [150, 200, 235]);
wave(360, [245, 160, 90]);

// The board: a small circuit, its chip, its pins, and the waves it sends.
box(470, 320, 640, 430, 10, [24, 110, 84]);
box(505, 348, 575, 402, 6, dark);
for (let k = 0; k < 7; k += 1) {
  disc(486 + k * 23, 332, 4, [240, 200, 90]);
  disc(486 + k * 23, 418, 4, [240, 200, 90]);
}
for (const r of [26, 46, 66]) {
  for (let k = -40; k <= 40; k += 1) {
    const a = ((k / 40) * Math.PI) / 4 - Math.PI / 2;
    disc(612 + r * Math.cos(a), 372 + r * Math.sin(a) - 30, 3.5, white);
  }
}

// PNG encoding.
const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const c = Buffer.alloc(4);
  c.writeUInt32BE(crc(td));
  return Buffer.concat([len, td, c]);
};
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(W, 0);
ihdr.writeUInt32BE(H, 4);
ihdr[8] = 8;
ihdr[9] = 2;
const raw = Buffer.alloc((W * 3 + 1) * H);
for (let y = 0; y < H; y += 1) {
  raw[y * (W * 3 + 1)] = 0;
  px.copy(raw, y * (W * 3 + 1) + 1, y * W * 3, (y + 1) * W * 3);
}
const png = Buffer.concat([
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  chunk('IHDR', ihdr),
  chunk('IDAT', deflateSync(raw, { level: 9 })),
  chunk('IEND', Buffer.alloc(0)),
]);
writeFileSync(process.argv[2] ?? 'cover.png', png);
console.log('cover', png.length, 'bytes');
