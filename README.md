# Street Workshop · 零伺服器多人共編公民街道改造白板

> **Local-first, zero-server collaborative street redesign whiteboard powered by a small Rust CRDT (WASM) and WebRTC.**
>
> 基於 2027 Local-First 架構與自寫 Rust CRDT（WASM）的多人即時街道改造共創白板——免註冊、斷網照改、P2P 同步、一鍵匯出公民提案共識 PDF。

- **License**: MIT
- **Target Stack (2027 Standards)**: Rust CRDT (`crates/crdt-custom`, WASM) · Local-First (IndexedDB) · WebRTC / Lightweight Signaling · TypeScript · React 19
- **Author**: [@kbs0830](https://github.com/kbs0830) · [kbs0830.com](https://kbs0830.com)

## Status / 目前進度

**Prototype, not a workshop tool yet.** What exists today: the sync core with undo/redo, and a bare test page that keeps a room in IndexedDB, encrypts it with a key held in the URL fragment, syncs tabs **of one browser** over WebRTC with live cursors, and exports/imports files. Connecting different devices and NAT traversal are not built.

目前是原型，還不是可以用的工具。已完成：同步核心與撤銷／重做，以及一個驗證頁（IndexedDB 本機存檔、網址 `#key=` 端對端加密、**同一瀏覽器**分頁間的 WebRTC 同步與游標、匯出／匯入檔）。跨裝置連線與 NAT 穿透沒有做；街道編輯介面、插針、投票畫面、A4 PDF 都還沒做。設計、威脅模型、量測結果與限制見 [docs/SYNC.md](docs/SYNC.md)。

執行方式見 [docs/SYNC.md](docs/SYNC.md) 第 7 節。

## Planned features / 規劃中的功能

- **True Local-First Architecture** — Every edit is persisted in local IndexedDB via a Rust CRDT (`crates/crdt-custom` compiled to WASM), works offline and merges concurrent edits (test page only so far).
- **Zero-Account Collaborative Rooms** — Share a room link (with optional E2E room key in URL `#fragment` so signaling servers never see content) to co-design a street cross-section, pin hazard notes, and vote on trade-offs with 5–20 residents, planners, or students simultaneously.
- **Interoperable Street Schema** — Compatible with Taiwan human-centered street width budgets (PPHPD person capacity, pedestrian crossing time, refuge island diagnostics) and exports a printable **A4 Consensus Proposal PDF** summarizing all participants' votes and before/after layouts.

## Sync core / 同步核心

Phase 0 實測後採用的候選是 `custom`（`crates/crdt-custom`，每個鍵一個 last-writer-wins 暫存器）。`loro`、`automerge` 兩組 crate 只留作對照量測，沒有通過大小與壞檔兩項門檻。數字、量法與已知限制見 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) 第 7～9 節。

## Roadmap / 開發藍圖

See [GitHub Issues](https://github.com/kbs0830/street-workshop/issues) for phased milestones:
1. Phase 0: sync core selection (`loro`, `automerge`, `custom`) measured; WebRTC NAT traversal not tested yet
2. Core Sync Engine: Conflict-free street document schema (segments, pins, votes, presence cursors) + local offline replay tests
3. Collaborative Workshop UI: Live multi-cursor street editor, hazard pinning, ranked voting & A4 Consensus PDF export
4. Privacy, E2EE & 2027 Web Standards: Fragment-key E2EE, strict CSP, bilingual `zh-TW`/`en`, WCAG 2.2 AA & `forced-colors`

## License

Released under the [MIT License](LICENSE).
