//! Sign in with ChatGPT: an ask is paid by the person's own ChatGPT plan, by
//! the way OpenAI has for open programs that run on the person's computer
//! (<https://developers.openai.com/siwc/token-sharing-open-source>).
//!
//! The person says yes in their own browser, which comes back to an address
//! only this computer has. What lies where:
//! - the hour-long token an ask is sent with: in memory, here and in the page;
//! - what renews it: in the system's keychain, or in memory where there is none;
//! - which computer this is and who signed in, no secret: `chatgpt.json`
//!   in the app's config folder, so the next sign-in is one click.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use base64::prelude::{Engine, BASE64_URL_SAFE_NO_PAD};
use jsonwebtoken::jwk::JwkSet;
use jsonwebtoken::{Algorithm, DecodingKey, Validation};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager, Runtime, State};
use tauri_plugin_opener::OpenerExt;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{mpsc, oneshot};

const ISSUER: &str = "https://auth.openai.com";
/// Who asks the first time; the answer names the client this computer is from then on.
const NEW_CLIENT: &str = "dynamic_agent_client";
const APP_NAME: &str = "Openjammer";
const SCOPES: &str =
    "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct";
/// The one of [`SCOPES`] that lets an ask use the plan; the person may leave it out.
const PLAN_SCOPE: &str = "chatgpt.tokens.use.direct";
const RESOURCE: &str = "https://api.openai.com/v1";
const CALLBACK: &str = "/auth/callback";
/// The port the browser comes back to when it is free; any other does too.
const PORT: u16 = 1455;
/// How long the browser may take.
const SIGN_IN_WAIT: Duration = Duration::from_secs(10 * 60);
/// A token this close to its end is renewed before it is handed out.
const NEARLY_OVER: Duration = Duration::from_secs(5 * 60);
/// The file that says who this is, and the lock every copy of the app takes to renew.
const FILE: &str = "chatgpt.json";
const LOCK: &str = "chatgpt.lock";

const STOPPED: &str = "Stopped.";
const NOT_REACHED: &str = "No connection to ChatGPT.";

/// OpenAI's addresses; a test has its own.
#[derive(Clone)]
struct Places {
    authorize: String,
    token: String,
    revoke: String,
    keys: String,
}

impl Default for Places {
    fn default() -> Self {
        Self {
            authorize: format!("{ISSUER}/api/accounts/authorize"),
            token: format!("{ISSUER}/api/accounts/oauth/token"),
            revoke: format!("{ISSUER}/api/accounts/oauth/revoke"),
            keys: format!("{ISSUER}/.well-known/jwks.json"),
        }
    }
}

/// The app's one ChatGPT account.
#[derive(Default)]
pub struct ChatGpt {
    /// Held over a renewal: what renews a token works once.
    session: tokio::sync::Mutex<Option<Session>>,
    /// The sign-in that waits for the browser. Dropping it stops the wait.
    waiting: Mutex<Option<oneshot::Sender<()>>>,
}

struct Session {
    access: String,
    until: Instant,
    /// Here only where the system has no keychain.
    refresh: Option<String>,
}

/// [`FILE`].
#[derive(Default, Clone, Serialize, Deserialize, Debug, PartialEq)]
struct Who {
    /// This computer, by a number of its own.
    host: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    registered: Option<Registered>,
}

/// The client OpenAI made for one account on this computer.
#[derive(Clone, Serialize, Deserialize, Debug, PartialEq)]
struct Registered {
    client: String,
    person: String,
}

/// Sign in in the person's browser. Answers once an ask can be sent, with
/// whether it was this account's first time here.
#[tauri::command]
pub async fn chatgpt_sign_in<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, ChatGpt>,
) -> Result<bool, String> {
    let (stop, stopped) = oneshot::channel();
    if let Ok(mut waiting) = state.waiting.lock() {
        *waiting = Some(stop);
    }
    let folder = folder(&app)?;
    let opener = app.clone();
    let open = move |address: &str| {
        opener
            .opener()
            .open_url(address, None::<&str>)
            .map_err(|_| "Your browser did not open.".to_string())
    };
    let first = read_who(&folder).registered.is_none();
    let granted = sign_in(&Places::default(), &folder, open, stopped).await?;
    *state.session.lock().await = Some(keep(granted).await);
    // Back from the browser, to where the ask waits.
    if let Some(window) = app.webview_windows().values().next() {
        let _ = window.set_focus();
    }
    Ok(first)
}

