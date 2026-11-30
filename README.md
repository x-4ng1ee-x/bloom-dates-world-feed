# bloom-dates-world-feed

Bloom Dates! の VRChat のワールドが読む、キャストの一覧と写真の置き場です。GitHub Pages で配ります。

VRChat のワールドは、決まった置き場（`*.github.io` など）の文字と画像だけを、見る人の設定を変えずに読めます。シフト管理アプリの中身を、このリポジトリの処理が GitHub Pages に置きます。

## 置く物

| ファイル | 中身 |
| --- | --- |
| `casts.json` | キャストの一覧。シフト管理アプリが作った文字のまま置く |
| `atlas-0.jpg` 〜 `atlas-3.jpg` | 写真をまとめた画像。1枚に8人ぶん（横4 × 縦2・1マス 480 × 853） |

枠の番号 `slot`（0〜31）の写真は、`atlas-(slot ÷ 8 の商).jpg` の、`slot` を 8 で割った余りの番目のマスに入ります。マスは左上から右へ、次に下の段へ数えます。

一覧と写真は、このリポジトリの履歴には入れません。処理が作った物を Pages へ直接出します。

## 動かし方

- シフト管理アプリが、一覧の中身が変わったときに `publish` を起動します。1日1回の定期の起動は予備です。
- 手で動かすときは、Actions の `publish` で「Run workflow」を押します。

## 設定

| 種類 | 名前 | 中身 |
| --- | --- | --- |
| Variables | `FEED_API` | シフト管理アプリの URL（`https://shift.bloom-dates.com`）。入れるまで処理は動かない |
| Secrets | `FEED_TOKEN` | シフト管理アプリの出し口を読むためのトークン（アプリの `WORLD_FEED_TOKEN` と同じ値） |

## 手元で確かめる

```bash
npm ci
npm test
```
