# Street Workshop

[繁體中文](README.md) · English

Redesign the cross-section of a street together: move and resize lanes, pin comments, compare plans, hold a ranked vote and print a two-page A4 proposal.
No accounts. The content stays in your own browser and no server keeps any of it. It works offline.

![Two windows editing the same street: a car lane is selected on the left, a refuge on the right, and each window shows what the other is editing](docs/images/sync-en.png)

*Two windows with the same room open (example data).*

![The two A4 pages: sections before and after, a comparison of indicators, the result of the vote and the comments](docs/images/a4-en.png)

*The printed proposal (example data).*

## Status

**Prototype.** What exists:

- Shared editing of a street section, up to 4 plans to compare, pinned comments and a ranked vote.
- A two-page A4 proposal with the sections before and after and estimated indicators.
- Chinese and English, full keyboard use, and no sideways scrolling at 320 pixels.
- Rooms are saved in the browser (IndexedDB) and encrypted. The key is only in the `#key=` part of the address.

## Limits to know first

- **Only tabs of one browser sync by themselves.** Connecting devices and NAT traversal are not built. Another device needs an exported room file.
- **The room link is the key.** Anyone who has it can read, change and delete everything. So can anyone with the QR code on a proposal; the page asks before printing one.
- **The vote does not stop anyone from voting twice.** Another browser or cleared data can vote again. It helps a group agree and is not a formal ballot.
- **The indicators are estimates** from widths. They are not a traffic survey, do not replace a design review, and have not been reviewed by a traffic professional. The thresholds come from Taiwanese design standards.
- Tested in desktop Chrome only. **Not tested:** real phones, real printers, Safari, Firefox.

## Running it

You need Node 24 or later and Rust with `wasm32-unknown-unknown`. There are no npm packages to install.

```
cargo build --release --locked --target wasm32-unknown-unknown -p wasm-custom
cargo run --locked -p bindgen -- target/wasm32-unknown-unknown/release/wasm_custom.wasm target/glue/custom
printf '{"type":"module"}' > target/glue/custom/package.json
node web/serve.mjs          # prints the address to open
node web/build.mjs          # for a static host: writes web/dist
```

The page starts in Chinese. The button at the top right switches to English, and the browser remembers it.

Guides (**example scenarios, not real cases**):

1. [A narrow street at a school](docs/guides/school-street.md#english): one computer and a projector
2. [A six-lane main road](docs/guides/bus-corridor.md#english): groups make one plan each, then vote
3. [A market street](docs/guides/market-street.md#english): people who cannot meet pass a room file on

## Documentation

[docs/DEPLOY.md](docs/DEPLOY.md) (deployment, security headers, CI, WebMCP) has an English summary. The rest is in Chinese: [indicators, counting and printing](docs/WORKSHOP.md), [saving, encryption and sync](docs/SYNC.md), [choice of the sync core](docs/ARCHITECTURE.md). The [section file format](docs/section.schema.json) is this project's own.

The sync core is a small CRDT written in Rust for this project (`crates/crdt-custom`, compiled to WASM). The `loro` and `automerge` crates are kept for comparison only.

See [CONTRIBUTING.md](CONTRIBUTING.md) to take part and the [issues](https://github.com/kbs0830/street-workshop/issues) for progress.
By [@kbs0830](https://github.com/kbs0830) · [kbs0830.com](https://kbs0830.com). Released under the [MIT License](LICENSE).