/// The person walked away from the sign-in.
#[tauri::command]
pub fn chatgpt_stop(state: State<'_, ChatGpt>) {
    if let Ok(mut waiting) = state.waiting.lock() {
        waiting.take();
    }
}

/// A token that is good for the next ask, or none when nobody is signed in.
#[tauri::command]
pub async fn chatgpt_token<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, ChatGpt>,
) -> Result<Option<String>, String> {
    let mut session = state.session.lock().await;
    if let Some(session) = session.as_ref() {
        if session.until.saturating_duration_since(Instant::now()) > NEARLY_OVER {
            return Ok(Some(session.access.clone()));
        }
    }
    let folder = folder(&app)?;
    let Some(client) = read_who(&folder).registered.map(|known| known.client) else {
        return Ok(None);
    };
    // Another copy of the app may be renewing with the same one.
    let _held = lock(&folder).await?;
    let kept = match session.as_ref().and_then(|session| session.refresh.clone()) {
        Some(kept) => Some(kept),
        None => keychain(Kept::Read).await,
    };
    let Some(refresh) = kept else {
        *session = None;
        return Ok(None);
    };
    match renew(&Places::default(), &client, &refresh).await {
        Ok(granted) => {
            let renewed = keep(granted).await;
            let access = renewed.access.clone();
            *session = Some(renewed);
            Ok(Some(access))
        }
        Err(Refused::Over) => {
            *session = None;
            keychain(Kept::Forget).await;
            Ok(None)
        }
        Err(Refused::NotNow(why)) => Err(why),
    }
}

/// Forget the account here first, then end it at OpenAI too.
#[tauri::command]
pub async fn chatgpt_sign_out<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, ChatGpt>,
) -> Result<(), String> {
    let mut session = state.session.lock().await;
    let refresh = match session.take().and_then(|session| session.refresh) {
        Some(kept) => Some(kept),
        None => keychain(Kept::Read).await,
    };
    keychain(Kept::Forget).await;
    let client = read_who(&folder(&app)?)
        .registered
        .map(|known| known.client);
    match (refresh, client) {
        (Some(refresh), Some(client)) => revoke(&Places::default(), &client, &refresh).await,
        _ => Ok(()),
    }
}

// ---- the sign-in --------------------------------------------------------------------

/// What the token address answers.
#[derive(Deserialize)]
struct Granted {
    access_token: String,
    refresh_token: Option<String>,
    id_token: Option<String>,
    #[serde(default = "an_hour")]
    expires_in: u64,
    #[serde(default)]
    scope: String,
}

fn an_hour() -> u64 {
    3600
}

