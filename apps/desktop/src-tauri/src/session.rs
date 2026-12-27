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
struct GoogleTokens {
    id_token: String,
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
    discovery: Option<Discovery>,
    access: Access,
    refresh_token: Option<String>,
    refresh_at: Instant,
}

struct Authelia {
    issuer: Url,
    redirect: Url,
}

pub struct Auth {
    authelia: Option<Authelia>,
    google_secret: Option<String>,
    client: reqwest::Client,
    identity: Url,
    client_id: String,
    attempt: Mutex<()>,
    session: Mutex<Option<Session>>,
}

impl Auth {
    pub fn new() -> Result<Self, Box<dyn std::error::Error>> {
        let identity = configured_url("KAI_IDENTITY_URL", "http://127.0.0.1:8003")?;
        if !(identity.scheme() == "https"
            || identity.scheme() == "http" && identity.host_str() == Some("127.0.0.1"))
        {
            return Err("invalid Identity URL".into());
        }
        let mut client = reqwest::Client::builder()
            .timeout(Duration::from_secs(15))
            .redirect(reqwest::redirect::Policy::none());
        if let Some(path) = env::var_os("KAI_DESKTOP_CA_CERT_FILE") {
            client =
                client.add_root_certificate(reqwest::Certificate::from_pem(&std::fs::read(path)?)?);
        }
        let google_id = env::var("GOOGLE_CLIENT_ID").unwrap_or_default();
        let (client_id, authelia, google_secret) = if google_id.trim().is_empty() {
            let issuer = configured_url("OIDC_ISSUER", "https://auth.kai.test:9000")?;
            let redirect = configured_url("OIDC_REDIRECT_URI", "http://127.0.0.1:1420/callback")?;

            if issuer.scheme() != "https"
                || redirect.scheme() != "http"
                || redirect.host_str() != Some("127.0.0.1")
                || redirect.port().is_none()
            {
                return Err("invalid issuer or loopback callback URL".into());
            }
            (
                env::var("OIDC_CLIENT_ID").unwrap_or_else(|_| "kai-desktop".into()),
                Some(Authelia { issuer, redirect }),
                None,
            )
        } else {
            (
                google_id.trim().to_owned(),
                None,
                env::var("GOOGLE_CLIENT_SECRET")
                    .ok()
                    .filter(|v| !v.trim().is_empty()),
            )
        };
        Ok(Self {
            client: client.build()?,
            identity,
            client_id,
            authelia,
            google_secret,
            attempt: Mutex::new(()),
            session: Mutex::new(None),
        })
    }

