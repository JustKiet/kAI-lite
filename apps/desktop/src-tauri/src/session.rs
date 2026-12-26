use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use sha2::{Digest, Sha256};
use std::{
    env,
    time::{Duration, Instant},
};
use tauri::{AppHandle, State};
use tauri_plugin_opener::OpenerExt;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpListener,
    sync::Mutex,
    time::timeout,
};
use url::Url;

#[derive(Clone, Copy, Debug, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum AuthError {
    Unavailable,
    SignInInProgress,
    CallbackUnavailable,
    SignInCancelled,
    SignInTimedOut,
    SessionExpired,
    AccountRemoved,
    NoAccess,
}

#[derive(Deserialize)]
struct Discovery {
    issuer: Url,
    authorization_endpoint: Url,
    token_endpoint: Url,
    revocation_endpoint: Option<Url>,
}

#[derive(Deserialize)]
struct Tokens {
    access_token: String,
    refresh_token: Option<String>,
    expires_in: u64,
}

#[derive(Serialize, Clone)]
pub struct Access {
    access_token: String,
    profile: serde_json::Value,
    scopes: serde_json::Value,
}

struct Session {
    access: Access,
    refresh_token: Option<String>,
    token_endpoint: Url,
    revocation_endpoint: Option<Url>,
    refresh_at: Instant,
}

pub struct Auth {
    client: reqwest::Client,
    issuer: Url,
    redirect: Url,
    identity: Url,
    client_id: String,
    attempt: Mutex<()>,
    session: Mutex<Option<Session>>,
}

impl Auth {
    pub fn new() -> Result<Self, Box<dyn std::error::Error>> {
        let issuer = configured_url("OIDC_ISSUER", "https://auth.kai.test:9000")?;
        let redirect = configured_url("OIDC_REDIRECT_URI", "http://127.0.0.1:1420/callback")?;
        let identity = configured_url("KAI_IDENTITY_URL", "http://127.0.0.1:8003")?;
        if issuer.scheme() != "https"
            || redirect.scheme() != "http"
            || redirect.host_str() != Some("127.0.0.1")
            || redirect.port().is_none()
            || !(identity.scheme() == "https"
                || identity.scheme() == "http" && identity.host_str() == Some("127.0.0.1"))
        {
            return Err("invalid issuer, Identity, or loopback callback URL".into());
        }
        let mut client = reqwest::Client::builder()
            .timeout(Duration::from_secs(15))
            .redirect(reqwest::redirect::Policy::none());
        if let Some(path) = env::var_os("KAI_DESKTOP_CA_CERT_FILE") {
            client =
                client.add_root_certificate(reqwest::Certificate::from_pem(&std::fs::read(path)?)?);
        }
        Ok(Self {
            client: client.build()?,
            issuer,
            redirect,
            identity,
            client_id: env::var("OIDC_CLIENT_ID").unwrap_or_else(|_| "kai-desktop".into()),
            attempt: Mutex::new(()),
            session: Mutex::new(None),
        })
    }

    async fn discover(&self) -> Result<Discovery, AuthError> {
        let url = url_at(&self.issuer, "/.well-known/openid-configuration");
        let discovery: Discovery = decode(self.client.get(url).send().await).await?;
        if discovery.issuer != self.issuer
            || !same_origin(&self.issuer, &discovery.authorization_endpoint)
            || !same_origin(&self.issuer, &discovery.token_endpoint)
            || discovery
                .revocation_endpoint
                .as_ref()
                .is_some_and(|url| !same_origin(&self.issuer, url))
        {
            return Err(AuthError::Unavailable);
        }
        Ok(discovery)
    }

    async fn tokens(&self, endpoint: &Url, body: &[(&str, &str)]) -> Result<Tokens, AuthError> {
        let response = self
            .client
            .post(endpoint.clone())
            .form(body)
            .send()
            .await
            .map_err(|_| AuthError::Unavailable)?;
        if response.status().is_client_error() {
            let data = response.json::<serde_json::Value>().await.ok();
            if data.as_ref().and_then(|body| body["error"].as_str()) == Some("invalid_grant") {
                return Err(AuthError::SessionExpired);
            }
            return Err(AuthError::Unavailable);
        }
        decode(Ok(response)).await
    }

    async fn sync(&self, token: String) -> Result<Access, AuthError> {
        let request = |method, path| {
            self.client
                .request(method, url_at(&self.identity, path))
                .bearer_auth(&token)
        };
        let response = request(reqwest::Method::POST, "/me/sync")
            .send()
            .await
            .map_err(|_| AuthError::Unavailable)?;
        if !response.status().is_success() {
            return Err(identity_error(response).await);
        }
        let profile = decode(request(reqwest::Method::GET, "/me").send().await).await?;
        let scopes = decode(request(reqwest::Method::GET, "/me/scopes").send().await).await?;
        Ok(Access {
            access_token: token,
            profile,
            scopes,
        })
    }
}

