// 公式サイトの1人のページの背景に敷く、その人の写真の色の光（48×80 の WebP。ページでは画面いっぱいに引き伸ばす）。
// 写真を 6×10 のマスに分け、マスごとの色みを、どの写真でもにごらない淡さと明るさにそろえてから、大きくぼかす
import sharp from "sharp";

const COLS = 6, ROWS = 10, CELL_W = 16, CELL_H = 17, WIDTH = 48, HEIGHT = 80;

// 色は Oklab で扱う（明るさ L・色み a, b。明るさをそろえても色が転ばない）
const toLinear = (v) => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
const toSrgb = (v) => Math.round(255 * Math.min(1, Math.max(0, v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055)));
function toLab(r, g, b) {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}
function fromLab(L, a, b) {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3, m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3, s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s].map(toSrgb);
}

/** 1つのマスの色。色のある画素ほど強く効かせる（黒・白・灰色は色を決めない） */
function cellColor(pixels, row, col) {
  let light = 0, sumA = 0, sumB = 0, total = 0;
  for (let y = row * CELL_H; y < (row + 1) * CELL_H; y++) for (let x = col * CELL_W; x < (col + 1) * CELL_W; x++) {
    const i = (y * COLS * CELL_W + x) * 3;
    const [L, a, b] = toLab(...[0, 1, 2].map((c) => toLinear(pixels[i + c] / 255)));
    const weight = Math.max(0, Math.hypot(a, b) - 0.012) ** 1.1 + 1e-4;
    light += L; sumA += a * weight; sumB += b * weight; total += weight;
  }
  const a = sumA / total, b = sumB / total, strength = Math.hypot(a, b);
  // 青・水色と紫は、同じ淡さでも強く見えるので控えめに
  const most = b < 0 ? (a < 0.01 ? 0.036 : 0.04) : 0.05;
  const k = Math.min(most, Math.max(0.012, strength * 0.7)) / Math.max(strength, 1e-6);
  return [0.938 + 0.03 * (light / (CELL_W * CELL_H) - 0.5), a * k, b * k];
}

/** n 個のマスを size 個の点へなめらかに広げるときの、点ごとのマスの重み（双三次の補間のあと、標準偏差 3.2 のぼかし） */
function spread(n, size) {
  const cubic = (v) => { const x = Math.abs(v); return x < 1 ? (1.5 * x - 2.5) * x * x + 1 : x < 2 ? ((x - 5) * x + 8) * x * -0.5 + 2 : 0; };
  const normal = (row) => { const sum = row.reduce((s, v) => s + v, 0); return row.map((v) => v / sum); };
  const points = Array.from({ length: size }, (_, i) => normal(Array.from({ length: n }, (_, j) => cubic(j + 0.5 - (i + 0.5) * n / size))));
  const blur = normal(Array.from({ length: 31 }, (_, k) => Math.exp(-0.5 * ((k - 15) / 3.2) ** 2)));
  return points.map((_, i) => points[0].map((_, j) => blur.reduce((s, v, k) => s + v * points[Math.min(size - 1, Math.max(0, i + k - 15))][j], 0)));
}

export async function renderGlow(photo) {
  const pixels = await sharp(photo).resize(COLS * CELL_W, ROWS * CELL_H, { fit: "fill", fastShrinkOnLoad: false }).flatten({ background: "#fff" }).toColourspace("srgb").raw().toBuffer();
  const cells = Array.from({ length: ROWS }, (_, row) => Array.from({ length: COLS }, (_, col) => cellColor(pixels, row, col)));
  const down = spread(ROWS, HEIGHT), across = spread(COLS, WIDTH);
  const out = Buffer.alloc(WIDTH * HEIGHT * 3);
  for (let y = 0; y < HEIGHT; y++) for (let x = 0; x < WIDTH; x++) {
    const lab = [0, 1, 2].map((c) => cells.reduce((sum, line, row) => sum + down[y][row] * line.reduce((s, cell, col) => s + across[x][col] * cell[c], 0), 0));
    out.set(fromLab(...lab), (y * WIDTH + x) * 3);
  }
  return sharp(out, { raw: { width: WIDTH, height: HEIGHT, channels: 3 } }).webp({ quality: 82, effort: 6 }).toBuffer();
}
