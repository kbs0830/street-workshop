# Street Workshop · 街道改造工作坊

繁體中文 · [English](README.en.md)

幾個人一起改一條街的斷面、插針留言、比較方案、排序投票，最後印成兩頁 A4 提案書。
不用註冊，內容只存在自己的瀏覽器，沒有伺服器保存任何東西；斷線時照樣能改。

![兩個視窗同時編輯同一條街：左邊選了車道，右邊選了庇護島，兩邊都看得到對方在改哪一塊](docs/images/sync-zh.png)

*兩個視窗開著同一個房間（示範資料）。*

![兩頁 A4 提案書：改造前後的斷面、指標比較、投票結果與留言](docs/images/a4-zh.png)

*印出來的提案書（示範資料）。*

## 目前進度

**原型。** 已完成：

- 多人共編街道斷面，最多比較 4 個方案；插針留言、排序投票。
- 兩頁 A4 提案書，含改造前後的斷面與估算指標。
- 中文與英文介面，鍵盤全程可用，320 像素寬不用左右捲動。
- 房間存在瀏覽器（IndexedDB）並加密，金鑰只在網址的 `#key=` 裡。

## 用之前要知道的限制

- **只有同一個瀏覽器的分頁會自動同步。** 跨裝置連線與 NAT 穿透沒有做；別的裝置要用匯出的房間檔。
- **房間連結就是鑰匙。** 拿到連結的人都能讀、改、刪全部內容。提案書上的 QR Code 也含金鑰，印之前會先問。
- **投票擋不了重複投。** 換瀏覽器或清除資料就能再投，結果適合現場凝聚共識，不能當正式表決。
- **指標是估算。** 用斷面寬度推估，不是交通量調查，也不能代替設計審查，沒有請交通專業審查過。
- 只在桌機的 Chrome 測過。**沒有測過**真的手機、真的印表機、Safari、Firefox。

## 怎麼用

需要 Node 24 以上與 Rust（含 `wasm32-unknown-unknown`）。不用安裝任何 npm 套件。

```
cargo build --release --locked --target wasm32-unknown-unknown -p wasm-custom
cargo run --locked -p bindgen -- target/wasm32-unknown-unknown/release/wasm_custom.wasm target/glue/custom
printf '{"type":"module"}' > target/glue/custom/package.json
node web/serve.mjs          # 印出網址，用瀏覽器打開
node web/build.mjs          # 要放上靜態主機時：產出 web/dist
```

使用指南（**情境範例，不是真實案例**）：

1. [學校門口的窄路](docs/guides/school-street.md)：一台電腦投影，大家輪流改
2. [六車道幹道](docs/guides/bus-corridor.md)：分組各做一個方案，再合起來投票
3. [市場街](docs/guides/market-street.md)：不能同時到場，用房間檔接力

## 文件

| 文件 | 內容 |
|---|---|
| [docs/WORKSHOP.md](docs/WORKSHOP.md) | 指標出處、計票規則、列印、語言與無障礙 |
| [docs/SYNC.md](docs/SYNC.md) | 存檔、加密、威脅模型、同步 |
| [docs/DEPLOY.md](docs/DEPLOY.md) | 發布到靜態主機、安全標頭、CI、WebMCP 評估 |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | 同步核心的選擇與量測 |
| [docs/section.schema.json](docs/section.schema.json) | 斷面檔格式（本專案自訂） |

同步核心是自寫的小型 Rust CRDT（`crates/crdt-custom`，編成 WASM）。`loro`、`automerge` 兩組 crate 只留作對照量測。

參與方式見 [CONTRIBUTING.md](CONTRIBUTING.md)，進度見 [GitHub Issues](https://github.com/kbs0830/street-workshop/issues)。
作者 [@kbs0830](https://github.com/kbs0830) · [kbs0830.com](https://kbs0830.com)。以 [MIT 授權](LICENSE)釋出。
