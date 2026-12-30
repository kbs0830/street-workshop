#[path = "../../wasm_api.rs"]
mod api;
api::room!(crdt_automerge::AutomergeStore);
