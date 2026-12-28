# CLAUDE.md
## 專案目標：`street-workshop`

打造 **Local-First、零中心資料庫、多人即時協作的公民街道改造白板**（Rust CRDT WASM ＋ IndexedDB ＋ WebRTC）。

### 架構與安全紅線
- **零個人資料伺服器**：不設帳號系統、不在中心伺服器儲存公民提案內容；WebRTC 信令僅交換 SDP/ICE（可選將房間對稱金鑰放在 URL `#hash` 中做端對端加密，信令伺服器完全無法解密）。
- **離線優先不變量**：兩個分頁斷網各自編輯、增刪車道與投票後重新連線，必須保證 100% 收斂至完全相同的 CRDT 狀態且不違反「道路總寬度不變量」。

## 開發原則（必守）

1. **公開倉庫零個資紅線**：本倉庫為公開開源專案，嚴禁提交任何本機電腦路徑、個人真實姓名、私人 Email、內網 IP、API 金鑰或未授權商業資料。
2. **證據優先與 Phase 0 閘門**：每項演算法、物理或資料集實作皆須先通過對應 Issue 的 Phase 0 可行性與精準度檢核；若實證未達門檻，誠實記錄數據並縮減或止損，絕不捏造參數或硬湊結論。
3. **2027 工程基準**：
   - Rust 一律採用 **Edition 2024**，並配 `deny.toml`（`cargo-deny`）檢查授權與漏洞；
   - 前端與工具鏈採用 **Node 24 LTS**、嚴格 TypeScript、零 `unsafe-inline` 腳本之 CSP（含 Trusted Types 規劃）、`@view-transition`、`forced-colors: active` 與 WCAG 2.2 AA / 320px 無溢出；
   - GitHub Actions 一律使用 Node 24 版 Action、鎖定完整 **40 碼 commit SHA**、設定最小 `permissions` 與 `timeout-minutes`；
   - 公開互動頁提供中英雙語（`zh-TW` + `en`）與清楚的模型假設／限制揭露。
