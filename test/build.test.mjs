// 流し込みの処理の確かめ。仮のアプリ（手元の HTTP サーバー）から読ませて、できた物を見る。
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import sharp from "sharp";
import {
  CELL_H,
  CELL_W,
  COLS,
  ROWS,
  SMALL_COLS,
  SMALL_H,
  SMALL_ROWS,
  SMALL_W,
  build,
  checkFeed,
  lineupCellOf,
  lineupFile,
  smallCellOf,
} from "../build.mjs";

const TOKEN = "test-token-0123456789";
const color = (r, g, b, w = 480, h = 853) =>
  sharp({ create: { width: w, height: h, channels: 3, background: { r, g, b } } }).jpeg().toBuffer();
const feedOf = (casts, lineup = [], extra = {}) => ({ v: 2, rev: 1, casts, lineup, lineupGen: 0, names: [], sig: "", ...extra });

/**
 * 仮のアプリ。feed は一覧（文字か値。関数なら読むたびに呼ぶ）。photos は枠ごとの写真で、
 * 画像だけならどの番号でも返し、{ p, bytes } なら番号（?p=）が違うと 409 を返す（無い写真も 409）
 */
async function withApp(feed, photos, run, originals) {
  const server = createServer((req, res) => {
    if (req.headers.authorization !== `Bearer ${TOKEN}`) {
      res.writeHead(401).end();
      return;
    }
    const url = new URL(req.url, "http://localhost");
    if (url.pathname === "/api/world-feed") {
      const value = typeof feed === "function" ? feed() : feed;
      res.writeHead(200, { "content-type": "application/json" }).end(typeof value === "string" ? value : JSON.stringify(value));
      return;
    }
    if (originals && url.pathname.startsWith("/api/world-feed/originals/")) {
      originals(url, res);
      return;
    }
    const match = /^\/api\/world-feed\/photos\/(\d+)$/.exec(url.pathname);
    const photo = match && (typeof photos === "function" ? photos() : photos)[Number(match[1])];
    const expected = url.searchParams.get("p");
    if (photo?.bytes) {
      if (expected !== null && Number(expected) !== photo.p) res.writeHead(409).end();
      else res.writeHead(200, { "content-type": "image/jpeg" }).end(photo.bytes);
    } else if (photo) res.writeHead(200, { "content-type": "image/jpeg" }).end(photo);
    else res.writeHead(expected === null ? 404 : 409).end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const out = await mkdtemp(join(tmpdir(), "world-feed-"));
  try {
    return await run(`http://127.0.0.1:${server.address().port}`, out);
  } finally {
    server.close();
    await rm(out, { recursive: true, force: true });
  }
}

async function pixel(file, x, y) {
  const { data } = await sharp(file).extract({ left: x, top: y, width: 1, height: 1 }).raw().toBuffer({ resolveWithObject: true });
  return [...data];
}
const near = (actual, expected) => actual.every((v, i) => Math.abs(v - expected[i]) <= 12);
const BG = [232, 228, 238];

// サイト側に構文の誤りがあっても、ワールドのテストを読み込めるようにする。
test("公式サイト用のカードは公式サイトと同じ写真番号と名前から同じ版を作る", async () => {
  const { cardVersion } = await import("../build-site.mjs");
  assert.equal(cardVersion(22, "朝露"), "781052ced3f5c072");
  assert.notEqual(cardVersion(23, "朝露"), cardVersion(22, "朝露"));
});

test("公式サイト用の写真の透明部分は白になる", async () => {
  const { sitePhoto } = await import("../build-site.mjs");
  const original = await sharp({ create: { width: 90, height: 160, channels: 4, background: "#00000000" } }).png().toBuffer();
  assert.ok(near(await pixel(await sitePhoto(original), 45, 80), [255, 255, 255]));
});

test("公式サイト用の写真は上を残し、拡大せずに9対16に切る。撮影情報は残さない", async () => {
  const { sitePhoto } = await import("../build-site.mjs");
  const original = await sharp(await color(0, 0, 200, 180, 600))
    .composite([{ input: await color(200, 0, 0, 180, 80), top: 0, left: 0 }]).withMetadata().jpeg().toBuffer();
  const photo = await sitePhoto(original);
  const meta = await sharp(photo).metadata();
  assert.deepEqual([meta.width, meta.height, meta.format, meta.exif], [180, 320, "jpeg", undefined]);
  assert.ok(near(await pixel(photo, 90, 30), [200, 0, 0]));
  const large = await sitePhoto(await color(0, 120, 0, 1440, 2560));
  assert.ok(large.length <= 500_000);
  const size = await sharp(large).metadata();
  assert.deepEqual([size.width, size.height], [1080, 1920]);
});

test("公式サイト用の原本の取得に失敗してもワールドとほかの人の写真を置き、次回は縮小済みの写真からカードを作る", async () => {
  const { buildSite, cardVersion } = await import("../build-site.mjs");
  const feed = feedOf([{ id: 8, slot: 1, name: "若葉", cat: "m", p: 21 }, { id: 9, slot: 2, name: "朝露", cat: "f", p: 22 }]);
  const photo = await color(30, 110, 10);
  const reads = [];
  await withApp(feed, { 1: photo, 2: photo }, async (api, out) => {
    const logs = [];
    const opts = { api, token: TOKEN, out: join(out, "dist"), log: (s) => logs.push(s) };
    await build(opts);
    assert.deepEqual(reads, []);
    assert.ok(!(await readdir(opts.out)).includes("site"));
    await buildSite(opts);
    assert.ok(logs.some((s) => s.includes("warning") && s.includes("枠 1")));
    const old = `card-9-${cardVersion(22, "朝露")}.jpg`;
    assert.deepEqual(await readdir(join(out, "dist/site")).then((files) => files.sort()), [old, "glow-22.webp", "photo-22.jpg"]);
    assert.ok(await readFile(join(out, "dist/photo-1.jpg")));
    const meta = await sharp(join(out, "dist/site", old)).metadata();
    assert.deepEqual([meta.width, meta.height, meta.format], [1200, 630, "jpeg"]);
    const glow = await sharp(join(out, "dist/site/glow-22.webp")).metadata();
    assert.deepEqual([glow.width, glow.height, glow.format, glow.exif], [48, 80, "webp", undefined]);
    feed.casts[1].name = "新緑";
    const next = { ...opts, out: join(out, "next"), cache: join(out, "dist/site") };
    await build(next);
    await buildSite(next);
    assert.deepEqual(await readFile(join(out, "next/site/photo-22.jpg")), await readFile(join(out, "dist/site/photo-22.jpg")));
    assert.ok(await readFile(join(out, "next/site", `card-9-${cardVersion(22, "新緑")}.jpg`)));
    assert.ok(!(await readdir(join(out, "next/site"))).includes(old));
    assert.ok(await readFile(join(out, "next/site/glow-22.webp")));
    assert.deepEqual(reads.sort(), ["/api/world-feed/originals/1?p=21", "/api/world-feed/originals/1?p=21", "/api/world-feed/originals/2?p=22"]);
  }, (url, res) => {
    reads.push(url.pathname + url.search);
    if (url.search === "?p=21") res.writeHead(409).end();
    else res.writeHead(200).end(photo);
  });
});

test("lineup の何番目かと枠の番号から、画像の番号とマスの位置が決まる", () => {
  assert.deepEqual(lineupCellOf(0), { atlas: 0, left: 0, top: 0 });
  assert.deepEqual(lineupCellOf(3), { atlas: 0, left: 3 * CELL_W, top: 0 });
  assert.deepEqual(lineupCellOf(4), { atlas: 0, left: 0, top: CELL_H });
  assert.deepEqual(lineupCellOf(8), { atlas: 1, left: 0, top: 0 });
  assert.deepEqual(lineupCellOf(15), { atlas: 1, left: 3 * CELL_W, top: CELL_H });
  assert.deepEqual(smallCellOf(0), { atlas: 0, left: 0, top: 0 });
  assert.deepEqual(smallCellOf(7), { atlas: 0, left: 7 * SMALL_W, top: 0 });
  assert.deepEqual(smallCellOf(8), { atlas: 0, left: 0, top: SMALL_H });
  assert.deepEqual(smallCellOf(31), { atlas: 0, left: 7 * SMALL_W, top: 3 * SMALL_H });
  assert.deepEqual(smallCellOf(32), { atlas: 1, left: 0, top: 0 });
  assert.deepEqual(smallCellOf(63), { atlas: 1, left: 7 * SMALL_W, top: 3 * SMALL_H });
});

test("形の違う一覧は置かない", () => {
  // 版1や知らない版は、版が違うとはっきり言って止める
  assert.throws(() => checkFeed({ v: 1, rev: 1, casts: [], names: [], sig: "" }), /一覧の版が違います: v=1/);
  assert.throws(() => checkFeed({ v: 3, rev: 1, casts: [], lineup: [], names: [], sig: "" }), /一覧の版が違います: v=3/);
  assert.throws(() => checkFeed(null), /一覧の形が違います/);
  assert.throws(() => checkFeed({ v: 2, rev: 1, casts: [], names: [], sig: "" }), /一覧の形が違います/);
  // 枠の番号は 0〜63
  assert.throws(() => checkFeed(feedOf([{ slot: 64 }])), /枠の番号が違います: 64/);
  assert.throws(() => checkFeed(feedOf([{ slot: -1 }])));
  assert.throws(() => checkFeed(feedOf([{ slot: 1 }, { slot: 1 }])));
  checkFeed(feedOf([{ slot: 0 }, { slot: 31 }, { slot: 63 }], [0, 63]));
  // lineup の画像の世代は 0〜7 の整数
  for (const lineupGen of [undefined, -1, 8, 1.5, "3"]) {
    assert.throws(() => checkFeed(feedOf([{ slot: 0 }], [0], { lineupGen })), /lineup の画像の世代が違います/);
  }
  checkFeed(feedOf([{ slot: 0 }], [0], { lineupGen: 7 }));
  // lineup は一覧に載っている枠を、重ねずに16人まで
  assert.throws(() => checkFeed(feedOf([{ slot: 0 }], [5])), /今夜の出勤の枠の番号が違います: 5/);
  assert.throws(() => checkFeed(feedOf([{ slot: 0 }], [0, 0])));
  assert.throws(() => checkFeed(feedOf([{ slot: 0 }], ["0"])));
  const many = Array.from({ length: 17 }, (_, slot) => ({ slot }));
  assert.throws(() => checkFeed(feedOf(many, many.map((c) => c.slot))), /多すぎます: 17人/);
  checkFeed(feedOf(many, many.slice(0, 16).map((c) => c.slot)));
});

test("一覧は文字のまま置き、枠ごとの写真・今夜の出勤の画像・小さくまとめた画像を書く", async () => {
  // 写真: 枠1 赤・枠12 青（正方形をトリミング）・枠40 緑・枠63 黄。枠3 と 枠20〜25 は写真なし
  const casts = [
    { id: 1, slot: 1, name: "a", cat: "m", p: 41 },
    { id: 2, slot: 3, name: "写真なし", cat: "f", p: 0 },
    { id: 3, slot: 12, name: "b", cat: "f", p: 43 },
    ...[20, 21, 22, 23, 24, 25].map((slot) => ({ id: slot, slot, name: `n${slot}`, cat: "f", p: 0 })),
    { id: 40, slot: 40, name: "c", cat: "m", p: 44 },
    { id: 63, slot: 63, name: "d", cat: "f", p: 45 },
  ];
  // lineup の10番目（index 9）が枠40 → lineup-1 の2マス目
  const lineup = [1, 3, 12, 20, 21, 22, 23, 24, 25, 40];
  // 字の並びをわざと崩した文（作り直さずに置くことを確かめる）
  const feedText = JSON.stringify({ v: 2, rev: 7, casts, lineup, lineupGen: 3, names: ["aa"], sig: "00" }).replace('"rev"', '  "rev"');
  const photos = {
    1: await color(200, 30, 30),
    12: await color(30, 30, 200, 600, 600),
    40: await color(30, 180, 30),
    63: await color(230, 210, 30),
  };
  await withApp(feedText, photos, async (api, out) => {
    const result = await build({ api, token: TOKEN, out, log: () => {} });
    assert.deepEqual(result, { rev: 7, casts: 11, photos: 4, lineup: 10, lineupGen: 3 });
    assert.equal(await readFile(join(out, "casts.json"), "utf8"), feedText);

    const files = (await readdir(out)).sort();
    assert.deepEqual(files, [
      ".nojekyll",
      "casts.json",
      "index.html",
      "lineup-3-0.jpg",
      "lineup-3-1.jpg",
      "photo-1.jpg",
      "photo-12.jpg",
      "photo-40.jpg",
      "photo-63.jpg",
      "small-0.jpg",
      "small-1.jpg",
    ]);

    const size = async (name) => {
      const meta = await sharp(join(out, name)).metadata();
      return [meta.width, meta.height, meta.format];
    };
    for (const name of ["lineup-3-0.jpg", "lineup-3-1.jpg"]) assert.deepEqual(await size(name), [COLS * CELL_W, ROWS * CELL_H, "jpeg"]);
    assert.deepEqual([COLS * CELL_W, ROWS * CELL_H], [1920, 1706]);
    for (const name of ["small-0.jpg", "small-1.jpg"]) assert.deepEqual(await size(name), [SMALL_COLS * SMALL_W, SMALL_ROWS * SMALL_H, "jpeg"]);
    assert.deepEqual([SMALL_COLS * SMALL_W, SMALL_ROWS * SMALL_H], [1920, 1708]);
    for (const slot of [1, 12, 40, 63]) assert.deepEqual(await size(`photo-${slot}.jpg`), [CELL_W, CELL_H, "jpeg"]);

    // 枠ごとの写真
    assert.ok(near(await pixel(join(out, "photo-1.jpg"), 240, 400), [200, 30, 30]));
    assert.ok(near(await pixel(join(out, "photo-63.jpg"), 240, 400), [230, 210, 30]));

    // 今夜の出勤: lineup[0]=枠1 は1枚目の左上、lineup[1]=枠3 は写真なしで地の色、lineup[2]=枠12 は1枚目の3マス目、
    // lineup[9]=枠40 は2枚目の2マス目。2枚目の残りのマスは地の色
    const l0 = join(out, "lineup-3-0.jpg");
    const l1 = join(out, "lineup-3-1.jpg");
    assert.ok(near(await pixel(l0, 240, 400), [200, 30, 30]));
    assert.ok(near(await pixel(l0, CELL_W + 240, 400), BG));
    assert.ok(near(await pixel(l0, 2 * CELL_W + 240, 400), [30, 30, 200]));
    assert.ok(near(await pixel(l1, CELL_W + 240, 400), [30, 180, 30]));
    assert.ok(near(await pixel(l1, 2 * CELL_W + 240, 400), BG));
    assert.ok(near(await pixel(l1, 3 * CELL_W + 240, CELL_H + 400), BG));
    // 出勤でない枠63 は lineup の画像に入らない
    for (const file of [l0, l1]) {
      for (let i = 0; i < 8; i++) {
        const { left, top } = lineupCellOf(i);
        assert.ok(!near(await pixel(file, left + 240, top + 400), [230, 210, 30]));
      }
    }

    // 小さくまとめた画像: small-k の i 番目のマス = 枠 k*32+i
    const cellCenter = (slot) => {
      const { left, top } = smallCellOf(slot);
      return [left + SMALL_W / 2, top + Math.floor(SMALL_H / 2)];
    };
    assert.ok(near(await pixel(join(out, "small-0.jpg"), ...cellCenter(1)), [200, 30, 30]));
    assert.ok(near(await pixel(join(out, "small-0.jpg"), ...cellCenter(12)), [30, 30, 200]));
    assert.ok(near(await pixel(join(out, "small-0.jpg"), ...cellCenter(3)), BG));
    assert.ok(near(await pixel(join(out, "small-1.jpg"), ...cellCenter(40)), [30, 180, 30]));
    assert.ok(near(await pixel(join(out, "small-1.jpg"), ...cellCenter(63)), [230, 210, 30]));
    assert.ok(near(await pixel(join(out, "small-1.jpg"), ...cellCenter(33)), BG));
  });
});

test("今夜の開催が無い（lineup が空）ときも、まとめた画像は全部書く", async () => {
  const feed = feedOf([{ id: 1, slot: 0, name: "a", cat: "f", p: 9 }]);
  await withApp(feed, { 0: await color(200, 30, 30) }, async (api, out) => {
    const result = await build({ api, token: TOKEN, out, log: () => {} });
    assert.deepEqual(result, { rev: 1, casts: 1, photos: 1, lineup: 0, lineupGen: 0 });
    for (const k of [0, 1]) assert.ok(near(await pixel(join(out, lineupFile(0, k)), 240, 400), BG));
    assert.ok(near(await pixel(join(out, "small-0.jpg"), SMALL_W / 2, 200), [200, 30, 30]));
  });
});

test("トークンが違う・一覧を読めない・版が違うときは、何も置かずに失敗する", async () => {
  await withApp(feedOf([]), {}, async (api, out) => {
    await assert.rejects(build({ api, token: "wrong", out, log: () => {} }), /一覧を読めませんでした: 401/);
    await assert.rejects(readFile(join(out, "casts.json")));
  });
  await withApp({ v: 1, rev: 1, casts: [], names: [], sig: "" }, {}, async (api, out) => {
    await assert.rejects(build({ api, token: TOKEN, out, log: () => {} }), /一覧の版が違います: v=1/);
    await assert.rejects(readFile(join(out, "casts.json")));
  });
});

test("写真は一覧で見た番号を付けて読み、一覧を読んだあとに写真が変わったら一覧から1回だけ読み直す", async () => {
  // 1回目の一覧は写真9、アプリの今の写真は10（読み直した一覧は10）
  let reads = 0;
  const feed = () => feedOf([{ id: 1, slot: 0, name: "a", cat: "f", p: reads++ === 0 ? 9 : 10 }], [0], { rev: 2 + reads });
  const photos = { 0: { p: 10, bytes: await color(30, 180, 30) } };
  const logs = [];
  await withApp(feed, photos, async (api, out) => {
    const result = await build({ api, token: TOKEN, out, log: (line) => logs.push(line) });
    assert.equal(reads, 2);
    assert.deepEqual(result, { rev: 4, casts: 1, photos: 1, lineup: 1, lineupGen: 0 });
    assert.ok(near(await pixel(join(out, "photo-0.jpg"), 240, 400), [30, 180, 30]));
    assert.ok(logs.some((line) => line.includes("読み直します")));
  });
});

test("読み直しても写真が合わない（外された）ときは、何も置かずに失敗する", async () => {
  const feed = feedOf([{ id: 1, slot: 0, name: "a", cat: "f", p: 9 }], [0], { rev: 2 });
  await withApp(feed, {}, async (api, out) => {
    await assert.rejects(build({ api, token: TOKEN, out, log: () => {} }), /枠 0 の写真が、一覧を読んだあとに変わりました/);
    await assert.rejects(readFile(join(out, "casts.json")));
  });
});

test("毎回空のフォルダに書き、外した写真や古い世代の画像を残さない", async () => {
  const feed = feedOf([{ id: 1, slot: 5, name: "a", cat: "f", p: 9 }], [5], { lineupGen: 2 });
  await withApp(feed, { 5: await color(200, 30, 30) }, async (api, out) => {
    for (const name of ["photo-9.jpg", "lineup-1-0.jpg", "lineup-1-1.jpg", "atlas-0.jpg"]) await writeFile(join(out, name), "old");
    await build({ api, token: TOKEN, out, log: () => {} });
    assert.deepEqual((await readdir(out)).sort(), [
      ".nojekyll",
      "casts.json",
      "index.html",
      "lineup-2-0.jpg",
      "lineup-2-1.jpg",
      "photo-5.jpg",
      "small-0.jpg",
      "small-1.jpg",
    ]);
  });
});

test("lineup の画像の名前は世代ごとに変わり、今の世代の2枚だけを置く", async () => {
  assert.equal(lineupFile(0, 0), "lineup-0-0.jpg");
  assert.equal(lineupFile(7, 1), "lineup-7-1.jpg");
  const feed = feedOf([{ id: 1, slot: 5, name: "a", cat: "f", p: 9 }], [5], { lineupGen: 7 });
  await withApp(feed, { 5: await color(200, 30, 30) }, async (api, out) => {
    await build({ api, token: TOKEN, out, log: () => {} });
    const lineupFiles = (await readdir(out)).filter((name) => name.startsWith("lineup")).sort();
    assert.deepEqual(lineupFiles, ["lineup-7-0.jpg", "lineup-7-1.jpg"]);
    assert.ok(near(await pixel(join(out, "lineup-7-0.jpg"), 240, 400), [200, 30, 30]));
  });
});