async fn sign_in(
    places: &Places,
    folder: &Path,
    open: impl Fn(&str) -> Result<(), String>,
    stopped: oneshot::Receiver<()>,
) -> Result<Granted, String> {
    let mut who = read_who(folder);
    if who.host.is_empty() {
        who.host = uuid::Uuid::new_v4().urn().to_string();
        write_who(folder, &who)?;
    }
    let listener = match TcpListener::bind(("127.0.0.1", PORT)).await {
        Ok(listener) => listener,
        Err(_) => TcpListener::bind(("127.0.0.1", 0))
            .await
            .map_err(|error| error.to_string())?,
    };
    let port = listener
        .local_addr()
        .map_err(|error| error.to_string())?
        .port();
    let back = format!("http://127.0.0.1:{port}{CALLBACK}");
    let (state, nonce, verifier) = (secret()?, secret()?, secret()?);
    let challenge = BASE64_URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));

    let asking = who
        .registered
        .as_ref()
        .map_or(NEW_CLIENT, |known| &known.client);
    let mut query = vec![
        ("client_id", asking),
        ("ext_agent_host_id", &who.host),
        ("response_type", "code"),
        ("redirect_uri", &back),
        ("scope", SCOPES),
        ("resource", RESOURCE),
        ("state", &state),
        ("nonce", &nonce),
        ("code_challenge_method", "S256"),
        ("code_challenge", &challenge),
    ];
    if who.registered.is_none() {
        query.push(("agent_name_hint", APP_NAME));
    }
    let address =
        url::Url::parse_with_params(&places.authorize, query).map_err(|error| error.to_string())?;
    open(address.as_str())?;

    let came = tokio::select! {
        came = came_back(listener, &state) => came?,
        _ = stopped => return Err(STOPPED.into()),
        () = tokio::time::sleep(SIGN_IN_WAIT) => return Err("The sign-in was not finished.".into()),
    };
    let client = match (&who.registered, came.client) {
        (Some(known), Some(other)) if known.client != other => {
            return Err("ChatGPT answered for another app.".into());
        }
        (Some(known), _) => known.client.clone(),
        (None, Some(new)) => new,
        (None, None) => return Err("ChatGPT did not finish the sign-in.".into()),
    };
    let granted = match ask_token(
        places,
        &[
            ("grant_type", "authorization_code"),
            ("client_id", &client),
            ("code", &came.code),
            ("code_verifier", &verifier),
            ("redirect_uri", &back),
            ("resource", RESOURCE),
        ],
    )
    .await
    {
        Ok(granted) => granted,
        Err(Refused::Over) => return Err("ChatGPT did not finish the sign-in.".into()),
        Err(Refused::NotNow(why)) => return Err(why),
    };
    let id_token = granted.id_token.as_deref().unwrap_or_default();
    let person = person_of(places, id_token, &client, &nonce).await?;
    if who
        .registered
        .as_ref()
        .is_some_and(|known| known.person != person)
    {
        // A client belongs to one account. The next sign-in makes one for the other.
        who.registered = None;
        write_who(folder, &who)?;
        return Err("That is another ChatGPT account. Sign in once more to use it.".into());
    }
    who.registered = Some(Registered { client, person });
    write_who(folder, &who)?;
    if !granted
        .scope
        .split_whitespace()
        .any(|scope| scope == PLAN_SCOPE)
    {
        return Err("Openjammer may not use your ChatGPT plan.".into());
    }
    Ok(granted)
}

fn secret() -> Result<String, String> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).map_err(|error| error.to_string())?;
    Ok(BASE64_URL_SAFE_NO_PAD.encode(bytes))
}

/// What the browser brought.
struct Came {
    code: String,
    client: Option<String>,
}

/// Wait for the browser. It opens connections it never uses, and other
/// programs may knock too: each is heard on its own, and only the answer to
/// this very sign-in counts.
async fn came_back(listener: TcpListener, state: &str) -> Result<Came, String> {
    let (tell, mut told) = mpsc::channel(1);
    loop {
        tokio::select! {
            stream = listener.accept() => {
                let Ok((stream, _)) = stream else { continue };
                let (tell, state) = (tell.clone(), state.to_string());
                tokio::spawn(async move {
                    if let Ok(Some(came)) = tokio::time::timeout(Duration::from_secs(10), hear(stream, &state)).await {
                        let _ = tell.send(came).await;
                    }
                });
            }
            Some(came) = told.recv() => return came,
        }
    }
}

