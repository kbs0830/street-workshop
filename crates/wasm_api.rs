//! JavaScript surface shared by both WASM builds, so their sizes compare like for like.

macro_rules! room {
    ($store:ty) => {
        use street_core::{Store, Street};
        use wasm_bindgen::prelude::*;

        #[wasm_bindgen]
        pub struct Room(Street<$store>);

        fn js(e: street_core::Error) -> JsError {
            JsError::new(&format!("{e:?}"))
        }

        #[wasm_bindgen]
        impl Room {
            pub fn create(room: u64, total_cm: u32, peer: u64) -> Room {
                Room(Street::create(room, total_cm, peer))
            }
            pub fn join(snapshot: &[u8], peer: u64) -> Result<Room, JsError> {
                Street::join(snapshot, peer).map(Room).map_err(js)
            }
            pub fn add_segment(&mut self, at: usize, kind: u8, width_cm: u32) -> String {
                self.0.add_segment(at, kind, width_cm)
            }
            pub fn move_segment(&mut self, id: &str, to: usize) {
                self.0.move_segment(id, to)
            }
            pub fn set_width(&mut self, id: &str, width_cm: u32) {
                self.0.set_width(id, width_cm)
            }
            pub fn delete_segment(&mut self, id: &str) {
                self.0.delete_segment(id)
            }
            pub fn vote(&mut self, participant: &str, ranking: &str) {
                self.0.vote(participant, ranking)
            }
            pub fn add_pin(&mut self, at_cm: u32, text: &str) -> String {
                self.0.add_pin(at_cm, text)
            }
            pub fn add_note(&mut self, text: &str) -> String {
                self.0.add_note(text)
            }
            /// Benchmark workload: `count` cross-section edits (resize, move, add, delete).
            pub fn random_edits(&mut self, seed: u64, count: u32) {
                let mut x = seed | 1;
                let mut next = move |n: usize| {
                    x ^= x << 13;
                    x ^= x >> 7;
                    x ^= x << 17;
                    (x % n.max(1) as u64) as usize
                };
                let mut ids = self.0.segment_ids();
                for _ in 0..count {
                    let roll = next(10);
                    let at = next(ids.len());
                    match roll {
                        0..=4 if !ids.is_empty() => {
                            let width = 150 + next(400) as u32;
                            self.0.set_width(&ids[at], width);
                        }
                        5..=7 if !ids.is_empty() => {
                            let to = next(ids.len());
                            self.0.move_segment(&ids[at], to);
                            ids = self.0.segment_ids();
                        }
                        8 if ids.len() > 8 => {
                            self.0.delete_segment(&ids.remove(at));
                        }
                        _ => {
                            self.0.add_segment(at, next(6) as u8, 200);
                            ids = self.0.segment_ids();
                        }
                    }
                }
            }
            /// The normalised street as one line per item.
            pub fn view_text(&self) -> String {
                let v = self.0.view();
                let mut out = format!("total {}\n", v.total);
                for s in &v.segments {
                    out += &format!("seg {} {} {}\n", s.id, s.kind, s.width);
                }
                out += &format!("overflow {}\n", v.overflow.len());
                for (who, ranking) in &v.votes {
                    out += &format!("vote {who} {}\n", ranking.join(">"));
                }
                for (id, (at, text)) in &v.pins {
                    out += &format!("pin {id} {at} {text}\n");
                }
                for (id, text) in &v.notes {
                    out += &format!("note {id} {text}\n");
                }
                out
            }
            pub fn snapshot(&mut self) -> Vec<u8> {
                self.0.store.snapshot()
            }
            pub fn version(&mut self) -> Vec<u8> {
                self.0.store.version()
            }
            pub fn export_since(&mut self, version: &[u8]) -> Result<Vec<u8>, JsError> {
                self.0.store.export_since(version).map_err(js)
            }
            /// Live sync from a peer. Files from disk go through `import_file`.
            pub fn import(&mut self, data: &[u8]) -> Result<(), JsError> {
                self.0.store.import(data).map_err(js)
            }
            pub fn export_file(&mut self) -> Result<Vec<u8>, JsError> {
                self.0.export_file().map_err(js)
            }
            pub fn import_file(&mut self, bytes: &[u8]) -> Result<(), JsError> {
                self.0.import_file(bytes).map_err(js)
            }
        }
    };
}
pub(crate) use room;
