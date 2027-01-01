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
    pub fn set_total(&mut self, total_cm: u32) -> Result<(), JsError> {
        self.0.set_total(total_cm).map_err(js)
    }
    pub fn set_title(&mut self, title: &str) -> Result<(), JsError> {
        self.0.set_title(title).map_err(js)
    }
    /// `plan` is a plan id, or empty for the street as it is today.
    pub fn add_segment_in(
        &mut self,
        plan: &str,
        at: usize,
        kind: u8,
        width_cm: u32,
    ) -> Result<String, JsError> {
        self.0.add_segment_in(plan, at, kind, width_cm).map_err(js)
    }
    /// `kinds` and `widths_cm` describe the same blocks, in order.
    pub fn add_plan(
        &mut self,
        name: &str,
        kinds: &[u8],
        widths_cm: &[u32],
    ) -> Result<String, JsError> {
        self.0.add_plan(name, &blocks(kinds, widths_cm)).map_err(js)
    }
    pub fn rename_plan(&mut self, id: &str, name: &str) -> Result<(), JsError> {
        self.0.rename_plan(id, name).map_err(js)
    }
    pub fn delete_plan(&mut self, id: &str) -> Result<(), JsError> {
        self.0.delete_plan(id).map_err(js)
    }
    pub fn replace_section(
        &mut self,
        plan: &str,
        kinds: &[u8],
        widths_cm: &[u32],
    ) -> Result<(), JsError> {
        self.0
            .replace_section(plan, &blocks(kinds, widths_cm))
            .map_err(js)
    }
    /// Without `at_cm` the pin is about the junction.
    pub fn add_pin_in(
        &mut self,
        plan: &str,
        at_cm: Option<u32>,
        text: &str,
    ) -> Result<String, JsError> {
        self.0.add_pin_in(plan, at_cm, text).map_err(js)
    }
    pub fn delete_pin(&mut self, id: &str) -> Result<(), JsError> {
        self.0.delete_pin(id).map_err(js)
    }
    /// The whole view as rows of six strings (see `web/src/model.ts`). Separate strings, so
    /// that nothing a participant types can pass for another row.
    pub fn rows(&self) -> Vec<String> {
        let v = self.0.view();
        let mut out = Vec::new();
        let mut row = |cells: [&str; 6]| out.extend(cells.map(String::from));
        row(["street", &v.total.to_string(), &v.title, "", "", ""]);
        for p in &v.plans {
            row(["plan", &p.id, &p.name, "", "", ""]);
        }
        let base = (&v.segments, &v.overflow);
        for (kept, overflow) in v
            .plans
            .iter()
            .map(|p| (&p.segments, &p.overflow))
            .chain([base])
        {
            for (list, over) in [(kept, ""), (overflow, "1")] {
                for s in list {
                    let (kind, width) = (s.kind.to_string(), s.width.to_string());
                    row(["seg", &s.plan, &s.id, &kind, &width, over]);
                }
            }
        }
        for (who, ranking) in &v.votes {
            row(["vote", who, &ranking.join(","), "", "", ""]);
        }
        for (id, pin) in &v.pins {
            let at = pin.at.map_or(String::new(), |at| at.to_string());
            row(["pin", id, &pin.plan, &at, &pin.text, ""]);
        }
        out
    }
}

fn blocks(kinds: &[u8], widths_cm: &[u32]) -> Vec<(u8, u32)> {
    kinds
        .iter()
        .copied()
        .zip(widths_cm.iter().copied())
        .collect()
}

fn counts(reverted: Option<street_core::Reverted>) -> Vec<u32> {
    reverted.map_or_else(Vec::new, |r| vec![r.applied, r.kept])
}