/// One request. `None` when it is not the answer that is waited for.
async fn hear(mut stream: TcpStream, state: &str) -> Option<Result<Came, String>> {
    let mut line = String::new();
    let (read, mut write) = stream.split();
    BufReader::new(read.take(16 * 1024))
        .read_line(&mut line)
        .await
        .ok()?;
    let came = line
        .strip_prefix("GET ")
        .and_then(|rest| rest.split(' ').next())
        .and_then(|path| answer_in(path, state));
    let (status, words) = match &came {
        Some(Ok(_)) => ("200 OK", "You are signed in. Go back to Openjammer."),
        Some(Err(why)) => ("200 OK", why.as_str()),
        None => ("404 Not Found", "Nothing here."),
    };
    let page = format!("<!doctype html><meta charset=utf-8><meta name=viewport content='width=device-width'><title>Openjammer</title><style>body{{margin:0;height:100vh;display:grid;place-items:center;background:#0e0e10;color:#eee;font:18px system-ui}}</style><p>{words}");
    let answer = format!("HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nConnection: close\r\n\r\n{page}", page.len());
    let _ = write.write_all(answer.as_bytes()).await;
    let _ = write.shutdown().await;
    came
}

fn answer_in(path: &str, state: &str) -> Option<Result<Came, String>> {
    let address = url::Url::parse("http://127.0.0.1").ok()?.join(path).ok()?;
    let mut said: HashMap<String, String> = address.query_pairs().into_owned().collect();
    let ours = address.path() == CALLBACK
        && said.get("state").is_some_and(|said| said == state)
        && said.get("iss").is_none_or(|said| said == ISSUER);
    if !ours {
        return None;
    }
    Some(match said.remove("code") {
        Some(code) if !said.contains_key("error") => Ok(Came {
            code,
            client: said.remove("client_id"),
        }),
        _ => Err("ChatGPT did not let Openjammer in.".into()),
    })
}

/// Whose ID token it is, once OpenAI's signature, the client, the time and
/// this sign-in's nonce are all right.
async fn person_of(
    places: &Places,
    token: &str,
    client: &str,
    nonce: &str,
) -> Result<String, String> {
    #[derive(Deserialize)]
    struct Claims {
        sub: String,
        nonce: Option<String>,
    }
    let keys: JwkSet = http()?
        .get(&places.keys)
        .send()
        .await
        .map_err(|_| NOT_REACHED)?
        .json()
        .await
        .map_err(|_| NOT_REACHED)?;
    let wrong = |_| "ChatGPT's answer could not be checked.".to_string();
    let header = jsonwebtoken::decode_header(token).map_err(wrong)?;
    let key = header
        .kid
        .and_then(|kid| keys.find(&kid).cloned())
        .ok_or("ChatGPT's answer could not be checked.")?;
    let mut rules = Validation::new(Algorithm::RS256);
    rules.set_audience(&[client]);
    rules.set_issuer(&[ISSUER]);
    rules.set_required_spec_claims(&["exp", "iss", "aud", "sub"]);
    let key = DecodingKey::from_jwk(&key).map_err(wrong)?;
    let claims = jsonwebtoken::decode::<Claims>(token, &key, &rules)
        .map_err(wrong)?
        .claims;
    if claims.nonce.as_deref() != Some(nonce) {
        return Err("ChatGPT answered another sign-in.".into());
    }
    Ok(claims.sub)
}

// ---- the token address --------------------------------------------------------------

#[derive(Debug, PartialEq)]
enum Refused {
    /// What was sent is worth nothing any more: the person signs in again.
    Over,
    /// Something else, which may pass.
    NotNow(String),
}

fn http() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(30))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|error| error.to_string())
}

async fn ask_token(places: &Places, form: &[(&str, &str)]) -> Result<Granted, Refused> {
    let not_now = |_| Refused::NotNow(NOT_REACHED.into());
    let answer = http()
        .map_err(Refused::NotNow)?
        .post(&places.token)
        .form(form)
        .send()
        .await
        .map_err(not_now)?;
    if answer.status().is_success() {
        return answer.json().await.map_err(not_now);
    }
    let said: serde_json::Value = answer.json().await.unwrap_or_default();
    // `{"error": "invalid_grant"}`, or the same as an object with a code.
    let code = said["error"]
        .as_str()
        .or_else(|| said["error"]["code"].as_str());
    Err(match code {
        Some(
            "invalid_grant"
            | "invalid_refresh_token"
            | "token_expired"
            | "refresh_token_expired"
            | "refresh_token_invalidated"
            | "refresh_token_reused",
        ) => Refused::Over,
        _ => Refused::NotNow("ChatGPT has trouble right now. Try again in a moment.".into()),
    })
}

