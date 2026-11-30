// Bloom Dates! のワールドが読むキャストの一覧と写真を、GitHub Pages に置く形に作る（決定§406）。
//
// シフト管理アプリの出し口（FEED_API）から一覧と小さい写真を読み、dist/ に次の物を書く:
//   casts.json    一覧。アプリが返した文字のまま置く（署名が付いているので、ここでは中身を作り直さない）
//   atlas-0.jpg 〜 atlas-3.jpg   写真をまとめた画像。1枚に8人ぶん（横4 × 縦2）
//
// ■ 写真の位置（ワールドの Udon と同じ決まり）
//   枠の番号 slot（0〜31）の写真は、atlas-(slot ÷ 8 の商).jpg の中の、(slot を 8 で割った余り) 番目のマスに置く。
//   マスは左上から右へ、次に下の段へ数える。1マスは 480 × 853（アプリの小さい写真と同じ幅）で、画像は 1920 × 1706。
//   VRChat が読める画像は 2048 × 2048 までで、5秒に1枚しか読めないので、1人1枚にはしない。
//   写真の無いマスは地の色のままにする。4枚ともいつも書く（消えた写真が置き場に残らないようにする）。
//
// 置き場には、過去の一覧と写真を履歴として残さない（dist/ はリポジトリに入れず、Pages へ直接出す）。
import { mkdir, writeFile } from "node:fs/promises";
import sharp from "sharp";

export const CELL_W = 480;
export const CELL_H = 853;
export const COLS = 4;
export const ROWS = 2;
export const PER_ATLAS = COLS * ROWS;
export const SLOT_COUNT = 32;
export const ATLAS_COUNT = SLOT_COUNT / PER_ATLAS;
const BACKGROUND = { r: 232, g: 228, b: 238 };

/** 枠の番号から、何枚目の画像のどこに置くか */
export function cellOf(slot) {
  const cell = slot % PER_ATLAS;
  return { atlas: Math.floor(slot / PER_ATLAS), left: (cell % COLS) * CELL_W, top: Math.floor(cell / COLS) * CELL_H };
}

async function get(api, token, path) {
  const res = await fetch(`${api}${path}`, { headers: { Authorization: `Bearer ${token}` } });
  return res;
}

/** 一覧の形を確かめる（形が違う物を置かない。置くと、ワールドが読めなくなる） */
export function checkFeed(feed) {
  if (!feed || feed.v !== 1 || !Number.isInteger(feed.rev) || !Array.isArray(feed.casts) || !Array.isArray(feed.names) || typeof feed.sig !== "string") {
    throw new Error("一覧の形が違います");
  }
  const seen = new Set();
  for (const cast of feed.casts) {
    if (!Number.isInteger(cast.slot) || cast.slot < 0 || cast.slot >= SLOT_COUNT || seen.has(cast.slot)) {
      throw new Error(`枠の番号が違います: ${cast.slot}`);
    }
    seen.add(cast.slot);
  }
}

export async function build({ api, token, out = "dist", log = console.log }) {
  if (!api || !token) throw new Error("FEED_API と FEED_TOKEN が要ります");
  const feedRes = await get(api, token, "/api/tool/world-feed");
  if (!feedRes.ok) throw new Error(`一覧を読めませんでした: ${feedRes.status}`);
  const text = await feedRes.text();
  const feed = JSON.parse(text);
  checkFeed(feed);

  const layers = Array.from({ length: ATLAS_COUNT }, () => []);
  for (const cast of feed.casts) {
    if (!cast.p) continue;
    const res = await get(api, token, `/api/tool/world-feed/photos/${cast.slot}`);
    if (res.status === 404) {
      // 一覧を読んだあとに写真が外れた。次の流し込みで一覧の側も合う
      log(`枠 ${cast.slot}: 写真がありません`);
      continue;
    }
    if (!res.ok) throw new Error(`枠 ${cast.slot} の写真を読めませんでした: ${res.status}`);
    const { atlas, left, top } = cellOf(cast.slot);
    const input = await sharp(Buffer.from(await res.arrayBuffer()))
      .rotate()
      .resize(CELL_W, CELL_H, { fit: "cover", position: "centre" })
      .toBuffer();
    layers[atlas].push({ input, left, top });
  }

  await mkdir(out, { recursive: true });
  await writeFile(`${out}/casts.json`, text);
  await writeFile(`${out}/.nojekyll`, "");
  await writeFile(`${out}/index.html`, "<!doctype html><meta charset=\"utf-8\"><title>Bloom Dates!</title>\n");
  for (let i = 0; i < ATLAS_COUNT; i++) {
    await sharp({ create: { width: COLS * CELL_W, height: ROWS * CELL_H, channels: 3, background: BACKGROUND } })
      .composite(layers[i])
      .jpeg({ quality: 84, mozjpeg: true })
      .toFile(`${out}/atlas-${i}.jpg`);
  }
  log(`rev ${feed.rev}: キャスト ${feed.casts.length} 人・写真 ${layers.flat().length} 枚`);
  return { rev: feed.rev, casts: feed.casts.length, photos: layers.flat().length };
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith("build.mjs")) {
  build({ api: process.env.FEED_API, token: process.env.FEED_TOKEN }).catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
