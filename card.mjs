// 公式サイトの1人のページを X に貼ったときに出るカード（1200×630）。左に名前とロゴ、右に写真。
// 見た目は、オーナーが承認した見本（2026-12-24・決定§460）と同じ。左下は X が題名の札を重ね、上下 15px は切られることがあるので、名前とロゴはそこを避ける。
// 字は assets/ の書体から輪郭を取り出し、図形として描く（動かす機械に入っている書体に頼らない）。書体は、その字を初めて描くときに読む
import { readFile } from "node:fs/promises";
import sharp from "sharp";

const INK = "#06282c", PAPER = "#f5f0e6";
const PHOTO = { left: 564, width: 636, height: 630 };
const TEXT = { left: 54, width: 522, height: 522, small: 55.2, big: 156, line: 1.25, gap: 29 };
const LOGO = { width: 396, height: 175 };
const asset = (name) => readFile(new URL(`./assets/${name}`, import.meta.url));

// ---- 書体 ----
// 上から順に、その字を持つ書体を使う。edge は字を太らせる縁（公式サイトの見出しと同じ太さにする）、scale と rise は絵文字をほかの字の大きさと高さに合わせる値（どれも字の大きさに対する割合）
const FONTS = [
  { file: "KleeOne-SemiBold.ttf", edge: 0.04, scale: 1, rise: 0 },
  { file: "NotoSansJP-SemiBold.ttf", edge: 0, scale: 1, rise: 0 },
  { file: "NotoSansSymbols2-Regular.ttf", edge: 0.02, scale: 0.9, rise: 0 },
  { file: "NotoEmoji-SemiBold.ttf", edge: 0, scale: 0.8, rise: 0.1 },
];
const opened = new Map();
function openFont({ file }) {
  if (!opened.has(file)) opened.set(file, asset(file).then(parseFont));
  return opened.get(file);
}

/** TrueType の書体から、字の番号・送り幅・輪郭を引けるようにする。使う表だけを読む */
function parseFont(b) {
  const at = {};
  for (let i = 0; i < b.readUInt16BE(4); i++) at[b.toString("latin1", 12 + i * 16, 16 + i * 16)] = b.readUInt32BE(20 + i * 16);
  const upem = b.readUInt16BE(at.head + 18), longPlaces = b.readInt16BE(at.head + 50) === 1, widths = b.readUInt16BE(at.hhea + 34);
  // 文字から字の番号を引く表は、絵文字まで入る 12 番の形だけを使う
  const maps = Array.from({ length: b.readUInt16BE(at.cmap + 2) }, (_, i) => at.cmap + b.readUInt32BE(at.cmap + 8 + i * 8));
  const map = maps.find((o) => b.readUInt16BE(o) === 12);
  const find = (code) => {
    for (let low = 0, high = b.readUInt32BE(map + 12) - 1; low <= high;) {
      const mid = (low + high) >> 1, row = map + 16 + mid * 12, first = b.readUInt32BE(row);
      if (code < first) high = mid - 1;
      else if (code > b.readUInt32BE(row + 4)) low = mid + 1;
      else return b.readUInt32BE(row + 8) + code - first;
    }
    return 0;
  };
  const place = (glyph) => at.glyf + (longPlaces ? b.readUInt32BE(at.loca + glyph * 4) : b.readUInt16BE(at.loca + glyph * 2) * 2);
  /** 輪郭ごとの点の並び [x, y, 曲線の上にある点か]。空白の字は空 */
  const contours = (glyph) => {
    let p = place(glyph);
    if (p === place(glyph + 1)) return [];
    const count = b.readInt16BE(p);
    p += 10;
    if (count < 0) {   // ほかの字を組み合わせた字
      const out = [];
      for (let flags = 32; flags & 32;) {
        flags = b.readUInt16BE(p);
        const part = b.readUInt16BE(p + 2), words = flags & 1;
        const dx = words ? b.readInt16BE(p + 4) : b.readInt8(p + 4), dy = words ? b.readInt16BE(p + 6) : b.readInt8(p + 5);
        p += words ? 8 : 6;
        const next = () => { p += 2; return b.readInt16BE(p - 2) / 16384; };
        let m = [1, 0, 0, 1];
        if (flags & 8) { const s = next(); m = [s, 0, 0, s]; }
        else if (flags & 64) m = [next(), 0, 0, next()];
        else if (flags & 128) m = [next(), next(), next(), next()];
        for (const c of contours(part)) out.push(c.map(([x, y, on]) => [m[0] * x + m[2] * y + dx, m[1] * x + m[3] * y + dy, on]));
      }
      return out;
    }
    const ends = Array.from({ length: count }, (_, i) => b.readUInt16BE(p + i * 2));
    p += count * 2;
    p += 2 + b.readUInt16BE(p);   // 小さな字を整える命令は使わない
    const flags = [];
    while (flags.length <= ends.at(-1)) {
      const f = b[p++];
      flags.push(f);
      if (f & 8) for (let n = b[p++]; n > 0; n--) flags.push(f);
    }
    const axis = (short, same) => {
      let v = 0;
      return flags.map((f) => {
        if (f & short) v += f & same ? b[p++] : -b[p++];
        else if (!(f & same)) { v += b.readInt16BE(p); p += 2; }
        return v;
      });
    };
    const xs = axis(2, 16), ys = axis(4, 32);
    let i = 0;
    return ends.map((end) => { const c = []; for (; i <= end; i++) c.push([xs[i], ys[i], (flags[i] & 1) === 1]); return c; });
  };
  return { upem, find, contours, advance: (glyph) => b.readUInt16BE(at.hmtx + Math.min(glyph, widths - 1) * 4) };
}

