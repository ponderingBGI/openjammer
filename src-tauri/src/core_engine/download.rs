//! What the app downloads by itself: only from the hosts it is for, no larger
//! than it should be, with its SHA-256 worked out on the way, and let go at
//! once when the person no longer wants it.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::task::{Poll, Waker};
use std::time::Duration;

use sha2::{Digest, Sha256};

/// What a cancelled install says.
pub(super) const CANCELLED: &str = "the install was cancelled";

/// The only hosts a download, or a redirect, may reach.
#[derive(Debug, Clone)]
pub(super) struct Hosts {
    names: Vec<String>,
    https: bool,
}

impl Hosts {
    pub(super) fn https(names: &[&str]) -> Self {
        Hosts {
            names: names.iter().map(ToString::to_string).collect(),
            https: true,
        }
    }

    /// A stand-in server on this computer, for tests.
    #[cfg(test)]
    pub(super) fn local() -> Self {
        Hosts {
            names: vec!["127.0.0.1".into()],
            https: false,
        }
    }

    /// Whether `url` is one that may be reached.
    pub(super) fn allows(&self, url: &reqwest::Url) -> bool {
        let scheme = match self.https {
            true => url.scheme() == "https",
            false => url.scheme() == "http",
        };
        scheme
            && url
                .host_str()
                .is_some_and(|host| self.names.iter().any(|name| name == host))
    }
}

/// The cancel of a download and what follows it: a flag, and the download it wakes.
#[derive(Default)]
pub(super) struct Stop {
    asked: AtomicBool,
    waker: Mutex<Option<Waker>>,
}

impl Stop {
    pub(super) fn stop(&self) {
        self.asked.store(true, Ordering::SeqCst);
        let waker = self.waker.lock().unwrap_or_else(|p| p.into_inner()).take();
        if let Some(waker) = waker {
            waker.wake();
        }
    }

    pub(super) fn asked(&self) -> bool {
        self.asked.load(Ordering::SeqCst)
    }

    /// `work`, unless the cancel comes first: a download that waits for the
    /// network is dropped at once.
    pub(super) async fn or_cancelled<T>(
        &self,
        work: impl std::future::Future<Output = T>,
    ) -> Result<T, String> {
        let mut work = std::pin::pin!(work);
        std::future::poll_fn(|cx| {
            if self.asked() {
                return Poll::Ready(Err(CANCELLED.to_string()));
            }
            *self.waker.lock().unwrap_or_else(|p| p.into_inner()) = Some(cx.waker().clone());
            // Asked between the look and the waker being kept: seen here.
            if self.asked() {
                return Poll::Ready(Err(CANCELLED.to_string()));
            }
            work.as_mut().poll(cx).map(Ok)
        })
        .await
    }
}

pub(super) fn stopped(cancel: &Stop) -> Result<(), String> {
    match cancel.asked() {
        true => Err(CANCELLED.into()),
        false => Ok(()),
    }
}

/// The client every download uses: the hosts' scheme only, a redirect
/// only to one of them, and time limits.
pub(super) fn client(hosts: &Hosts) -> Result<reqwest::Client, String> {
    let allowed = hosts.clone();
    reqwest::Client::builder()
        .https_only(hosts.https)
        .redirect(reqwest::redirect::Policy::custom(move |attempt| {
            if attempt.previous().len() < 5 && allowed.allows(attempt.url()) {
                attempt.follow()
            } else {
                attempt.stop()
            }
        }))
        .connect_timeout(Duration::from_secs(30))
        .read_timeout(Duration::from_secs(60))
        .user_agent("openjammer")
        .build()
        .map_err(|e| format!("cannot download: {e}"))
}

/// Download `url` into `to`, at most `most` bytes: the SHA-256 of what was
/// written. `progress` hears the share done when the size is known.
pub(super) async fn fetch(
    client: &reqwest::Client,
    hosts: &Hosts,
    url: &str,
    to: &mut dyn std::io::Write,
    most: u64,
    cancel: &Stop,
    progress: &dyn Fn(f64),
) -> Result<[u8; 32], String> {
    let said = |e: reqwest::Error| format!("cannot download {url}: {e}");
    let mut response = cancel
        .or_cancelled(client.get(url).send())
        .await?
        .map_err(said)?;
    if !hosts.allows(response.url()) {
        return Err(format!(
            "{url} led to {}, which is not {}",
            response.url(),
            hosts.names.join(" or ")
        ));
    }
    if !response.status().is_success() {
        return Err(format!("cannot download {url}: {}", response.status()));
    }
    let size = response.content_length();
    if size.is_some_and(|n| n > most) {
        return Err(format!("{url} is larger than it should be"));
    }
    let mut hash = Sha256::new();
    let mut got = 0u64;
    while let Some(chunk) = cancel.or_cancelled(response.chunk()).await?.map_err(said)? {
        stopped(cancel)?;
        got += chunk.len() as u64;
        if got > most {
            return Err(format!("{url} is larger than it should be"));
        }
        hash.update(&chunk);
        to.write_all(&chunk)
            .map_err(|e| format!("cannot save the download: {e}"))?;
        if let Some(size) = size.filter(|n| *n > 0) {
            progress(got as f64 / size as f64);
        }
    }
    Ok(hash.finalize().into())
}
