use secret_service::{EncryptionType, Error, SecretService};
use serde::{Deserialize, Serialize};
use std::{collections::HashMap, time::Duration};
use tokio::time::timeout;

/// The account that signed in last. After a sign-out or an expired session only the token goes, so the browser can
/// still be pointed at the same account.
#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
pub struct Remembered {
    pub name: String,
    pub email: Option<String>,
    pub refresh_token: Option<String>,
}

/// Keeps the remembered account in the system keyring. Without a usable keyring kAI still works, but asks the browser
/// again after a restart.
pub enum Vault {
    /// One entry per backend and client, so separate deployments don't overwrite each other.
    Keyring { deployment: String },
    #[cfg(test)]
    Memory(tokio::sync::Mutex<Option<String>>),
}

// Long enough to answer the keyring's unlock prompt.
const PATIENCE: Duration = Duration::from_secs(60);

impl Vault {
    pub async fn load(&self) -> Option<Remembered> {
        let text = match self {
            Self::Keyring { deployment } => settle("read", read(deployment)).await.flatten(),
            #[cfg(test)]
            Self::Memory(kept) => kept.lock().await.clone(),
        };
        serde_json::from_str(&text?).ok()
    }

    pub async fn save(&self, account: &Remembered) {
        let Ok(text) = serde_json::to_string(account) else {
            return;
        };
        match self {
            Self::Keyring { deployment } => {
                settle("save", write(deployment, &text)).await;
            }
            #[cfg(test)]
            Self::Memory(kept) => *kept.lock().await = Some(text),
        }
    }

    pub async fn forget(&self) {
        match self {
            Self::Keyring { deployment } => {
                settle("clear", delete(deployment)).await;
            }
            #[cfg(test)]
            Self::Memory(kept) => *kept.lock().await = None,
        }
    }
}

async fn settle<T>(action: &str, work: impl Future<Output = Result<T, Error>>) -> Option<T> {
    match timeout(PATIENCE, work).await {
        Ok(Ok(value)) => Some(value),
        Ok(Err(error)) => {
            eprintln!("Could not {action} the remembered account: {error}");
            None
        }
        Err(_) => {
            eprintln!("Could not {action} the remembered account: the keyring did not answer");
            None
        }
    }
}

fn attributes(deployment: &str) -> HashMap<&str, &str> {
    HashMap::from([("application", "kai-desktop"), ("deployment", deployment)])
}

async fn read(deployment: &str) -> Result<Option<String>, Error> {
    let service = SecretService::connect(EncryptionType::Dh).await?;
    let found = service.search_items(attributes(deployment)).await?;
    let Some(item) = found.unlocked.first().or(found.locked.first()) else {
        return Ok(None);
    };
    if item.is_locked().await? {
        item.unlock().await?;
    }
    Ok(String::from_utf8(item.get_secret().await?).ok())
}

async fn write(deployment: &str, text: &str) -> Result<(), Error> {
    let service = SecretService::connect(EncryptionType::Dh).await?;
    let collection = service.get_default_collection().await?;
    if collection.is_locked().await? {
        collection.unlock().await?;
    }
    collection
        .create_item(
            "kAI Desktop sign-in",
            attributes(deployment),
            text.as_bytes(),
            true,
            "application/json",
        )
        .await?;
    Ok(())
}

async fn delete(deployment: &str) -> Result<(), Error> {
    let service = SecretService::connect(EncryptionType::Dh).await?;
    let found = service.search_items(attributes(deployment)).await?;
    for item in found.unlocked.iter().chain(&found.locked) {
        item.delete().await?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Uses the real login keyring, so it only runs when asked: `cargo test -- --ignored`.
    #[tokio::test]
    #[ignore]
    async fn keeps_replaces_and_forgets_in_the_system_keyring() {
        let vault = Vault::Keyring {
            deployment: format!("test-{}", std::process::id()),
        };
        assert_eq!(vault.load().await, None);
        let mut account = Remembered {
            name: "Test".into(),
            email: None,
            refresh_token: Some("first".into()),
        };
        vault.save(&account).await;
        account.refresh_token = Some("second".into());
        vault.save(&account).await;
        assert_eq!(vault.load().await, Some(account));
        vault.forget().await;
        assert_eq!(vault.load().await, None);
    }
}
