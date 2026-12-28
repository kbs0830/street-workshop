# Street Workshop · 零伺服器多人共編公民街道改造白板

> **Local-first, zero-server collaborative street redesign whiteboard powered by Rust CRDT (Loro/WASM) and WebRTC.**
>
> 基於 2027 Local-First 架構與 Rust CRDT（Loro/WASM）的多人即時街道改造共創白板——免註冊、斷網照改、P2P 同步、一鍵匯出公民提案共識 PDF。

- **License**: MIT
- **Target Stack (2027 Standards)**: Rust CRDT (Loro / Automerge WASM) · Local-First (IndexedDB) · WebRTC / Lightweight Signaling · TypeScript · React 19
- **Author**: [@kbs0830](https://github.com/kbs0830) · [kbs0830.com](https://kbs0830.com)

## What It Does / 核心功能

- **True Local-First Architecture** — Every edit is persisted immediately in local IndexedDB via a Rust CRDT (`Loro` / `Automerge` compiled to WASM). Works completely offline and merges concurrent edits automatically with zero conflicts.
- **Zero-Account Collaborative Rooms** — Share a room link (with optional E2E room key in URL `#fragment` so signaling servers never see content) to co-design a street cross-section, pin hazard notes, and vote on trade-offs with 5–20 residents, planners, or students simultaneously.
- **Interoperable Street Schema** — Compatible with Taiwan human-centered street width budgets (PPHPD person capacity, pedestrian crossing time, refuge island diagnostics) and exports a printable **A4 Consensus Proposal PDF** summarizing all participants' votes and before/after layouts.

## Roadmap / 開發藍圖

See [GitHub Issues](https://github.com/kbs0830/street-workshop/issues) for phased milestones:
1. Phase 0: Rust CRDT (`loro-crdt` vs `automerge`) WASM bundle size, IndexedDB persistence & WebRTC NAT-traversal benchmark
2. Core Sync Engine: Conflict-free street document schema (segments, pins, votes, presence cursors) + local offline replay tests
3. Collaborative Workshop UI: Live multi-cursor street editor, hazard pinning, ranked voting & A4 Consensus PDF export
4. Privacy, E2EE & 2027 Web Standards: Fragment-key E2EE, strict CSP, bilingual `zh-TW`/`en`, WCAG 2.2 AA & `forced-colors`

## License

Released under the [MIT License](LICENSE).
