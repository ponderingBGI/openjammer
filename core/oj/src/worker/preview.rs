//! A worker's previews travel beside progress. They are never outputs.

use super::{Reply, Updates};
use std::io::BufRead;
use std::sync::mpsc::{sync_channel, Receiver, RecvTimeoutError, SyncSender};
use std::time::{Duration, Instant};

/// A picture sent as news of a job. Only a served patch needs its hash.
#[derive(Clone, Debug)]
pub struct Preview {
    /// Width in pixels.
    pub width: u32,
    /// Height in pixels.
    pub height: u32,
    /// The header and RGBA pixels.
    pub bytes: oj_core::Blob,
    hash: std::sync::OnceLock<[u8; 32]>,
}

impl Preview {
    /// As for a result, the hash names the header and pixels together.
    /// Made beside the engine before a served patch hears of the picture.
    pub(crate) fn hash(&self) -> &[u8; 32] {
        self.hash.get_or_init(|| crate::hash::of(&self.bytes))
    }
}

const PREVIEW_SIDE: u32 = 1024;

fn bad_preview(why: &str) -> String {
    format!("the worker sent a bad preview: {why} (a picture of 1 to {PREVIEW_SIDE} pixels a side)")
}

/// Check the line, the header, the size and the final new line, even for a render.
pub(super) fn read(from: &mut impl BufRead, words: &[&str]) -> Result<Preview, String> {
    let ["picture", length] = words else {
        return Err(bad_preview("expected 'preview picture <bytes>'"));
    };
    const HEAD: usize = oj_core::abi::PICTURE_HEAD;
    const MOST: usize = HEAD + 4 * PREVIEW_SIDE as usize * PREVIEW_SIDE as usize;
    let length = length
        .parse::<usize>()
        .ok()
        .filter(|n| (HEAD..=MOST).contains(n))
        .ok_or_else(|| bad_preview(&format!("invalid length '{length}', at most {MOST} bytes")))?;
    // Reject a header that cannot fit the declared length before waiting
    // for pixels the worker may never send.
    let mut bytes = vec![0; length + 1];
    from.read_exact(&mut bytes[..HEAD])
        .map_err(|_| bad_preview("the header was cut short"))?;
    let (width, height) = oj_core::abi::picture_size(&bytes[..length])
        .ok_or_else(|| bad_preview("the picture's header does not match its RGBA pixels"))?;
    if !(1..=PREVIEW_SIDE).contains(&width) || !(1..=PREVIEW_SIDE).contains(&height) {
        return Err(bad_preview(&format!("the picture is {width}x{height}")));
    }
    from.read_exact(&mut bytes[HEAD..])
        .map_err(|_| bad_preview("the picture was cut short"))?;
    if bytes.pop() != Some(b'\n') {
        return Err(bad_preview("expected a new line after the picture"));
    }
    Ok(Preview {
        width,
        height,
        hash: Default::default(),
        bytes: oj_core::Blob::from(bytes),
    })
}

#[derive(Default, Clone, Copy)]
pub(crate) enum Previews {
    /// Read and check every picture, then let it go.
    Ignore,
    /// Send the latest picture up to once a second.
    #[default]
    Show,
    /// Also make its hash, for clients to ask for it.
    Serve,
}

/// Route all further replies through one timer. At most one more picture
/// waits for it while a hash is made.
pub(super) fn timer(
    send: SyncSender<Reply>,
    previews: Previews,
) -> std::io::Result<SyncSender<Reply>> {
    let (feed, take) = sync_channel(1);
    std::thread::Builder::new()
        .name("oj-preview".to_string())
        .spawn(move || pass_previews(take, send, previews))?;
    Ok(feed)
}

/// A worker can go quiet between pictures. Once one arrives, wait here
/// for the next line or the next second, whichever comes first, while
/// the reader goes on reading. Replies stay in order, and only pictures
/// a client will hear about are hashed. Neither job holds up the engine.
fn pass_previews(from: Receiver<Reply>, send: SyncSender<Reply>, previews: Previews) {
    const INTERVAL: Duration = Duration::from_secs(1);
    let mut pictures = Updates::<Preview>::new(Instant::now());
    loop {
        let now = Instant::now();
        if let Some(picture) = pictures.take(now, INTERVAL) {
            if matches!(previews, Previews::Serve) {
                picture.hash();
            }
            if send.send(Reply::Preview(picture)).is_err() {
                return;
            }
            // Naming a large picture, or a full line of replies, can take
            // longer than a second. Count from when it was passed on.
            pictures.next = Instant::now() + INTERVAL;
        }
        let next = match pictures.pending {
            None => from.recv().ok(),
            Some(_) => match from.recv_timeout(pictures.next.saturating_duration_since(now)) {
                Err(RecvTimeoutError::Timeout) => continue,
                reply => reply.ok(),
            },
        };
        let Some(reply) = next else { return };
        if let Reply::Preview(picture) = reply {
            pictures.pending = Some(picture);
            continue;
        }
        // No late preview after done or fail. The next job gets its
        // first preview at once, even when it uses the same program.
        if matches!(reply, Reply::Done | Reply::Fail(_)) {
            pictures = Updates::new(Instant::now());
        }
        if send.send(reply).is_err() {
            return;
        }
    }
}
