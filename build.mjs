// Bloom Dates! のワールドが読むキャストの一覧と写真を、GitHub Pages に置く形に作る（決定§406）。
//
// シフト管理アプリの出し口（FEED_API）から一覧（版2）と小さい写真を読み、dist/ に次の物を書く:
//   casts.json                  一覧。アプリが返した文字のまま置く（署名が付いているので、ここでは中身を作り直さない）
//   lineup-{g}-0.jpg・lineup-{g}-1.jpg  今夜の出勤の人の写真をまとめた画像。1枚に8人ぶん（横4 × 縦2・1マス 480 × 853）。
//                               g は一覧の lineupGen（0〜7）。今の世代の2枚だけを置く
//   photo-{slot}.jpg            枠ごとの写真（480 × 853）。写真のある枠だけ
//   small-0.jpg・small-1.jpg    全員の写真を小さくまとめた画像。1枚に32人ぶん（横8 × 縦4・1マス 240 × 427）
//
// ■ ワールドが全員の写真を読まない理由（2026-12-01 オーナーの決定）
//   キャストは64人まで増えるが、1回の開催に出勤するのは16人まで。VRChat の画像は5秒に1枚しか読めず、1辺 2048 まで、
//   読んだ画像1枚ごとに VRAM を約 17 MB 使い、読む URL はワールドを作るときに決めておく必要がある。
//   そこでワールドは lineup-{g}-0.jpg と lineup-{g}-1.jpg の2枚だけを読む。small-k.jpg はワールドに埋め込む予備の写真の元にする。
//
// ■ lineup の画像の名前に世代を入れる理由
//   GitHub Pages はファイルごとに別々に10分ほど覚えておくので、新しい casts.json と古い lineup の画像（またはその逆）が組になり得る。
//   アプリは lineup の中身（枠の並びと、その人たちの写真の番号）が変わるたびに lineupGen を進める（7 の次は 0）。
//   ワールドは8世代ぶんの URL を持ち、casts.json の lineupGen の画像を読む。古い casts.json は古い世代の名前を読むので、
//   中身の合う画像か、置き場に無い（404）かのどちらかになり、別人の顔をマスに出さない
//
// ■ 写真の位置（ワールドの Udon と同じ決まり）
//   lineup-{g}-k.jpg の i 番目のマス = 一覧の lineup[k*8 + i] の枠の写真。lineup が短ければ残りのマスは地の色
//   small-k.jpg の i 番目のマス = 枠 k*32 + i の写真
//   マスは左上から右へ、次に下の段へ数える。写真の無いマスは地の色のままにする。
//   まとめた画像はいつも全部書く。dist/ は毎回空にしてから書く（外した写真や古い世代の画像を残さない。置き場は毎回 dist/ の中身だけになる）。
//
// ■ 写真は一覧で見た番号を付けて読む
//   一覧を読んでから写真を読むまでのあいだに写真が出し直される・外されると、別の写真を古い番号で置いてしまう。
//   そこで写真は /api/world-feed/photos/{slot}?p={一覧の p} で読み、アプリが 409（番号が違う）を返したら一覧から1回だけ読み直す。
//   2回目も違えば止める（置き場は前のまま。アプリは一覧が変わると次の流し込みを起動する）。
//
// 置き場には、過去の一覧と写真を履歴として残さない（dist/ はリポジトリに入れず、Pages へ直接出す）。
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import sharp from "sharp";

/** この処理が読める一覧の版 */
export const FEED_VERSION = 2;
/** ワールドの正式キャストの枠（0〜63） */
export const SLOT_COUNT = 64;
/** 1回の開催に出勤する人数の上限（決定§412） */
export const LINEUP_MAX = 16;
/** lineup の画像の世代の数（lineupGen は 0〜7） */
export const LINEUP_GENERATIONS = 8;

// 枠ごとの写真と、出勤の人の写真をまとめた画像の1マス
export const CELL_W = 480;
export const CELL_H = 853;
export const COLS = 4;
export const ROWS = 2;
export const PER_ATLAS = COLS * ROWS;
export const LINEUP_ATLAS_COUNT = LINEUP_MAX / PER_ATLAS;

// 全員の写真を小さくまとめた画像の1マス（画像は 1920 × 1708）
export const SMALL_W = 240;
export const SMALL_H = 427;
export const SMALL_COLS = 8;
export const SMALL_ROWS = 4;
export const PER_SMALL = SMALL_COLS * SMALL_ROWS;
export const SMALL_ATLAS_COUNT = SLOT_COUNT / PER_SMALL;

const BACKGROUND = { r: 232, g: 228, b: 238 };
const JPEG = { quality: 84, mozjpeg: true };

/** lineup の画像のファイル名（世代 gen の k 枚目） */
export function lineupFile(gen, k) {
  return `lineup-${gen}-${k}.jpg`;
}