/** 輪郭の点を SVG のパスにする。曲線の外の点が続くときは、その真ん中を通る（TrueType の決まり） */
function toPath(contours) {
  const middle = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, true];
  return contours.map((c) => {
    const first = c.findIndex((q) => q[2]);
    const points = first < 0 ? [middle(c.at(-1), c[0]), ...c] : [...c.slice(first), ...c.slice(0, first)];
    let d = `M${points[0][0]} ${points[0][1]}`;
    for (let i = 1; i < points.length; i++) {
      const q = points[i], next = points[(i + 1) % points.length];
      if (q[2]) { d += `L${q[0]} ${q[1]}`; continue; }
      const end = next[2] ? next : middle(q, next);
      d += `Q${q[0]} ${q[1]} ${end[0]} ${end[1]}`;
      if (next[2]) i++;
    }
    return d + "Z";
  }).join("");
}

// ---- 名前 ----
/** 名前を、書体と幅の付いた字の並びにする。どの書体にも無い飾りは抜く。文字が無いときは、違う名前になってしまうので作らない（サイトは共通のカードを出す） */
async function lettersOf(name) {
  const letters = [];
  for (const c of name.normalize("NFC").replace(/[\p{C}\ufe00-\ufe0f\u{e0100}-\u{e01ef}\u{1f3fb}-\u{1f3ff}]/gu, "").trim()) {
    let letter;
    for (const style of FONTS) {
      const font = await openFont(style), glyph = font.find(c.codePointAt(0));
      if (!glyph) continue;
      letter = { c, style, font, glyph, width: font.advance(glyph) / font.upem * style.scale };
      break;
    }
    if (letter) letters.push(letter);
    else if (/[\p{L}\p{N}]/u.test(c)) throw new Error("名前に、描ける書体の無い字があります");
  }
  if (!letters.some(({ c }) => c.trim())) throw new Error("名前に、描ける字がありません");
  return letters;
}

