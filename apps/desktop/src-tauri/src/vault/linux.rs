use secret_service::{EncryptionType, Error, SecretService};
use std::collections::HashMap;
fn attributes(deployment: &str) -> HashMap<&str, &str> {
    HashMap::from([("application", "kai-desktop"), ("deployment", deployment)])
}

pub(super) async fn read(deployment: &str) -> Result<Option<Vec<u8>>, Error> {
    let service = SecretService::connect(EncryptionType::Dh).await?;
    let found = service.search_items(attributes(deployment)).await?;
    let Some(item) = found.unlocked.first().or(found.locked.first()) else {
        return Ok(None);
    };
    if item.is_locked().await? {
        item.unlock().await?;
    }
    Ok(Some(item.get_secret().await?))
}

pub(super) async fn write(deployment: &str, text: &str) -> Result<(), Error> {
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

pub(super) async fn delete(deployment: &str) -> Result<(), Error> {
    let service = SecretService::connect(EncryptionType::Dh).await?;
    let found = service.search_items(attributes(deployment)).await?;
    for item in found.unlocked.iter().chain(&found.locked) {
        item.delete().await?;
    }
    Ok(())
}
