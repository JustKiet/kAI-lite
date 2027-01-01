use serde::{Deserialize, Serialize};
use std::time::Duration;
use tokio::sync::Mutex;

#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "macos")]
#[path = "vault/macos.rs"]
mod native;
#[cfg(windows)]
#[path = "vault/windows.rs"]
mod native;

/// The account that signed in last. After a sign-out or an expired session only the token goes, so the browser can
/// still be pointed at the same account.
#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
pub struct Remembered {
    pub name: String,
    pub email: Option<String>,
    pub refresh_token: Option<String>,
}

enum Operation {
    Read,
    Write(String),
    Delete,
}

type Reply = Result<Option<Vec<u8>>, ()>;

#[cfg(target_os = "linux")]
async fn perform(id: &str, op: Operation) -> Reply {
    match op {
        Operation::Read => linux::read(id).await.map_err(|_| ()),
        Operation::Write(text) => linux::write(id, &text).await.map(|_| None).map_err(|_| ()),
        Operation::Delete => linux::delete(id).await.map(|_| None).map_err(|_| ()),
    }
}

#[cfg(any(target_os = "macos", windows))]
async fn perform(deployment: &str, op: Operation) -> Reply {
    use sha2::{Digest, Sha256};
    // Bound the name and preserve case-sensitive deployment isolation on Windows.
    let id = format!("{:x}", Sha256::digest(deployment.as_bytes()));
    // A timed-out OS dialog may still finish. Hold the lock through the blocking
    // call so a late write cannot overtake a subsequent sign-out.
    static LOCK: Mutex<()> = Mutex::const_new(());
    let guard = LOCK.lock().await;
    tokio::task::spawn_blocking(move || {
        let _guard = guard;
        match op {
            Operation::Read => native::read(&id),
            Operation::Write(text) => native::write(&id, &text).map(|_| None),
            Operation::Delete => native::delete(&id).map(|_| None),
        }
    })
    .await
    .map_err(|_| ())?
}

enum Store {
    System(String),
    #[cfg(test)]
    Memory(Option<Vec<u8>>),
    #[cfg(test)]
    Unavailable,
}

#[derive(Clone, Copy, Serialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Warning {
    Read,
    Save,
    Cleanup,
}

pub struct Vault {
    state: Mutex<(Store, Option<Warning>)>,
    notify: Box<dyn Fn(Option<Warning>) + Send + Sync>,
}

impl Vault {
    pub fn new(
        deployment: String,
        notify: impl Fn(Option<Warning>) + Send + Sync + 'static,
    ) -> Self {
        Self {
            state: Mutex::new((Store::System(deployment), None)),
            notify: Box::new(notify),
        }
    }

    #[cfg(test)]
    pub fn memory() -> Self {
        Self {
            state: Mutex::new((Store::Memory(None), None)),
            notify: Box::new(|_| {}),
        }
    }

    async fn run(&self, op: Operation) -> Option<Remembered> {
        let mut state = self.state.lock().await;
        let failure = match &op {
            // Never resume an older record after rotation or cleanup failed.
            Operation::Read if matches!(state.1, Some(Warning::Save | Warning::Cleanup)) => {
                return None;
            }
            Operation::Read => Warning::Read,
            Operation::Write(_) => Warning::Save,
            Operation::Delete => Warning::Cleanup,
        };
        let result = match &mut state.0 {
            Store::System(id) => tokio::time::timeout(Duration::from_secs(60), perform(id, op))
                .await
                .unwrap_or(Err(())),
            #[cfg(test)]
            Store::Memory(record) => match op {
                Operation::Read => Ok(record.clone()),
                Operation::Write(text) => {
                    *record = Some(text.into_bytes());
                    Ok(None)
                }
                Operation::Delete => {
                    *record = None;
                    Ok(None)
                }
            },
            #[cfg(test)]
            Store::Unavailable => Err(()),
        }
        .and_then(|bytes| {
            bytes
                .map(|b| serde_json::from_slice(&b).map_err(|_| ()))
                .transpose()
        });
        // If a rotated token no longer fits, remove the consumed entry rather
        // than letting the next launch try to reuse it. Keep the save warning.
        if result.is_err() && failure == Warning::Save {
            match &state.0 {
                Store::System(id) => {
                    let _ = tokio::time::timeout(
                        Duration::from_secs(5),
                        perform(id, Operation::Delete),
                    )
                    .await;
                }
                #[cfg(test)]
                _ => {}
            }
        }
        let warning = result.is_err().then_some(failure);
        if state.1 != warning {
            state.1 = warning;
            (self.notify)(warning);
        }
        result.ok().flatten()
    }

    pub async fn load(&self) -> Option<Remembered> {
        self.run(Operation::Read).await
    }

    pub async fn save(&self, account: &Remembered) {
        let text = serde_json::to_string(account).expect("account contains only strings");
        self.run(Operation::Write(text)).await;
    }

    pub async fn forget(&self) {
        self.run(Operation::Delete).await;
    }

    pub async fn warning(&self) -> Option<Warning> {
        self.state.lock().await.1
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn failed_mutations_block_stale_reads_until_repaired() {
        let vault = Vault::memory();
        assert_eq!(vault.load().await, None);
        assert!(vault.warning().await.is_none());
        vault.state.lock().await.0 = Store::Unavailable;
        assert_eq!(vault.load().await, None);
        assert!(matches!(vault.warning().await, Some(Warning::Read)));
        let account = Remembered {
            refresh_token: Some("rotated".into()),
            ..Default::default()
        };
        vault.save(&account).await;
        vault.state.lock().await.0 = Store::Memory(Some(
            br#"{"name":"old","email":null,"refresh_token":"consumed"}"#.to_vec(),
        ));
        assert_eq!(vault.load().await, None);
        assert!(matches!(vault.warning().await, Some(Warning::Save)));
        vault.save(&account).await;
        assert_eq!(vault.load().await, Some(account));
        vault.state.lock().await.0 = Store::Unavailable;
        vault.forget().await;
        assert!(matches!(vault.warning().await, Some(Warning::Cleanup)));
        vault.state.lock().await.0 = Store::Memory(None);
        vault.forget().await;
        assert!(vault.warning().await.is_none());
    }

    /// Uses the real login keyring, so it only runs when asked: `cargo test -- --ignored`.
    #[tokio::test]
    #[ignore]
    async fn keeps_replaces_and_forgets_in_the_system_keyring() {
        let id = format!(
            "test-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        );
        let vault = Vault::new(id.clone(), |_| {});
        let other = Vault::new(format!("{id}-other"), |_| {});
        assert_eq!(vault.load().await, None);
        let mut account = Remembered {
            name: "Test".into(),
            email: None,
            refresh_token: Some("first".into()),
        };
        vault.save(&account).await;
        assert_eq!(Vault::new(id, |_| {}).load().await, Some(account.clone()));
        assert_eq!(other.load().await, None);
        assert!(other.warning().await.is_none());
        account.name = "Kiệt".into();
        account.refresh_token = Some("second".into());
        vault.save(&account).await;
        assert_eq!(vault.load().await, Some(account));
        vault.forget().await;
        assert!(vault.warning().await.is_none());
        assert_eq!(vault.load().await, None);
    }
}
