use loro::{ExportMode, LoroDoc, LoroValue, VersionVector};
use street_core::{Entries, Error, Store, Val};

pub struct LoroStore(LoroDoc);

fn doc(peer: u64) -> LoroDoc {
    let doc = LoroDoc::new();
    // Only fails for the reserved id u64::MAX; the random default stays in that case.
    let _ = doc.set_peer_id(peer);
    doc
}

impl Store for LoroStore {
    const LIBRARY: u8 = 1;

    fn new(peer: u64) -> Self {
        Self(doc(peer))
    }

    fn load(snapshot: &[u8], peer: u64) -> Result<Self, Error> {
        let mut store = Self(doc(peer));
        store.import(snapshot)?;
        Ok(store)
    }

    fn write(&mut self, changes: Vec<(String, Option<Val>)>) -> Result<(), Error> {
        let map = self.0.get_map("s");
        for (key, value) in changes {
            match value {
                Some(value) => {
                    let value: LoroValue = match value {
                        Val::Int(i) => i.into(),
                        Val::Str(s) => s.into(),
                    };
                    map.insert(&key, value).expect("attached map");
                }
                None => map.delete(&key).expect("attached map"),
            }
        }
        Ok(())
    }

    fn entries(&self) -> Entries {
        let LoroValue::Map(map) = self.0.get_map("s").get_deep_value() else {
            return Entries::new();
        };
        map.iter()
            .filter_map(|(k, v)| match v {
                LoroValue::I64(i) => Some((k.clone(), Val::Int(*i))),
                LoroValue::String(s) => Some((k.clone(), Val::Str(s.to_string()))),
                _ => None,
            })
            .collect()
    }

    fn commit(&mut self) {
        self.0.commit();
    }

    fn snapshot(&mut self) -> Vec<u8> {
        self.0
            .export(ExportMode::Snapshot)
            .expect("snapshot export")
    }

    fn version(&mut self) -> Vec<u8> {
        self.0.oplog_vv().encode()
    }

    fn export_since(&mut self, version: &[u8]) -> Result<Vec<u8>, Error> {
        let from = VersionVector::decode(version).map_err(|_| Error::Corrupt)?;
        self.0
            .export(ExportMode::updates(&from))
            .map_err(|_| Error::Corrupt)
    }

    fn import(&mut self, data: &[u8]) -> Result<(), Error> {
        self.0.import(data).map(drop).map_err(|_| Error::Corrupt)
    }
}
