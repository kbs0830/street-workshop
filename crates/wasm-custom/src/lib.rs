#[path = "../../wasm_api.rs"]
mod api;
api::room!(crdt_custom::CustomStore);

/// What the app needs beyond the surface all three candidates are measured with.
#[wasm_bindgen]
impl Room {
    /// Empty when there is nothing to undo, otherwise `[fields undone, fields left alone]`.
    pub fn undo(&mut self) -> Result<Vec<u32>, JsError> {
        self.0.undo().map(counts).map_err(js)
    }
    pub fn redo(&mut self) -> Result<Vec<u32>, JsError> {
        self.0.redo().map(counts).map_err(js)
    }
    pub fn can_undo(&self) -> bool {
        self.0.can_undo()
    }
    pub fn can_redo(&self) -> bool {
        self.0.can_redo()
    }
    pub fn room_id(&self) -> u64 {
        self.0.room()
    }
    /// A live update from a peer; one from another room is refused.
    pub fn sync_import(&mut self, data: &[u8]) -> Result<(), JsError> {
        self.0.sync_import(data).map_err(js)
    }
    /// The three `visible_*` lists describe the drawn segments, in order.
    pub fn visible_ids(&self) -> Vec<String> {
        self.0.view().segments.into_iter().map(|s| s.id).collect()
    }
    pub fn visible_kinds(&self) -> Vec<u8> {
        self.0.view().segments.into_iter().map(|s| s.kind).collect()
    }
    pub fn visible_widths(&self) -> Vec<u32> {
        self.0
            .view()
            .segments
            .into_iter()
            .map(|s| s.width)
            .collect()
    }
}

fn counts(reverted: Option<street_core::Reverted>) -> Vec<u32> {
    reverted.map_or_else(Vec::new, |r| vec![r.applied, r.kept])
}
