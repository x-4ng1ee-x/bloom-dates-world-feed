// 公式サイト用の絵（card.mjs・glow.mjs）。名前は作り物。
// 落ちてもワールドへの反映を止めないように、テスト名は「公式サイト用」で始め（publish.yml が別の段で走らせる）、試す物はテストの中で読み込む
import assert from "node:assert/strict";
import { test } from "node:test";
import sharp from "sharp";

const renderCard = async (...args) => (await import("../card.mjs")).renderCard(...args);
const renderGlow = async (...args) => (await import("../glow.mjs")).renderGlow(...args);
const plain = (r, g, b, width = 1080, height = 1920) => sharp({ create: { width, height, channels: 3, background: { r, g, b } } }).jpeg().toBuffer();

/** カードの中の、名前の字（いちばん濃い色）がある範囲 */
async function inkOf(card) {
  const { data, info } = await sharp(card).raw().toBuffer({ resolveWithObject: true });
  const box = { left: info.width, right: -1, top: info.height, bottom: -1 };
  for (let y = 0; y < info.height; y++) for (let x = 0; x < info.width; x++) {
    const i = (y * info.width + x) * info.channels;
    if (0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2] >= 60) continue;
    box.left = Math.min(box.left, x); box.right = Math.max(box.right, x); box.top = Math.min(box.top, y); box.bottom = Math.max(box.bottom, y);
  }
  return box;
}

for (const [what, name] of [
  ["1字", "森"], ["ふつうの長さ", "若葉ひより"], ["全角32字", "若葉朝露".repeat(8)], ["幅の広い半角32字", "W".repeat(32)], ["空白で区切った英語", "Sample Name Of A Long Guest Here"],
  ["記号と絵文字", "☆♪森🌸<b>&\"'😺†♫✦"], ["つなげた絵文字・国旗・肌の色", "👩‍💻森🇯🇵👍🏽"], ["分かれた濁点と異体字の印", "か\u3099き\u3099葛\u{e0100}"], ["行の頭に置けない字", "ちょっとまってー、いっしょにいこうよ〜！"],
]) {
  test(`公式サイト用のカードは、${what}の名前でも字が左の紙の中に収まる`, async () => {
    const card = await renderCard({ name, category: "female", photo: await plain(240, 235, 230) });
    const { width, height, format } = await sharp(card).metadata();
    assert.deepEqual([width, height, format], [1200, 630, "jpeg"]);
    assert.ok(card.length <= 300_000, `${card.length} バイト`);
    const ink = await inkOf(card);
    assert.ok(ink.right > ink.left && ink.bottom > ink.top, "字が描かれていない");
    // 上は切られることがある 15px を、下は X の題名の札が重なる所を避ける
    assert.ok(ink.left >= 45 && ink.right <= 585 && ink.top >= 15 && ink.bottom <= 340, JSON.stringify(ink));
  });
}

test("公式サイト用のカードは、小さい写真でも右側を写真で埋める", async () => {
  const card = await renderCard({ name: "若葉", category: "male", photo: await plain(200, 40, 40, 180, 320) });
  const [r, g] = await sharp(card).extract({ left: 1190, top: 620, width: 1, height: 1 }).raw().toBuffer();
  assert.ok(r > 180 && g < 70);
});

test("公式サイト用のカードは、描ける書体の無い文字があると作らない（違う名前で出さない）", async () => {
  const photo = await plain(240, 235, 230);
  await assert.rejects(renderCard({ name: "민지", category: "female", photo }), /描ける書体の無い字/);
  await assert.rejects(renderCard({ name: "\u200d ", category: "female", photo }), /描ける字がありません/);
});

test("公式サイト用の背景は、写真の色みを場所ごとに残して淡く明るくする", async () => {
  const photo = await sharp(await plain(190, 40, 30)).composite([{ input: await plain(30, 80, 190, 540, 1920), left: 540, top: 0 }]).jpeg().toBuffer();
  const { data, info } = await sharp(await renderGlow(photo)).raw().toBuffer({ resolveWithObject: true });
  assert.deepEqual([info.width, info.height, info.channels], [48, 80, 3]);
  const at = (x) => [...data.subarray((40 * 48 + x) * 3, (40 * 48 + x) * 3 + 3)];
  const [red, blue] = [at(4), at(43)];
  assert.ok(red[0] > red[2] + 20 && blue[2] > blue[0] + 20, JSON.stringify({ red, blue }));
  assert.ok(Math.min(...red, ...blue) > 190, "暗い所がある");
});

test("公式サイト用の背景は、白黒の写真でも真っ黒や真っ白にならない", async () => {
  for (const tone of [0, 128, 255]) {
    const { channels } = await sharp(await renderGlow(await plain(tone, tone, tone))).stats();
    for (const { min, max } of channels) assert.ok(min > 200 && max < 250, `${tone}: ${min}〜${max}`);
  }
});
