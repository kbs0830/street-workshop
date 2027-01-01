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
            /// Writes throw `TooLong`, `Full` or `Frozen` and then change nothing.
            pub fn add_segment(
                &mut self,
                at: usize,
                kind: u8,
                width_cm: u32,
            ) -> Result<String, JsError> {
                self.0.add_segment(at, kind, width_cm).map_err(js)
            }
            pub fn move_segment(&mut self, id: &str, to: usize) -> Result<(), JsError> {
                self.0.move_segment(id, to).map_err(js)
            }
            pub fn set_width(&mut self, id: &str, width_cm: u32) -> Result<(), JsError> {
                self.0.set_width(id, width_cm).map_err(js)
            }
            pub fn delete_segment(&mut self, id: &str) -> Result<(), JsError> {
                self.0.delete_segment(id).map_err(js)
            }
            pub fn vote(&mut self, participant: &str, ranking: &str) -> Result<(), JsError> {
                self.0.vote(participant, ranking).map_err(js)
            }
            pub fn add_pin(&mut self, at_cm: u32, text: &str) -> Result<String, JsError> {
                self.0.add_pin(at_cm, text).map_err(js)
            }
            pub fn add_note(&mut self, text: &str) -> Result<String, JsError> {
                self.0.add_note(text).map_err(js)
            }
            /// Benchmark workload: `count` cross-section edits (resize, move, add, delete).
            pub fn random_edits(&mut self, seed: u64, count: u32) -> Result<(), JsError> {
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
                            self.0.set_width(&ids[at], width).map_err(js)?;
                        }
                        5..=7 if !ids.is_empty() => {
                            let to = next(ids.len());
                            self.0.move_segment(&ids[at], to).map_err(js)?;
                            ids = self.0.segment_ids();
                        }
                        8 if ids.len() > 8 => {
                            self.0.delete_segment(&ids.remove(at)).map_err(js)?;
                        }
                        _ => {
                            self.0.add_segment(at, next(6) as u8, 200).map_err(js)?;
                            ids = self.0.segment_ids();
                        }
                    }
                }
                Ok(())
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
                for (id, pin) in &v.pins {
                    out += &format!("pin {id} {} {}\n", pin.at.unwrap_or(0), pin.text);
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
