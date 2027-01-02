# 發布、安全標頭、CI 與 WebMCP（issue #4）

English summary at the [end](#english-summary).

## 1. 放上靜態主機

```
node web/build.mjs [資料夾]     # 預設 web/dist，要先有 target/glue/custom（見 README）
```

- 產出的檔案跟 `node web/serve.mjs` 送出的**完全一樣**（同一份 `web/site.mjs`；`web/test/site.test.ts` 逐檔比對），所以本機測到的就是上線的。`.ts` 只去掉型別、改名 `.js`，沒有打包。
- 要放在網域**根目錄**：WASM 從 `/glue/…` 載入。
- 主機要支援 `_headers`（Cloudflare Pages、Netlify 的格式）。不支援的主機（例如 GitHub Pages）只剩頁面裡的 `<meta>` CSP，少了 `frame-ancestors`、COOP、CORP 等，請在主機上另外設定。
- **還沒有實際部署過**。標頭只在本機伺服器驗證。

## 2. 標頭

寫在 `web/_headers`，只有這一份。

| 標頭 | 值 | 理由 |
|---|---|---|
| Content-Security-Policy | `default-src 'none'`，腳本只准 `'self' 'wasm-unsafe-eval'`，樣式、連線、圖片只准 `'self'`；`frame-ancestors`、`base-uri`、`form-action` 都是 `'none'` | 頁面看得到房間金鑰，任何外來腳本都等於外洩。沒有行內腳本與行內樣式 |
| Content-Security-Policy-Report-Only | `require-trusted-types-for 'script'; trusted-types 'none'` | 先觀察。沒有設回報網址（不收集資料），違規只出現在 console，瀏覽器測試會因此失敗 |
| Cross-Origin-Opener-Policy | `same-origin` | 別的網站拿不到這個視窗 |
| Cross-Origin-Resource-Policy | `same-origin` | 別的網站不能嵌入這裡的檔案 |
| Referrer-Policy | `no-referrer` | 網址裡有金鑰（`#` 後面本來就不會送出，這是第二層） |
| Permissions-Policy、X-Content-Type-Options | 關掉相機、定位、麥克風、付款、USB；`nosniff` | 用不到的全部關掉 |

CSP 管不到 WebRTC：要連到哪裡由程式決定，目前 `iceServers` 是空的。

`/.well-known/security.txt` 的聯絡方式是 GitHub 的私下回報網址，**要在倉庫設定開啟 Private vulnerability reporting 才能用**。`Expires` 到期後單元測試會失敗，提醒確認聯絡方式並更新日期。
`/llms.txt` 給語言模型看的簡介，內容以限制為主。

## 3. CI

| Job | 內容 |
|---|---|
| `test` | fmt、clippy、Rust 測試、三個核心的 WASM 大小、Node 單元測試 |
| `supply-chain` | `cargo deny check`（授權、漏洞、來源）；`cargo cyclonedx` 產生 WASM 那個 crate 的 CycloneDX 1.5 SBOM，放在 artifact `sbom` |
| `browser` | `web/e2e/run.mjs` 與 `workshop.mjs`，用 runner 自帶的 Chrome |

- Action 全部鎖 40 碼 commit SHA，註解寫版本。2027-01-01 對過官方倉庫：checkout v7.0.1、setup-node v7.2.0、upload-artifact v7.0.2。
- `cargo-deny`、`cargo-cyclonedx` 用 `cargo install --locked` 裝固定版本，不另外引入第三方 Action。
- Playwright 只裝 `playwright-core`，版本與雜湊鎖在 `web/e2e/package-lock.json`。**Chrome 沒有鎖版本**：它跟著 runner 更新，好處是測到真的在用的 Chrome，代價是它升版可能讓這個 job 突然失敗（log 第一行有版本）。

## 4. WebMCP：目前不做

2027-01-01 查的結果：

- 規格是 W3C 社群小組的[草稿](https://webmachinelearning.github.io/webmcp/)（2026-12-29），不在標準軌道上。
- 草稿的入口是 `window.toolManager`，Chrome 159、160 的[文件](https://developer.chrome.com/docs/ai/webmcp/updates)還是 `document.modelContext`，更早是 `navigator.modelContext`。名稱還在變。
- Chrome 在[原生試用](https://chromestatus.com/feature/5117755740913664)階段，計畫 162 版推出；試用要替每個網域申請權杖，這個專案還沒有固定網域。Mozilla 表示正面，WebKit 反對。

不做的理由：名稱未定，現在寫的過幾版就要重寫，也沒有辦法在沒有權杖的網域驗證；而且房間裡的留言是任何拿到連結的人寫的，交給代理程式讀就是現成的提示注入管道，又能改、刪整個房間。
等 Chrome 正式推出、名稱定案後再評估，從唯讀的工具（讀斷面與指標，不含留言）開始。

## English summary

- `node web/build.mjs` writes the site to `web/dist`, byte for byte what `serve.mjs` serves. Deploy it at the root of a domain on a host that reads `_headers` (Cloudflare Pages, Netlify). It has not been deployed yet.
- All headers are in `web/_headers`: a CSP that starts from `default-src 'none'` and has no inline script or style (`'wasm-unsafe-eval'` is there for the WASM core), Trusted Types in report-only mode, COOP and CORP `same-origin`. Hosts that ignore the file get only the CSP in the pages.
- `security.txt` points to GitHub's private vulnerability reporting, which has to be enabled in the repository settings.
- CI pins actions to full commit SHAs, runs `cargo deny`, uploads a CycloneDX SBOM and runs the browser checks with the runner's Chrome. Playwright is locked; that Chrome is not.
- WebMCP is not implemented: on 2027-01-01 it was a community group draft in an origin trial, its entry point had just been renamed, WebKit opposed it, and comments written by strangers would become a prompt injection path into a room an agent can edit.