/** lineup の何番目かから、何枚目の lineup 画像のどこに置くか */
export function lineupCellOf(index) {
  const cell = index % PER_ATLAS;
  return { atlas: Math.floor(index / PER_ATLAS), left: (cell % COLS) * CELL_W, top: Math.floor(cell / COLS) * CELL_H };
}

/** 枠の番号から、何枚目の small 画像のどこに置くか */
export function smallCellOf(slot) {
  const cell = slot % PER_SMALL;
  return { atlas: Math.floor(slot / PER_SMALL), left: (cell % SMALL_COLS) * SMALL_W, top: Math.floor(cell / SMALL_COLS) * SMALL_H };
}

async function get(api, token, path) {
  const res = await fetch(`${api}${path}`, { headers: { Authorization: `Bearer ${token}` } });
  return res;
}

/** 一覧の形を確かめる（形が違う物を置かない。置くと、ワールドが読めなくなる） */
export function checkFeed(feed) {
  if (!feed || typeof feed !== "object") throw new Error("一覧の形が違います");
  if (feed.v !== FEED_VERSION) {
    throw new Error(`一覧の版が違います: v=${JSON.stringify(feed.v)}（この処理が読めるのは版${FEED_VERSION}だけです）`);
  }
  if (!Number.isInteger(feed.rev) || !Array.isArray(feed.casts) || !Array.isArray(feed.lineup) || !Array.isArray(feed.names) || typeof feed.sig !== "string") {
    throw new Error("一覧の形が違います");
  }
  const seen = new Set();
  for (const cast of feed.casts) {
    if (!Number.isInteger(cast.slot) || cast.slot < 0 || cast.slot >= SLOT_COUNT || seen.has(cast.slot)) {
      throw new Error(`枠の番号が違います: ${cast.slot}`);
    }
    seen.add(cast.slot);
  }
  if (!Number.isInteger(feed.lineupGen) || feed.lineupGen < 0 || feed.lineupGen >= LINEUP_GENERATIONS) {
    throw new Error(`lineup の画像の世代が違います: ${JSON.stringify(feed.lineupGen)}`);
  }
  if (feed.lineup.length > LINEUP_MAX) throw new Error(`今夜の出勤の人が多すぎます: ${feed.lineup.length}人`);
  const inLineup = new Set();
  for (const slot of feed.lineup) {
    if (!seen.has(slot) || inLineup.has(slot)) throw new Error(`今夜の出勤の枠の番号が違います: ${slot}`);
    inLineup.add(slot);
  }
}

/** まとめた画像を1枚書く */
function writeAtlas(file, width, height, layers) {
  return sharp({ create: { width, height, channels: 3, background: BACKGROUND } })
    .composite(layers)
    .jpeg(JPEG)
    .toFile(file);
}

/** 一覧を読んだあとに写真が出し直された・外された（アプリが 409 を返した） */
class PhotoChanged extends Error {}

/**
 * 一覧と、一覧に載っている写真を読む。写真は一覧で見た番号（p）を付けて読み、
 * アプリの今の写真と番号が違えば（409）PhotoChanged を投げる（別の写真を古い番号で置かない）
 */
async function fetchFeed(api, token) {
  const feedRes = await get(api, token, "/api/world-feed");
  if (!feedRes.ok) throw new Error(`一覧を読めませんでした: ${feedRes.status}`);
  const text = await feedRes.text();
  const feed = JSON.parse(text);
  checkFeed(feed);

  // 枠ごとの写真を 480 × 853 にそろえる（劣化を重ねないよう、ここでは PNG のまま持つ）
  const photos = new Map();
  for (const cast of feed.casts) {
    if (!cast.p) continue;
    const res = await get(api, token, `/api/world-feed/photos/${cast.slot}?p=${cast.p}`);
    if (res.status === 409 || res.status === 404) throw new PhotoChanged(`枠 ${cast.slot} の写真が、一覧を読んだあとに変わりました`);
    if (!res.ok) throw new Error(`枠 ${cast.slot} の写真を読めませんでした: ${res.status}`);
    const cell = await sharp(Buffer.from(await res.arrayBuffer()))
      .rotate()
      .resize(CELL_W, CELL_H, { fit: "cover", position: "centre" })
      .png({ compressionLevel: 1 })
      .toBuffer();
    photos.set(cast.slot, cell);
  }
  return { text, feed, photos };
}

// 写真の上端を残す。小さな原本にも同じ比率の枠を使い、拡大はしない。
export async function sitePhoto(original) {
  const image = sharp(original).rotate();
  const { autoOrient: { width, height } } = await image.metadata();
  const unit = Math.min(120, Math.floor(width / 9), Math.floor(height / 16));
  const crop = image.resize(9 * unit, 16 * unit, { fit: "cover", position: "top" });
  let jpeg;
  for (const quality of [84, 74, 62, 48]) {
    jpeg = await crop.clone().jpeg({ quality, mozjpeg: true }).toBuffer();
    if (jpeg.length <= 500_000) break;
  }
  return jpeg;
}

