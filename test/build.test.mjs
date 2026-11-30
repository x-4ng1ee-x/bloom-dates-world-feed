// 流し込みの処理の確かめ。仮のアプリ（手元の HTTP サーバー）から読ませて、できた物を見る。
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import sharp from "sharp";
import { CELL_H, CELL_W, COLS, ROWS, build, cellOf, checkFeed } from "../build.mjs";

const TOKEN = "test-token-0123456789";
const color = (r, g, b, w = 480, h = 853) =>
  sharp({ create: { width: w, height: h, channels: 3, background: { r, g, b } } }).jpeg().toBuffer();

async function withApp(feed, photos, run) {
  const server = createServer((req, res) => {
    if (req.headers.authorization !== `Bearer ${TOKEN}`) {
      res.writeHead(401).end();
      return;
    }
    if (req.url === "/api/tool/world-feed") {
      res.writeHead(200, { "content-type": "application/json" }).end(typeof feed === "string" ? feed : JSON.stringify(feed));
      return;
    }
    const match = /^\/api\/tool\/world-feed\/photos\/(\d+)$/.exec(req.url);
    const photo = match && photos[Number(match[1])];
    if (photo) res.writeHead(200, { "content-type": "image/jpeg" }).end(photo);
    else res.writeHead(404).end();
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

test("枠の番号から、画像の番号とマスの位置が決まる", () => {
  assert.deepEqual(cellOf(0), { atlas: 0, left: 0, top: 0 });
  assert.deepEqual(cellOf(3), { atlas: 0, left: 3 * CELL_W, top: 0 });
  assert.deepEqual(cellOf(4), { atlas: 0, left: 0, top: CELL_H });
  assert.deepEqual(cellOf(8), { atlas: 1, left: 0, top: 0 });
  assert.deepEqual(cellOf(31), { atlas: 3, left: 3 * CELL_W, top: CELL_H });
});

test("形の違う一覧は置かない", () => {
  assert.throws(() => checkFeed({ v: 2, rev: 1, casts: [], names: [], sig: "" }));
  assert.throws(() => checkFeed({ v: 1, rev: 1, casts: [{ slot: 32 }], names: [], sig: "" }));
  assert.throws(() => checkFeed({ v: 1, rev: 1, casts: [{ slot: 1 }, { slot: 1 }], names: [], sig: "" }));
  checkFeed({ v: 1, rev: 1, casts: [{ slot: 0 }, { slot: 31 }], names: [], sig: "" });
});

test("一覧はアプリが返した文字のまま置き、写真は枠の位置に入る", async () => {
  // 字の並びをわざと崩した文（作り直さずに置くことを確かめる）
  const feedText = '{"v":1,  "rev":7,"casts":[{"id":5,"slot":1,"name":"みなと","cat":"m","p":41},{"id":9,"slot":12,"name":"はなこ","cat":"f","p":43},{"id":2,"slot":3,"name":"写真なし","cat":"f","p":0}],"names":["aa"],"sig":"00"}';
  const photos = { 1: await color(200, 30, 30), 12: await color(30, 30, 200, 600, 600) };
  await withApp(feedText, photos, async (api, out) => {
    const result = await build({ api, token: TOKEN, out, log: () => {} });
    assert.deepEqual(result, { rev: 7, casts: 3, photos: 2 });
    assert.equal(await readFile(join(out, "casts.json"), "utf8"), feedText);
    for (let i = 0; i < 4; i++) {
      const meta = await sharp(join(out, `atlas-${i}.jpg`)).metadata();
      assert.deepEqual([meta.width, meta.height, meta.format], [COLS * CELL_W, ROWS * CELL_H, "jpeg"]);
    }
    // 枠1 は1枚目の左から2マス目、枠12 は2枚目の下の段の左端
    assert.ok(near(await pixel(join(out, "atlas-0.jpg"), CELL_W + 240, 400), [200, 30, 30]));
    assert.ok(near(await pixel(join(out, "atlas-1.jpg"), 240, CELL_H + 400), [30, 30, 200]));
    // 写真の無いマス（枠0・枠3）は地の色
    assert.ok(near(await pixel(join(out, "atlas-0.jpg"), 240, 400), [232, 228, 238]));
    assert.ok(near(await pixel(join(out, "atlas-0.jpg"), 3 * CELL_W + 240, 400), [232, 228, 238]));
  });
});

test("トークンが違う・一覧を読めないときは、何も置かずに失敗する", async () => {
  await withApp({ v: 1, rev: 1, casts: [], names: [], sig: "" }, {}, async (api, out) => {
    await assert.rejects(build({ api, token: "wrong", out, log: () => {} }), /一覧を読めませんでした: 401/);
    await assert.rejects(readFile(join(out, "casts.json")));
  });
});

test("一覧を読んだあとに外れた写真（404）は飛ばして続ける", async () => {
  const feed = { v: 1, rev: 2, casts: [{ id: 1, slot: 0, name: "a", cat: "f", p: 9 }], names: [], sig: "" };
  await withApp(feed, {}, async (api, out) => {
    const result = await build({ api, token: TOKEN, out, log: () => {} });
    assert.deepEqual(result, { rev: 2, casts: 1, photos: 0 });
  });
});