fn configured_url(name: &str, default: &str) -> Result<Url, Box<dyn std::error::Error>> {
    let url = Url::parse(
        &env::var(name)
            .ok()
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| default.into()),
    )?;
    if url.host_str().is_none()
        || url.query().is_some()
        || url.fragment().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err(format!("invalid {name}").into());
    }
    Ok(url)
}

fn url_at(base: &Url, path: &str) -> String {
    format!("{}{path}", base.as_str().trim_end_matches('/'))
}

fn same_origin(issuer: &Url, endpoint: &Url) -> bool {
    issuer.origin() == endpoint.origin()
        && endpoint.username().is_empty()
        && endpoint.password().is_none()
}

async fn decode<T: DeserializeOwned>(
    response: Result<reqwest::Response, reqwest::Error>,
) -> Result<T, AuthError> {
    let response = response.map_err(|_| AuthError::Unavailable)?;
    if !response.status().is_success() {
        return Err(identity_error(response).await);
    }
    response.json().await.map_err(|_| AuthError::Unavailable)
}

async fn identity_error(response: reqwest::Response) -> AuthError {
    match response.status() {
        reqwest::StatusCode::FORBIDDEN => {
            let body = response.json::<serde_json::Value>().await.ok();
            if body
                .as_ref()
                .and_then(|body| body["detail"]["code"].as_str())
                == Some("ACCOUNT_DEACTIVATED")
            {
                AuthError::AccountRemoved
            } else {
                AuthError::NoAccess
            }
        }
        reqwest::StatusCode::UNAUTHORIZED => AuthError::SessionExpired,
        _ => AuthError::Unavailable,
    }
}

