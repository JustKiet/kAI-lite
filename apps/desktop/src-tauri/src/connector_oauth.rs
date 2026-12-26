use serde::Serialize;
use tauri::State;
use tokio::{
    net::TcpListener,
    sync::{Mutex, oneshot},
};
use url::Url;

use crate::session::{AuthError, callback_fields, random_value, receive_callback};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Outcome {
    Connected,
    Denied,
    Failed,
    Cancelled,
    TimedOut,
}

#[derive(Default)]
pub struct ConnectorReturn(Mutex<Option<Pending>>);

struct Pending {
    id: String,
    _cancel: oneshot::Sender<()>,
    outcome: Option<oneshot::Receiver<Outcome>>,
}

#[derive(Serialize)]
pub struct ReturnAddress {
    id: String,
    url: String,
}

fn result(bytes: &[u8], address: &Url, state: &str) -> Option<(Outcome, &'static str)> {
    let fields = callback_fields(bytes, address, state)?;
    let mut statuses = fields.iter().filter(|(key, _)| key == "mcp_auth");
    let outcome = match statuses.next()?.1.as_str() {
        "connected" => Outcome::Connected,
        "denied" => Outcome::Denied,
        "error" => Outcome::Failed,
        _ => return None,
    };
    if statuses.next().is_some() {
        return None;
    }
    Some((
        outcome,
        "Connector authorization received. Return to kAI Desktop.",
    ))
}

#[tauri::command]
pub async fn prepare_connector_return(
    active: State<'_, ConnectorReturn>,
) -> Result<ReturnAddress, AuthError> {
    let mut pending = active.0.lock().await;
    if pending
        .as_ref()
        .is_some_and(|item| item._cancel.is_closed())
    {
        *pending = None;
    }
    if pending.is_some() {
        return Err(AuthError::SignInInProgress);
    }
    let configured = std::env::var("KAI_CONNECTOR_RETURN_URI")
        .unwrap_or_else(|_| "http://localhost:1420/connector-oauth".into());
    let mut address = Url::parse(&configured).map_err(|_| AuthError::CallbackUnavailable)?;
    if address.scheme() != "http"
        || !matches!(address.host_str(), Some("localhost" | "127.0.0.1"))
        || !address.username().is_empty()
        || address.password().is_some()
        || address.query().is_some()
        || address.fragment().is_some()
    {
        return Err(AuthError::CallbackUnavailable);
    }
    let port = address.port().ok_or(AuthError::CallbackUnavailable)?;
    let listener = TcpListener::bind(("127.0.0.1", port))
        .await
        .map_err(|_| AuthError::CallbackUnavailable)?;
    let id = random_value()?;
    let state = random_value()?;
    address.query_pairs_mut().append_pair("state", &state);
    let url = address.to_string();
    let (cancel, cancelled) = oneshot::channel();
    let (complete, outcome) = oneshot::channel();
    tauri::async_runtime::spawn(async move {
        let outcome = tokio::select! {
            result = receive_callback(listener, |bytes| result(bytes, &address, &state)) =>
                result.unwrap_or_else(|error| if matches!(error, AuthError::SignInTimedOut) { Outcome::TimedOut } else { Outcome::Failed }),
            _ = cancelled => Outcome::Cancelled,
        };
        let _ = complete.send(outcome);
    });
    *pending = Some(Pending {
        id: id.clone(),
        _cancel: cancel,
        outcome: Some(outcome),
    });
    Ok(ReturnAddress { id, url })
}

#[tauri::command]
pub async fn wait_connector_return(
    active: State<'_, ConnectorReturn>,
    id: String,
) -> Result<Outcome, AuthError> {
    let receiver = active
        .0
        .lock()
        .await
        .as_mut()
        .filter(|item| item.id == id)
        .and_then(|item| item.outcome.take())
        .ok_or(AuthError::CallbackUnavailable)?;
    let result = receiver.await.unwrap_or(Outcome::Cancelled);
    cancel_connector_return(active, id).await?;
    Ok(result)
}

#[tauri::command]
pub async fn cancel_connector_return(
    active: State<'_, ConnectorReturn>,
    id: String,
) -> Result<(), AuthError> {
    let mut pending = active.0.lock().await;
    if pending.as_ref().is_some_and(|item| item.id == id) {
        *pending = None;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_a_single_backend_outcome_for_this_attempt() {
        let address = Url::parse("http://localhost:1420/connector-oauth").unwrap();
        for query in [
            "state=wrong&mcp_auth=connected",
            "state=expected&mcp_auth=connected&mcp_auth=denied",
            "state=expected&mcp_auth=unknown",
        ] {
            let request = format!("GET /connector-oauth?{query} HTTP/1.1\r\n\r\n");
            assert!(result(request.as_bytes(), &address, "expected").is_none());
        }
        let valid = b"GET /connector-oauth?state=expected&mcp_auth=denied HTTP/1.1\r\n\r\n";
        assert_eq!(
            result(valid, &address, "expected").unwrap().0,
            Outcome::Denied
        );
    }
}
