use automerge::transaction::Transactable;
use automerge::{AutoCommit, ChangeHash, ROOT, ReadDoc, ScalarValue, Value};
use street_core::{Entries, Error, Store, Val};

pub struct AutomergeStore(AutoCommit);

impl Store for AutomergeStore {
    const LIBRARY: u8 = 2;

    // Automerge picks a random actor id for every document it creates or loads.
    fn new(_peer: u64) -> Self {
        Self(AutoCommit::new())
    }

    fn load(snapshot: &[u8], _peer: u64) -> Result<Self, Error> {
        AutoCommit::load(snapshot)
            .map(Self)
            .map_err(|_| Error::Corrupt)
    }

    fn write(&mut self, changes: Vec<(String, Option<Val>)>) -> Result<(), Error> {
        for (key, value) in changes {
            match value {
                Some(value) => {
                    let value: ScalarValue = match value {
                        Val::Int(i) => ScalarValue::Int(i),
                        Val::Str(s) => ScalarValue::Str(s.into()),
                    };
                    self.0.put(ROOT, key, value).expect("root map");
                }
                None => self.0.delete(ROOT, key).expect("root map"),
            }
        }
        Ok(())
    }

    fn entries(&self) -> Entries {
        self.0
            .keys(ROOT)
            .filter_map(|k| {
                let (value, _) = self.0.get(ROOT, k.as_str()).ok()??;
                let Value::Scalar(scalar) = value else {
                    return None;
                };
                match scalar.as_ref() {
                    ScalarValue::Int(i) => Some((k, Val::Int(*i))),
                    ScalarValue::Str(s) => Some((k, Val::Str(s.to_string()))),
                    _ => None,
                }
            })
            .collect()
    }

    fn commit(&mut self) {
        self.0.commit();
    }

    fn snapshot(&mut self) -> Vec<u8> {
        self.0.save()
    }

    fn version(&mut self) -> Vec<u8> {
        self.0.get_heads().iter().flat_map(|h| h.0).collect()
    }

    fn export_since(&mut self, version: &[u8]) -> Result<Vec<u8>, Error> {
        let heads: Vec<ChangeHash> = version
            .chunks(32)
            .map(|c| c.try_into().map(ChangeHash))
            .collect::<Result<_, _>>()
            .map_err(|_| Error::Corrupt)?;
        Ok(self.0.save_after(&heads))
    }

    fn import(&mut self, data: &[u8]) -> Result<(), Error> {
        self.0
            .load_incremental(data)
            .map(drop)
            .map_err(|_| Error::Corrupt)
    }
}