async fn renew(places: &Places, client: &str, refresh: &str) -> Result<Granted, Refused> {
    ask_token(
        places,
        &[
            ("grant_type", "refresh_token"),
            ("client_id", client),
            ("refresh_token", refresh),
            ("resource", RESOURCE),
        ],
    )
    .await
}

async fn revoke(places: &Places, client: &str, refresh: &str) -> Result<(), String> {
    let http = http()?;
    let form = [
        ("token", refresh),
        ("token_type_hint", "refresh_token"),
        ("client_id", client),
    ];
    for wait in [0, 1, 3] {
        tokio::time::sleep(Duration::from_secs(wait)).await;
        let answer = http.post(&places.revoke).form(&form).send().await;
        if answer.is_ok_and(|answer| answer.status().is_success()) {
            return Ok(());
        }
    }
    Err("Signed out here. ChatGPT could not be told: disconnect Openjammer in its settings.".into())
}

// ---- what is kept -------------------------------------------------------------------

/// Put what renews the token in the keychain, and the rest in memory.
async fn keep(granted: Granted) -> Session {
    let refresh = match granted.refresh_token {
        Some(refresh) => keychain(Kept::Write(refresh)).await,
        None => None,
    };
    Session {
        access: granted.access_token,
        until: Instant::now() + Duration::from_secs(granted.expires_in),
        refresh,
    }
}

enum Kept {
    Read,
    /// Answers with what the keychain did not take.
    Write(String),
    Forget,
}

/// The system's keychain, which may ask the person and take its time.
async fn keychain(what: Kept) -> Option<String> {
    let work = move || {
        let entry = keyring::v1::Entry::new(APP_NAME, "ChatGPT");
        match what {
            Kept::Read => String::from_utf8(entry.ok()?.get_secret().ok()?).ok(),
            Kept::Write(secret) => {
                match entry.and_then(|entry| entry.set_secret(secret.as_bytes())) {
                    Ok(()) => None,
                    Err(_) => Some(secret),
                }
            }
            Kept::Forget => {
                let _ = entry.and_then(|entry| entry.delete_credential());
                None
            }
        }
    };
    tokio::task::spawn_blocking(work).await.ok().flatten()
}

fn folder<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    app.path()
        .app_config_dir()
        .map_err(|error| error.to_string())
}