pub(crate) fn random_value() -> Result<String, AuthError> {
    let mut bytes = [0; 32];
    getrandom::fill(&mut bytes).map_err(|_| AuthError::Unavailable)?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

fn refresh_at(expires_in: u64) -> Instant {
    Instant::now() + Duration::from_secs(expires_in.min(86_400).saturating_sub(30))
}

pub(crate) fn callback_fields(
    bytes: &[u8],
    redirect: &Url,
    state: &str,
) -> Option<Vec<(String, String)>> {
    let line = std::str::from_utf8(bytes).ok()?.lines().next()?;
    let mut parts = line.split_ascii_whitespace();
    if parts.next()? != "GET" {
        return None;
    }
    let target = parts.next()?;
    let (path, query) = target.split_once('?')?;
    if path != redirect.path() {
        return None;
    }
    let fields: Vec<_> = url::form_urlencoded::parse(query.as_bytes())
        .into_owned()
        .collect();
    let mut received_states = fields.iter().filter(|(key, _)| key == "state");
    if received_states.next()?.1 != state || received_states.next().is_some() {
        return None;
    }
    Some(fields)
}

fn callback_result(bytes: &[u8], redirect: &Url, state: &str) -> Option<Result<String, AuthError>> {
    let fields = callback_fields(bytes, redirect, state)?;
    let mut codes = fields.iter().filter(|(key, _)| key == "code");
    if let Some((_, code)) = codes.next() {
        if !code.is_empty() && codes.next().is_none() {
            return Some(Ok(code.to_string()));
        }
    }
    Some(Err(AuthError::SignInCancelled))
}

async fn await_code(
    listener: TcpListener,
    redirect: &Url,
    state: &str,
) -> Result<String, AuthError> {
    receive_callback(listener, |bytes| {
        callback_result(bytes, redirect, state).map(|result| {
            let message = if result.is_ok() {
                "Sign-in received. Return to kAI Desktop."
            } else {
                "Sign-in ended. Return to kAI Desktop to try again."
            };
            (result, message)
        })
    })
    .await?
}

pub(crate) async fn receive_callback<T>(
    listener: TcpListener,
    parse: impl Fn(&[u8]) -> Option<(T, &'static str)>,
) -> Result<T, AuthError> {
    timeout(Duration::from_secs(180), async {
        loop {
            let (mut stream, _) = listener.accept().await.map_err(|_| AuthError::CallbackUnavailable)?;
            let request = timeout(Duration::from_secs(2), async {
                let mut buffer = Vec::new();
                let mut chunk = [0; 1024];
                while buffer.len() < 8_192 {
                    let length = stream.read(&mut chunk).await.ok()?;
                    if length == 0 {
                        return None;
                    }
                    buffer.extend_from_slice(&chunk[..length]);
                    if buffer.windows(4).any(|part| part == b"\r\n\r\n") {
                        return Some(buffer);
                    }
                }
                None
            }).await.ok().flatten();
            let result = request.as_deref().and_then(&parse);
            let (status, body) = match &result {
                Some((_, message)) => ("200 OK", *message),
                None => ("400 Bad Request", "Invalid callback."),
            };
            let response = format!("HTTP/1.1 {status}\r\nContent-Type: text/plain; charset=utf-8\r\nCache-Control: no-store\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
            let _ = timeout(Duration::from_secs(2), stream.write_all(response.as_bytes())).await;
            if let Some((result, _)) = result {
                return Ok(result);
            }
        }
    }).await.map_err(|_| AuthError::SignInTimedOut)?
}

#[tauri::command]
pub async fn sign_in(app: AppHandle, auth: State<'_, Auth>) -> Result<Access, AuthError> {
    let _attempt = auth
        .attempt
        .try_lock()
        .map_err(|_| AuthError::SignInInProgress)?;
    let discovery = auth.discover().await?;
    let state = random_value()?;
    let verifier = random_value()?;
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    let listener = TcpListener::bind(("127.0.0.1", auth.redirect.port().expect("validated port")))
        .await
        .map_err(|_| AuthError::CallbackUnavailable)?;
    let mut authorization = discovery.authorization_endpoint;
    authorization.query_pairs_mut().extend_pairs([
        ("response_type", "code"),
        ("client_id", &auth.client_id),
        ("redirect_uri", auth.redirect.as_str()),
        ("scope", "openid profile email groups offline_access"),
        ("state", &state),
        ("code_challenge", &challenge),
        ("code_challenge_method", "S256"),
    ]);
    app.opener()
        .open_url(authorization.as_str(), None::<&str>)
        .map_err(|_| AuthError::Unavailable)?;
    let code = await_code(listener, &auth.redirect, &state).await?;
    let tokens = auth
        .tokens(
            &discovery.token_endpoint,
            &[
                ("grant_type", "authorization_code"),
                ("client_id", &auth.client_id),
                ("redirect_uri", auth.redirect.as_str()),
                ("code", &code),
                ("code_verifier", &verifier),
            ],
        )
        .await?;
    let access = auth.sync(tokens.access_token).await?;
    *auth.session.lock().await = Some(Session {
        access: access.clone(),
        refresh_token: tokens.refresh_token,
        refresh_at: refresh_at(tokens.expires_in),
        token_endpoint: discovery.token_endpoint,
        revocation_endpoint: discovery.revocation_endpoint,
    });
    Ok(access)
}

#[tauri::command]
pub async fn session_access(
    auth: State<'_, Auth>,
    refresh: bool,
) -> Result<Option<Access>, AuthError> {
    let mut current = auth.session.lock().await;
    let Some(session) = current.as_mut() else {
        return Ok(None);
    };
    if !refresh && Instant::now() < session.refresh_at {
        return Ok(Some(session.access.clone()));
    }
    let Some(token) = session.refresh_token.as_deref() else {
        *current = None;
        return Err(AuthError::SessionExpired);
    };
    let tokens = match auth
        .tokens(
            &session.token_endpoint,
            &[
                ("grant_type", "refresh_token"),
                ("client_id", &auth.client_id),
                ("refresh_token", token),
            ],
        )
        .await
    {
        Ok(tokens) => tokens,
        Err(error @ AuthError::SessionExpired) => {
            *current = None;
            return Err(error);
        }
        Err(error) => return Err(error),
    };
    if let Some(token) = tokens.refresh_token {
        session.refresh_token = Some(token);
    }
    match auth.sync(tokens.access_token).await {
        Ok(access) => {
            session.refresh_at = refresh_at(tokens.expires_in);
            session.access = access.clone();
            Ok(Some(access))
        }
        Err(error) => {
            if matches!(
                error,
                AuthError::SessionExpired | AuthError::AccountRemoved | AuthError::NoAccess
            ) {
                *current = None;
            }
            Err(error)
        }
    }
}

#[tauri::command]
pub async fn sign_out(auth: State<'_, Auth>) -> Result<(), AuthError> {
    let session = auth.session.lock().await.take();
    if let Some(session) = session
        && let (Some(endpoint), Some(token)) = (session.revocation_endpoint, session.refresh_token)
    {
        let _ = auth
            .client
            .post(endpoint)
            .timeout(Duration::from_secs(4))
            .form(&[
                ("client_id", auth.client_id.as_str()),
                ("token", &token),
                ("token_type_hint", "refresh_token"),
            ])
            .send()
            .await;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_only_the_callback_and_state_for_this_sign_in() {
        let redirect = Url::parse("http://127.0.0.1:1420/callback").unwrap();
        for path in [
            "/wrong?state=expected&code=secret",
            "/callback?state=wrong&code=secret",
            "/callback?state=expected&state=expected&code=secret",
        ] {
            let request = format!("GET {path} HTTP/1.1\r\n\r\n");
            assert!(callback_result(request.as_bytes(), &redirect, "expected").is_none());
        }
        let request = b"GET /callback?code=some%2Bcode&state=expected HTTP/1.1\r\n\r\n";
        assert_eq!(
            callback_result(request, &redirect, "expected")
                .unwrap()
                .unwrap(),
            "some+code"
        );
    }
}