async function siteImages({ api, token, out, cache, feed, log }) {
  for (const { p, id, slot, name, cat } of feed.casts) {
    if (!p) continue;
    const file = `photo-${p}.jpg`;
    let photo;
    try {
      photo = cache && await readFile(`${cache}/${file}`).catch(() => null);
      if (!photo) {
        const res = await fetch(`${api}/api/world-feed/originals/${slot}?p=${p}`, {
          headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15000),
        });
        if (!res.ok) {
          await res.body?.cancel();
          throw new Error("原本を取得できませんでした");
        }
        photo = await sitePhoto(Buffer.from(await res.arrayBuffer()));
      }
      await mkdir(`${out}/site`, { recursive: true });
      await writeFile(`${out}/site/${file}`, photo);
    } catch {
      log(`::warning::枠 ${slot} のサイト用の写真を作れませんでした`);
      continue;
    }

    // 背景とカードは片方を作れなくても、もう片方は残す。
    try {
      const { renderGlow } = await import("./glow.mjs");
      await writeFile(`${out}/site/glow-${p}.webp`, await renderGlow(photo));
    } catch {
      log(`::warning::枠 ${slot} のサイト用の背景を作れませんでした`);
    }
    try {
      // 名前だけが変わる場合もあるため、カードは毎回作り直す。読み込みの失敗もこの人だけにとどめる。
      const { renderCard } = await import("./card.mjs");
      const card = await renderCard({ name, category: cat === "f" ? "female" : "male", photo });
      await writeFile(`${out}/site/card-${id}.jpg`, card);
    } catch {
      log(`::warning::枠 ${slot} のサイト用のカードを作れませんでした`);
    }
  }
}

export async function build({ api, token, out = "dist", cache, log = console.log }) {
  if (!api || !token) throw new Error("FEED_API と FEED_TOKEN が要ります");
  // 写真が途中で変わったら、一覧から1回だけ読み直す。2回目も変わったら止める（置き場は前のまま。次の起動で作り直す）
  let fetched;
  for (let attempt = 1; !fetched; attempt++) {
    try {
      fetched = await fetchFeed(api, token);
    } catch (error) {
      if (!(error instanceof PhotoChanged) || attempt >= 2) throw error;
      log(`${error.message}。一覧から読み直します`);
    }
  }
  const { text, feed, photos } = fetched;

  // 毎回空のフォルダに書く（外した写真や古い世代の画像を残さない）
  await rm(out, { recursive: true, force: true });
  await mkdir(out, { recursive: true });
  await writeFile(`${out}/casts.json`, text);
  await writeFile(`${out}/.nojekyll`, "");
  await writeFile(`${out}/index.html`, "<!doctype html><meta charset=\"utf-8\"><title>Bloom Dates!</title>\n");

  for (const [slot, cell] of photos) await sharp(cell).jpeg(JPEG).toFile(`${out}/photo-${slot}.jpg`);

  const lineupLayers = Array.from({ length: LINEUP_ATLAS_COUNT }, () => []);
  feed.lineup.forEach((slot, index) => {
    const cell = photos.get(slot);
    if (!cell) return;
    const { atlas, left, top } = lineupCellOf(index);
    lineupLayers[atlas].push({ input: cell, left, top });
  });
  for (let k = 0; k < LINEUP_ATLAS_COUNT; k++) {
    await writeAtlas(`${out}/${lineupFile(feed.lineupGen, k)}`, COLS * CELL_W, ROWS * CELL_H, lineupLayers[k]);
  }

  const smallLayers = Array.from({ length: SMALL_ATLAS_COUNT }, () => []);
  for (const [slot, cell] of photos) {
    const { atlas, left, top } = smallCellOf(slot);
    const input = await sharp(cell).resize(SMALL_W, SMALL_H, { fit: "cover", position: "centre" }).png({ compressionLevel: 1 }).toBuffer();
    smallLayers[atlas].push({ input, left, top });
  }
  for (let k = 0; k < SMALL_ATLAS_COUNT; k++) {
    await writeAtlas(`${out}/small-${k}.jpg`, SMALL_COLS * SMALL_W, SMALL_ROWS * SMALL_H, smallLayers[k]);
  }

  await siteImages({ api, token, out, cache, feed, log });
  const summary = { rev: feed.rev, casts: feed.casts.length, photos: photos.size, lineup: feed.lineup.length, lineupGen: feed.lineupGen };
  log(`rev ${summary.rev}: キャスト ${summary.casts} 人・写真 ${summary.photos} 枚・今夜の出勤 ${summary.lineup} 人（世代 ${summary.lineupGen}）`);
  return summary;
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith("build.mjs")) {
  build({ api: process.env.FEED_API, token: process.env.FEED_TOKEN, cache: ".site-photos" }).catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