    fn method(&self) -> &'static str {
        if self.authelia.is_some() {
            "authelia"
        } else {
            "google"
        }
    }

    async fn discover(&self, provider: &Authelia) -> Result<Discovery, AuthError> {
        let url = url_at(&provider.issuer, "/.well-known/openid-configuration");
        let discovery: Discovery = decode(self.client.get(url).send().await).await?;
        if discovery.issuer != provider.issuer
            || !same_origin(&provider.issuer, &discovery.authorization_endpoint)
            || !same_origin(&provider.issuer, &discovery.token_endpoint)
            || discovery
                .revocation_endpoint
                .as_ref()
                .is_some_and(|url| !same_origin(&provider.issuer, url))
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

    async fn start_session(&self, id_token: &str) -> Result<Access, AuthError> {
        if id_token.trim().is_empty() {
            return Err(AuthError::Unavailable);
        }
        let tokens = self
            .session_tokens("/auth/google", serde_json::json!({"id_token": id_token}))
            .await?;
        self.install(tokens, None).await
    }

    async fn install(
        &self,
        tokens: Tokens,
        discovery: Option<Discovery>,
    ) -> Result<Access, AuthError> {
        let refresh_at = refresh_at(tokens.expires_in);
        let access = self.access(tokens.access_token).await?;
        *self.session.lock().await = Some(Session {
            discovery,
            access: access.clone(),
            refresh_token: tokens.refresh_token,
            refresh_at,
        });
        Ok(access)
    }

    async fn session_tokens(
        &self,
        path: &str,
        body: serde_json::Value,
    ) -> Result<Tokens, AuthError> {
        let tokens: Tokens = decode(
            self.client
                .post(url_at(&self.identity, path))
                .json(&body)
                .send()
                .await,
        )
        .await?;
        if tokens.access_token.trim().is_empty()
            || tokens
                .refresh_token
                .as_deref()
                .is_none_or(|v| v.trim().is_empty())
            || tokens.expires_in == 0
        {
            return Err(AuthError::Unavailable);
        }
        Ok(tokens)
    }

    async fn access(&self, token: String) -> Result<Access, AuthError> {
        let request = |method, path| {
            self.client
                .request(method, url_at(&self.identity, path))
                .bearer_auth(&token)
        };
        if self.authelia.is_some() {
            let response = request(reqwest::Method::POST, "/me/sync")
                .send()
                .await
                .map_err(|_| AuthError::Unavailable)?;
            if !response.status().is_success() {
                return Err(identity_error(response).await);
            }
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
    Instant::now() + Duration::from_secs(expires_in.min(86_400) - 30.min(expires_in / 2))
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
    if fields.iter().any(|(key, _)| key == "error") {
        return Some(Err(AuthError::SignInCancelled));
    }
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

/// Lets the sign-in screen name the provider the browser will open.
#[tauri::command]
pub fn sign_in_method(auth: State<'_, Auth>) -> &'static str {
    auth.method()
}

#[tauri::command]
pub async fn sign_in(app: AppHandle, auth: State<'_, Auth>) -> Result<Access, AuthError> {
    let _attempt = auth
        .attempt
        .try_lock()
        .map_err(|_| AuthError::SignInInProgress)?;
    let state = random_value()?;
    let verifier = random_value()?;
    let (listener, redirect, discovery) = if let Some(provider) = &auth.authelia {
        let discovery = auth.discover(provider).await?;
        let listener = TcpListener::bind((
            "127.0.0.1",
            provider.redirect.port().expect("validated port"),
        ))
        .await
        .map_err(|_| AuthError::CallbackUnavailable)?;
        (listener, provider.redirect.clone(), Some(discovery))
    } else {
        let listener = TcpListener::bind(("127.0.0.1", 0))
            .await
            .map_err(|_| AuthError::CallbackUnavailable)?;
        let addr = listener
            .local_addr()
            .map_err(|_| AuthError::CallbackUnavailable)?;
        let redirect =
            Url::parse(&format!("http://{addr}/")).map_err(|_| AuthError::CallbackUnavailable)?;
        (listener, redirect, None)
    };
    let authorization = authorization_url(
        discovery.as_ref(),
        &auth.client_id,
        &redirect,
        &state,
        &verifier,
    );
    app.opener()
        .open_url(authorization.as_str(), None::<&str>)
        .map_err(|_| AuthError::Unavailable)?;
    let code = await_code(listener, &redirect, &state).await?;
    let mut form = code_form(&auth.client_id, &redirect, &code, &verifier).to_vec();
    if let Some(metadata) = discovery {
        let tokens = auth.tokens(&metadata.token_endpoint, &form).await?;
        return auth.install(tokens, Some(metadata)).await;
    }
    if let Some(secret) = auth.google_secret.as_deref() {
        form.push(("client_secret", secret));
    }
    let google: GoogleTokens = decode(
        auth.client
            .post("https://oauth2.googleapis.com/token")
            .form(&form)
            .send()
            .await,
    )
    .await?;
    auth.start_session(&google.id_token).await
}

fn authorization_url(
    discovery: Option<&Discovery>,
    client_id: &str,
    redirect: &Url,
    state: &str,
    verifier: &str,
) -> Url {
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    let (mut url, scope) = match discovery {
        Some(d) => (
            d.authorization_endpoint.clone(),
            "openid profile email groups offline_access",
        ),
        None => (
            Url::parse("https://accounts.google.com/o/oauth2/v2/auth").unwrap(),
            "openid email profile",
        ),
    };
    url.query_pairs_mut().extend_pairs([
        ("response_type", "code"),
        ("client_id", client_id),
        ("redirect_uri", redirect.as_str()),
        ("scope", scope),
        ("state", state),
        ("code_challenge", &challenge),
        ("code_challenge_method", "S256"),
    ]);
    url
}

fn code_form<'a>(
    client_id: &'a str,
    redirect: &'a Url,
    code: &'a str,
    verifier: &'a str,
) -> [(&'static str, &'a str); 5] {
    [
        ("grant_type", "authorization_code"),
        ("client_id", client_id),
        ("redirect_uri", redirect.as_str()),
        ("code", code),
        ("code_verifier", verifier),
    ]
}

#[tauri::command]
pub async fn session_access(
    auth: State<'_, Auth>,
    refresh: bool,
) -> Result<Option<Access>, AuthError> {
    auth.current_access(refresh).await
}

impl Auth {
    async fn current_access(&self, refresh: bool) -> Result<Option<Access>, AuthError> {
        let mut current = self.session.lock().await;
        let Some(session) = current.as_mut() else {
            return Ok(None);
        };
        if !refresh && Instant::now() < session.refresh_at {
            return Ok(Some(session.access.clone()));
        }
        let result = self.renew(session).await;
        if matches!(
            result,
            Err(AuthError::SessionExpired | AuthError::AccountRemoved | AuthError::NoAccess)
        ) {
            *current = None;
        }
        result.map(Some)
    }

    async fn renew(&self, session: &mut Session) -> Result<Access, AuthError> {
        let token = session
            .refresh_token
            .as_deref()
            .ok_or(AuthError::SessionExpired)?;
        let tokens = if let Some(d) = &session.discovery {
            self.tokens(
                &d.token_endpoint,
                &[
                    ("grant_type", "refresh_token"),
                    ("client_id", &self.client_id),
                    ("refresh_token", token),
                ],
            )
            .await?
        } else {
            self.session_tokens("/auth/refresh", serde_json::json!({"refresh_token":token}))
                .await?
        };
        // Rotation can invalidate the old token even if profile retrieval fails.
        if tokens.refresh_token.is_some() {
            session.refresh_token = tokens.refresh_token;
        }
        session.refresh_at = Instant::now();
        let deadline = refresh_at(tokens.expires_in);
        let access = self.access(tokens.access_token).await?;
        session.refresh_at = deadline;
        session.access = access.clone();
        Ok(access)
    }
}

#[tauri::command]
pub async fn sign_out(auth: State<'_, Auth>) -> Result<(), AuthError> {
    let session = auth.session.lock().await.take();
    if let Some(session) = &session
        && session.discovery.is_none()
        && let Some(token) = &session.refresh_token
    {
        let _ = auth
            .client
            .post(url_at(&auth.identity, "/auth/logout"))
            .timeout(Duration::from_secs(4))
            .json(&serde_json::json!({"refresh_token": token}))
            .send()
            .await;
    }
    if let Some(session) = session
        && let (Some(endpoint), Some(token)) = (
            session.discovery.and_then(|d| d.revocation_endpoint),
            session.refresh_token,
        )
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

    #[test]
    fn google_uses_the_same_loopback_redirect_and_pkce_verifier() {
        let redirect = Url::parse("http://127.0.0.1:54321/").unwrap();
        // RFC 7636 Appendix B
        let verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
        let url = authorization_url(None, "desktop", &redirect, "random-state", verifier);
        let fields: std::collections::HashMap<_, _> = url.query_pairs().collect();
        assert_eq!(
            url.origin().ascii_serialization(),
            "https://accounts.google.com"
        );
        assert_eq!(fields["scope"], "openid email profile");
        assert_eq!(fields["state"], "random-state");
        assert_eq!(fields["redirect_uri"], redirect.as_str());
        assert_eq!(fields["code_challenge_method"], "S256");
        assert_eq!(
            fields["code_challenge"],
            "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
        );
        assert!(!url.as_str().contains(verifier));
        let form = code_form("desktop", &redirect, "code", verifier);
        assert!(form.contains(&("code_verifier", verifier)));
        assert!(form.contains(&("redirect_uri", redirect.as_str())));
        for query in [
            "error=access_denied",
            "code=x&error=denied",
            "code=x&code=y",
        ] {
            let request = format!("GET /?state=s&{query} HTTP/1.1\r\n\r\n");
            assert!(matches!(
                callback_result(request.as_bytes(), &redirect, "s"),
                Some(Err(AuthError::SignInCancelled))
            ));
        }
    }

    async fn mock_identity() -> (Auth, TcpListener) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let auth = Auth {
            client: reqwest::Client::builder()
                .no_proxy()
                .timeout(Duration::from_secs(3))
                .build()
                .unwrap(),
            identity: Url::parse(&format!("http://{}", listener.local_addr().unwrap())).unwrap(),
            authelia: None,
            google_secret: None,
            client_id: "desktop".into(),
            attempt: Mutex::new(()),
            session: Mutex::new(None),
        };
        (auth, listener)
    }

    async fn reply(listener: &TcpListener, route: &str, expected: &str, status: u16, body: &str) {
        use tokio::io::{AsyncBufReadExt, BufReader};
        let (mut stream, _) = timeout(Duration::from_secs(4), listener.accept())
            .await
            .unwrap()
            .unwrap();
        let mut reader = BufReader::new(&mut stream);
        let mut headers = String::new();
        loop {
            assert!(reader.read_line(&mut headers).await.unwrap() > 0);
            if headers.ends_with("\r\n\r\n") {
                break;
            }
        }
        assert_eq!(headers.lines().next().unwrap(), format!("{route} HTTP/1.1"));
        let headers = headers.to_ascii_lowercase();
        if route.starts_with("POST") && route != "POST /me/sync" {
            let content_type = if route == "POST /token" {
                "application/x-www-form-urlencoded"
            } else {
                "application/json"
            };
            assert!(headers.contains(&format!("content-type: {content_type}")));
            assert!(!headers.contains("authorization:"));
            let len = headers
                .lines()
                .find_map(|line| line.strip_prefix("content-length: "))
                .unwrap();
            let mut bytes = vec![0; len.parse().unwrap()];
            reader.read_exact(&mut bytes).await.unwrap();
            assert_eq!(bytes, expected.as_bytes());
        } else {
            assert!(headers.contains(&format!("authorization: bearer {expected}\r\n")));
        }
        let response = format!(
            "HTTP/1.1 {status} Mock\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
        stream.write_all(response.as_bytes()).await.unwrap();
    }

    #[tokio::test]
    async fn exchanges_rotates_retries_and_clears_rejected_sessions() {
        let (auth, listener) = mock_identity().await;
        assert_eq!(auth.method(), "google");
        let server = async {
            reply(
                &listener,
                "POST /auth/google",
                r#"{"id_token":"google"}"#,
                200,
                r#"{"access_token":"a","refresh_token":"r1","expires_in":300}"#,
            )
            .await;
            reply(&listener, "GET /me", "a", 200, r#"{"id":"user"}"#).await;
            reply(&listener, "GET /me/scopes", "a", 200, "{}").await;
            reply(
                &listener,
                "POST /auth/refresh",
                r#"{"refresh_token":"r1"}"#,
                200,
                r#"{"access_token":"b","refresh_token":"r2","expires_in":300}"#,
            )
            .await;
            reply(&listener, "GET /me", "b", 503, "{}").await;
            reply(
                &listener,
                "POST /auth/refresh",
                r#"{"refresh_token":"r2"}"#,
                200,
                r#"{"access_token":"c","refresh_token":"r3","expires_in":300}"#,
            )
            .await;
            reply(&listener, "GET /me", "c", 200, r#"{"id":"user"}"#).await;
            reply(
                &listener,
                "GET /me/scopes",
                "c",
                200,
                r#"{"org_role":"member"}"#,
            )
            .await;
            reply(
                &listener,
                "POST /auth/refresh",
                r#"{"refresh_token":"r3"}"#,
                401,
                "{}",
            )
            .await;
        };
        let client = async {
            let access = auth.start_session("google").await.unwrap();
            assert_eq!(
                serde_json::to_value(&access).unwrap(),
                serde_json::json!({"access_token":"a","profile":{"id":"user"},"scopes":{}})
            );
            assert_eq!(
                auth.current_access(false)
                    .await
                    .unwrap()
                    .unwrap()
                    .access_token,
                "a"
            );
            assert!(matches!(
                auth.current_access(true).await,
                Err(AuthError::Unavailable)
            ));
            let renewed = auth.current_access(false).await.unwrap().unwrap();
            assert_eq!(renewed.access_token, "c");
            assert_eq!(renewed.scopes["org_role"], "member");
            assert!(matches!(
                auth.current_access(true).await,
                Err(AuthError::SessionExpired)
            ));
            assert!(auth.current_access(false).await.unwrap().is_none());
        };
        tokio::join!(server, client);
    }

    #[tokio::test]
    async fn standalone_syncs_and_reuses_unrotated_refresh_token() {
        let (mut auth, listener) = mock_identity().await;
        let redirect = Url::parse("http://127.0.0.1:1420/callback").unwrap();
        auth.authelia = Some(Authelia {
            issuer: auth.identity.clone(),
            redirect: redirect.clone(),
        });
        assert_eq!(auth.method(), "authelia");
        let discovery = Discovery {
            issuer: auth.identity.clone(),
            authorization_endpoint: auth.identity.join("authorize").unwrap(),
            token_endpoint: auth.identity.join("token").unwrap(),
            revocation_endpoint: None,
        };
        let url = authorization_url(Some(&discovery), "desktop", &redirect, "state", "verifier");
        assert!(
            url.query_pairs()
                .any(|(k, v)| k == "scope" && v == "openid profile email groups offline_access")
        );
        let server = async {
            for bearer in ["a", "b"] {
                reply(&listener, "POST /me/sync", bearer, 200, "{}").await;
                reply(&listener, "GET /me", bearer, 200, "{}").await;
                reply(&listener, "GET /me/scopes", bearer, 200, "{}").await;
                let (status, body) = if bearer == "a" {
                    (200, r#"{"access_token":"b","expires_in":300}"#)
                } else {
                    (400, r#"{"error":"invalid_grant"}"#)
                };
                reply(
                    &listener,
                    "POST /token",
                    "grant_type=refresh_token&client_id=desktop&refresh_token=r",
                    status,
                    body,
                )
                .await;
            }
        };
        let client = async {
            auth.install(
                Tokens {
                    access_token: "a".into(),
                    refresh_token: Some("r".into()),
                    expires_in: 300,
                },
                Some(discovery),
            )
            .await
            .unwrap();
            assert_eq!(
                auth.current_access(true)
                    .await
                    .unwrap()
                    .unwrap()
                    .access_token,
                "b"
            );
            assert!(matches!(
                auth.current_access(true).await,
                Err(AuthError::SessionExpired)
            ));
            assert!(auth.current_access(false).await.unwrap().is_none());
        };
        tokio::join!(server, client);
    }
}