fn read_who(folder: &Path) -> Who {
    std::fs::read(folder.join(FILE))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

fn write_who(folder: &Path, who: &Who) -> Result<(), String> {
    let write = || -> std::io::Result<()> {
        std::fs::create_dir_all(folder)?;
        let part = folder.join(format!("{FILE}.{}.part", std::process::id()));
        std::fs::write(&part, serde_json::to_vec_pretty(who)?)?;
        std::fs::rename(&part, folder.join(FILE))
    };
    write().map_err(|error| error.to_string())
}

/// [`LOCK`], held until it is dropped.
async fn lock(folder: &Path) -> Result<std::fs::File, String> {
    let folder = folder.to_path_buf();
    let work = move || -> std::io::Result<std::fs::File> {
        std::fs::create_dir_all(&folder)?;
        let file = std::fs::File::create(folder.join(LOCK))?;
        file.lock()?;
        Ok(file)
    };
    tokio::task::spawn_blocking(work)
        .await
        .map_err(|error| error.to_string())?
        .map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use aws_lc_rs::rand::SystemRandom;
    use aws_lc_rs::rsa::{KeyPair, KeySize};
    use aws_lc_rs::signature::{KeyPair as _, RSA_PKCS1_SHA256};
    use std::sync::Arc;

    /// A stand-in for OpenAI's sign-in: it lets everybody in as `person`.
    struct OpenAi {
        places: Places,
        asked: Arc<Mutex<Vec<HashMap<String, String>>>>,
        says: Arc<Mutex<Says>>,
    }

    #[derive(Clone)]
    struct Says {
        person: &'static str,
        scope: &'static str,
        nonce: Option<&'static str>,
        /// The key it signs with is not the one it shows.
        forged: bool,
        refresh: (&'static str, &'static str),
    }

    const YES: Says = Says {
        person: "ada",
        scope: SCOPES,
        nonce: None,
        forged: false,
        refresh: (
            "200 OK",
            r#"{"access_token":"a2","refresh_token":"r2","expires_in":3600}"#,
        ),
    };

    impl OpenAi {
        async fn start() -> Self {
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let home = format!("http://{}", listener.local_addr().unwrap());
            let asked = Arc::new(Mutex::new(Vec::new()));
            let says = Arc::new(Mutex::new(YES));
            let (shown, other) = (
                Arc::new(KeyPair::generate(KeySize::Rsa2048).unwrap()),
                Arc::new(KeyPair::generate(KeySize::Rsa2048).unwrap()),
            );
            let (heard, saying) = (asked.clone(), says.clone());
            tokio::spawn(async move {
                loop {
                    let (mut stream, _) = listener.accept().await.unwrap();
                    let (path, form) = request(&mut stream).await;
                    let says = saying.lock().unwrap().clone();
                    let (status, body) = match path.as_str() {
                        "/keys" => {
                            let public = shown.public_key();
                            let n = BASE64_URL_SAFE_NO_PAD
                                .encode(public.modulus().big_endian_without_leading_zero());
                            let e = BASE64_URL_SAFE_NO_PAD
                                .encode(public.exponent().big_endian_without_leading_zero());
                            (
                                "200 OK",
                                format!(
                                    r#"{{"keys":[{{"kty":"RSA","alg":"RS256","use":"sig","kid":"k","n":"{n}","e":"{e}"}}]}}"#
                                ),
                            )
                        }
                        "/token" if form["grant_type"] == "refresh_token" => {
                            (says.refresh.0, says.refresh.1.to_string())
                        }
                        "/token" => {
                            let nonce = says
                                .nonce
                                .map_or_else(|| form["code"].clone(), str::to_string);
                            let key = if says.forged { &other } else { &shown };
                            let id = signed(key, &form["client_id"], says.person, &nonce);
                            (
                                "200 OK",
                                format!(
                                    r#"{{"access_token":"access-1","refresh_token":"refresh-1","id_token":"{id}","expires_in":3600,"scope":"{}"}}"#,
                                    says.scope
                                ),
                            )
                        }
                        _ => ("200 OK", String::new()),
                    };
                    heard.lock().unwrap().push(form);
                    let answer = format!("HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
                    stream.write_all(answer.as_bytes()).await.unwrap();
                }
            });
            Self {
                places: Places {
                    authorize: format!("{home}/authorize"),
                    token: format!("{home}/token"),
                    revoke: format!("{home}/revoke"),
                    keys: format!("{home}/keys"),
                },
                asked,
                says,
            }
        }

        /// Sign in, with a browser that comes back with `extra`. The code it brings is the nonce.
        async fn sign_in(
            &self,
            folder: &Path,
            extra: &str,
        ) -> (Result<Granted, String>, HashMap<String, String>) {
            let opened = Arc::new(Mutex::new(HashMap::new()));
            let (seen, extra) = (opened.clone(), extra.to_string());
            let browser = move |address: &str| {
                let query: HashMap<String, String> = url::Url::parse(address)
                    .unwrap()
                    .query_pairs()
                    .into_owned()
                    .collect();
                *seen.lock().unwrap() = query.clone();
                let back = &query["redirect_uri"];
                let good = format!(
                    "{back}?code={}&state={}{extra}",
                    query["nonce"], query["state"]
                );
                let other = format!("{back}?code=theirs&state=other&client_id=theirs");
                let silent = url::Url::parse(back).unwrap().port().unwrap();
                tokio::spawn(async move {
                    // A connection nobody speaks on, and somebody else's answer.
                    let _open = TcpStream::connect(("127.0.0.1", silent)).await.unwrap();
                    assert_eq!(reqwest::get(other).await.unwrap().status(), 404);
                    let page = reqwest::get(good).await.unwrap().text().await.unwrap();
                    assert!(page.contains("Openjammer"));
                });
                Ok(())
            };
            let (_stop, stopped) = oneshot::channel();
            let came = sign_in(&self.places, folder, browser, stopped).await;
            let query = opened.lock().unwrap().clone();
            (came, query)
        }
    }

    async fn request(stream: &mut TcpStream) -> (String, HashMap<String, String>) {
        let mut reader = BufReader::new(stream);
        let (mut first, mut length) = (String::new(), 0);
        reader.read_line(&mut first).await.unwrap();
        loop {
            let mut line = String::new();
            reader.read_line(&mut line).await.unwrap();
            if let Some(size) = line.to_lowercase().strip_prefix("content-length:") {
                length = size.trim().parse().unwrap();
            }
            if line.trim().is_empty() {
                break;
            }
        }
        let mut body = vec![0; length];
        reader.read_exact(&mut body).await.unwrap();
        let form = url::form_urlencoded::parse(&body).into_owned().collect();
        (first.split(' ').nth(1).unwrap().to_string(), form)
    }

    fn signed(key: &KeyPair, client: &str, person: &str, nonce: &str) -> String {
        let now = jsonwebtoken::get_current_timestamp();
        let part = |value: serde_json::Value| BASE64_URL_SAFE_NO_PAD.encode(value.to_string());
        let message = format!(
            "{}.{}",
            part(serde_json::json!({"alg": "RS256", "typ": "JWT", "kid": "k"})),
            part(
                serde_json::json!({"iss": ISSUER, "aud": client, "sub": person, "nonce": nonce, "exp": now + 600})
            ),
        );
        let mut signature = vec![0; key.public_modulus_len()];
        key.sign(
            &RSA_PKCS1_SHA256,
            &SystemRandom::new(),
            message.as_bytes(),
            &mut signature,
        )
        .unwrap();
        format!("{message}.{}", BASE64_URL_SAFE_NO_PAD.encode(signature))
    }

    struct Folder(PathBuf);
    impl Folder {
        fn new() -> Self {
            Self(std::env::temp_dir().join(format!("oj-chatgpt-{}", uuid::Uuid::new_v4())))
        }
    }
    impl Drop for Folder {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[tokio::test]
    async fn signs_in_and_is_known_the_next_time() {
        let (openai, folder) = (OpenAi::start().await, Folder::new());
        let (came, asked) = openai.sign_in(&folder.0, "&client_id=oaiapp_1").await;
        assert_eq!(came.unwrap().access_token, "access-1");
        assert_eq!(asked["client_id"], NEW_CLIENT);
        assert_eq!(asked["agent_name_hint"], "Openjammer");
        assert!(asked["ext_agent_host_id"].starts_with("urn:uuid:"));
        let sent = openai.asked.lock().unwrap()[0].clone();
        assert_eq!(sent["client_id"], "oaiapp_1");
        assert_eq!(sent["redirect_uri"], asked["redirect_uri"]);
        let hash = BASE64_URL_SAFE_NO_PAD.encode(Sha256::digest(sent["code_verifier"].as_bytes()));
        assert_eq!(asked["code_challenge"], hash);

        let (came, again) = openai.sign_in(&folder.0, "").await;
        assert!(came.is_ok());
        assert_eq!(again["client_id"], "oaiapp_1");
        assert_eq!(again["ext_agent_host_id"], asked["ext_agent_host_id"]);
        assert!(!again.contains_key("agent_name_hint"));
        // No secret is in the file.
        let file = std::fs::read_to_string(folder.0.join(FILE)).unwrap();
        assert!(!file.contains("refresh-1") && !file.contains("access-1"));
    }

    #[tokio::test]
    async fn takes_no_answer_that_is_not_openais_to_this_sign_in() {
        let (openai, folder) = (OpenAi::start().await, Folder::new());
        for says in [
            Says {
                forged: true,
                ..YES
            },
            Says {
                nonce: Some("old"),
                ..YES
            },
        ] {
            *openai.says.lock().unwrap() = says;
            assert!(openai
                .sign_in(&folder.0, "&client_id=oaiapp_1")
                .await
                .0
                .is_err());
            assert_eq!(read_who(&folder.0).registered, None);
        }
        *openai.says.lock().unwrap() = YES;
        // A first sign-in that names no client is not finished.
        assert!(openai.sign_in(&folder.0, "").await.0.is_err());
        assert!(openai
            .sign_in(&folder.0, "&client_id=oaiapp_1")
            .await
            .0
            .is_ok());
        assert!(openai
            .sign_in(&folder.0, "&client_id=oaiapp_2")
            .await
            .0
            .is_err());
        assert!(openai
            .sign_in(&folder.0, "&error=access_denied")
            .await
            .0
            .is_err());
    }

    #[tokio::test]
    async fn another_account_gets_a_client_of_its_own() {
        let (openai, folder) = (OpenAi::start().await, Folder::new());
        assert!(openai
            .sign_in(&folder.0, "&client_id=oaiapp_1")
            .await
            .0
            .is_ok());
        openai.says.lock().unwrap().person = "bob";
        assert!(openai
            .sign_in(&folder.0, "")
            .await
            .0
            .is_err_and(|why| why.contains("another")));
        let (came, asked) = openai.sign_in(&folder.0, "&client_id=oaiapp_2").await;
        assert!(came.is_ok());
        assert_eq!(asked["client_id"], NEW_CLIENT);
        assert_eq!(read_who(&folder.0).registered.unwrap().person, "bob");
    }

    #[tokio::test]
    async fn says_so_when_the_plan_was_left_out() {
        let (openai, folder) = (OpenAi::start().await, Folder::new());
        openai.says.lock().unwrap().scope = "openid profile email";
        let (came, _) = openai.sign_in(&folder.0, "&client_id=oaiapp_1").await;
        assert!(came.is_err_and(|why| why.contains("plan")));
    }

    #[tokio::test]
    async fn ends_when_the_person_walks_away() {
        let (openai, folder) = (OpenAi::start().await, Folder::new());
        let (stop, stopped) = oneshot::channel();
        drop(stop);
        let came = sign_in(&openai.places, &folder.0, |_| Ok(()), stopped).await;
        assert_eq!(came.err().as_deref(), Some(STOPPED));
    }

    #[tokio::test]
    async fn renews_and_tells_a_dead_sign_in_from_trouble() {
        let openai = OpenAi::start().await;
        let granted = renew(&openai.places, "oaiapp_1", "refresh-1")
            .await
            .unwrap_or_else(|_| panic!("not renewed"));
        assert_eq!(
            (
                granted.access_token.as_str(),
                granted.refresh_token.as_deref()
            ),
            ("a2", Some("r2"))
        );
        for (answer, over) in [
            (("400 Bad Request", r#"{"error":"invalid_grant"}"#), true),
            (
                (
                    "401 Unauthorized",
                    r#"{"error":{"code":"refresh_token_reused"}}"#,
                ),
                true,
            ),
            (("503 Service Unavailable", "busy"), false),
            (("400 Bad Request", r#"{"error":"invalid_client"}"#), false),
        ] {
            openai.says.lock().unwrap().refresh = answer;
            let refused = renew(&openai.places, "oaiapp_1", "r2").await.err().unwrap();
            assert_eq!(refused == Refused::Over, over, "{answer:?}");
        }
        revoke(&openai.places, "oaiapp_1", "r2").await.unwrap();
        let last = openai.asked.lock().unwrap().last().cloned().unwrap();
        assert_eq!(
            (last["token"].as_str(), last["client_id"].as_str()),
            ("r2", "oaiapp_1")
        );
    }
}
