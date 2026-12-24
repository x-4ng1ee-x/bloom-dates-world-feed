// ワールドの書き出しが終わったあと、同じ一覧から公式サイト用の画像だけを作る。
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import sharp from "sharp";

// 公式サイトと画像生成側で同じ値を作る。カードのデザインを変えたら両方の版を上げる。
const CARD_DESIGN = 1;
export function cardVersion(photo, name) {
  // 版・写真の提出番号・名前を、ファイル名に使える短い値にする（FNV-1a 64ビット）。
  let hash = 0xcbf29ce484222325n;
  for (const byte of new TextEncoder().encode(`${CARD_DESIGN}:${photo}:${name}`)) {
    hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * 0x100000001b3n);
  }
  return hash.toString(16).padStart(16, "0");
}

// 写真の上端を残す。小さな原本にも同じ比率の枠を使い、拡大はしない。
export async function sitePhoto(original) {
  const image = sharp(original).rotate().flatten({ background: "#fff" });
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

export async function buildSite({ api, token, out = "dist", cache, log = console.log }) {
  if (!api || !token) throw new Error("FEED_API と FEED_TOKEN が要ります");
  const feed = JSON.parse(await readFile(`${out}/casts.json`, "utf8"));
  const casts = feed.casts.filter((cast) => cast.p);
  if (!casts.length) return;
  await mkdir(`${out}/site`, { recursive: true });

  // 原本の取得に時間がかかっても全員分を順番に待たずに済むよう、同時に4人まで進める。
  async function render({ p, id, slot, name, cat }) {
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
      await writeFile(`${out}/site/${file}`, photo);
    } catch {
      log(`::warning::枠 ${slot} のサイト用の写真を作れませんでした`);
      return;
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
      await writeFile(`${out}/site/card-${id}-${cardVersion(p, name)}.jpg`, card);
    } catch {
      log(`::warning::枠 ${slot} のサイト用のカードを作れませんでした`);
    }
  }
  const queue = casts.values();
  async function run() {
    for (const cast of queue) await render(cast);
  }
  await Promise.all(Array.from({ length: 4 }, run));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await buildSite({ api: process.env.FEED_API, token: process.env.FEED_TOKEN, cache: ".site-photos" });
}