const widthOf = (letters) => letters.reduce((n, l) => n + l.width, 0);
const NOT_FIRST = /[、。，．・：；？！゛゜ヽヾゝゞ々ー〜～…‥’”）〕］｝〉》」』】ぁぃぅぇぉっゃゅょゎゕゖァィゥェォッャュョヮヵヶ!?),.:;\]}\s]/u, NOT_LAST = /[‘“（〔［｛〈《「『【([{]/u, WORD = /[\p{Script=Latin}\p{Nd}'_-]/u;
/** a と b の間で行を替えてよいか（行の頭に来ない字・英語の単語の途中では替えない） */
const canBreak = (a, b) => !NOT_FIRST.test(b.c) && !NOT_LAST.test(a.c) && !(WORD.test(a.c) && WORD.test(b.c));

/** 幅 limit（字の大きさを1とする）に収まるように行に分ける。替えてよい所が無ければ、収まる所で替える */
function wrap(letters, limit) {
  const lines = [];
  for (let from = 0; from < letters.length;) {
    let to = from + 1, good = 0;
    for (let w = letters[from].width; to < letters.length; to++) {
      if (canBreak(letters[to - 1], letters[to])) good = to;
      w += letters[to].width;
      if (w > limit && letters[to].c.trim()) break;
    }
    if (to < letters.length && good) to = good;
    lines.push(letters.slice(from, to));
    from = to;
  }
  return lines.map((line) => line.slice(0, line.findLastIndex((l) => l.c.trim()) + 1));
}

/** 名前の字の大きさと行。1行に入る大きさにし、小さくなりすぎる長い名前は、行の長さをそろえて折り返す */
function layout(letters) {
  // 1.04 は、見本の字の幅の見積もりと同じ（行の左右に少しだけ余りを残す）
  let size = Math.min(TEXT.big, Math.max(TEXT.small, 516 / (widthOf(letters) * 1.04)));
  for (;; size *= 0.94) {
    const full = TEXT.width / size;
    let lines = wrap(letters, full);
    if (lines.length > 1) {   // 行の数を変えずに、いちばん狭くできる幅を探す
      let narrow = 0, wide = full;
      for (let i = 0; i < 12; i++) {
        const middle = (narrow + wide) / 2;
        if (wrap(letters, middle).length > lines.length) narrow = middle; else wide = middle;
      }
      lines = wrap(letters, wide);
    }
    const height = lines.length * size * TEXT.line + TEXT.gap + LOGO.height;
    if (height <= TEXT.height - 30) return { size, lines, top: (TEXT.height - height) / 2 };
  }
}

function drawName({ size, lines, top }) {
  const center = TEXT.left + TEXT.width / 2;
  return lines.map((line, i) => {
    // Klee One の行の中の、字の下の線の位置（行の高さ 1.25 の真ん中に、上 1.16・下 0.288 の字を置く）
    const y = top + size * (i * TEXT.line + (TEXT.line - 1.448) / 2 + 1.16);
    let x = center - widthOf(line) * size / 2;
    return line.map(({ style, font, glyph, width }) => {
      const k = size * style.scale / font.upem;
      const d = toPath(font.contours(glyph)), left = x;
      x += width * size;
      return d && `<path d="${d}" stroke-width="${style.edge * font.upem}" transform="translate(${left.toFixed(2)} ${(y - style.rise * size).toFixed(2)}) scale(${k.toFixed(5)} ${(-k).toFixed(5)})"/>`;
    }).join("");
  }).join("");
}

// ---- 絵 ----
// 紙の地と、公式サイトと同じ柄（global.css の --bd-motif を 1.5 倍）
const HEART = "M0 3C-3 .8-4-.6-4-1.8A2 2 0 0 1 0-2.4A2 2 0 0 1 4-1.8C4-.6 3 .8 0 3Z", STAR = "M0-4Q.6-.6 4 0Q.6.6 0 4Q-.6.6-4 0Q-.6-.6 0-4Z";
const GROUND = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630"><defs><pattern id="m" width="112" height="148" patternUnits="userSpaceOnUse" patternTransform="scale(1.5)">
  <path d="M56 0L112 74L56 148L0 74Z" fill="none" stroke="#d9b86c" stroke-width="2" stroke-linecap="round" stroke-dasharray="0 6.5"/>
  <g fill="#eda5c6" fill-opacity=".45"><path transform="translate(56 0) scale(1.3)" d="${HEART}"/><path transform="translate(56 148) scale(1.3)" d="${HEART}"/></g>
  <g fill="#a9d4f2"><path transform="translate(0 74) scale(1.15)" d="${STAR}"/><path transform="translate(112 74) scale(1.15)" d="${STAR}"/></g>
  </pattern></defs><rect width="1200" height="630" fill="${PAPER}"/><rect width="1200" height="630" fill="url(#m)" opacity=".3"/></svg>`;
// 写真の左は、紙に溶けるように薄くする
const FADE = `<svg xmlns="http://www.w3.org/2000/svg" width="${PHOTO.width}" height="${PHOTO.height}"><defs><linearGradient id="f" gradientUnits="userSpaceOnUse" x1="0" x2="144">${
  [[0, 0], [21.6, 0.08], [45.6, 0.28], [74.4, 0.6], [105.6, 0.87], [144, 1]].map(([x, a]) => `<stop offset="${x / 144}" stop-opacity="${a}"/>`).join("")}</linearGradient></defs><rect width="100%" height="100%" fill="url(#f)"/></svg>`;

export async function renderCard({ name, photo }) {
  const text = layout(await lettersOf(name));
  const [face, logo] = await Promise.all([
    sharp(photo).resize(PHOTO.width, PHOTO.height, { fit: "cover", position: "top" }).ensureAlpha().composite([{ input: Buffer.from(FADE), blend: "dest-in" }]).png().toBuffer(),
    sharp(await asset("logo.webp")).resize({ width: LOGO.width }).png().toBuffer(),
  ]);
  const words = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630"><g fill="${INK}" stroke="${INK}" stroke-linejoin="round">${drawName(text)}</g></svg>`;
  return sharp(Buffer.from(GROUND)).composite([
    { input: face, left: PHOTO.left, top: 0 },
    { input: Buffer.from(words), left: 0, top: 0 },
    { input: logo, left: TEXT.left + (TEXT.width - LOGO.width) / 2, top: Math.round(TEXT.height - text.top - LOGO.height) },
  ]).flatten({ background: PAPER }).jpeg({ quality: 88, mozjpeg: true }).toBuffer();
}
