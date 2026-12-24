/// The kind keeps nothing: which line it is follows from where the song is.
pub struct State;

/// When a line is sung: `5` is bar 5, `5.3` its third beat, `1:12.5` minutes
/// and seconds, as in a lyrics file. In beats from the start of the song.
fn mark(words: &str, per_bar: f32, bpm: f32) -> Option<f32> {
    let number = |part: &str| {
        let plain = !part.is_empty() && part.bytes().all(|c| c.is_ascii_digit() || c == b'.');
        if plain {
            part.parse::<f32>().ok()
        } else {
            None
        }
    };
    if let Some((minutes, seconds)) = words.split_once(':') {
        return Some((number(minutes)? * 60.0 + number(seconds)?) * bpm / 60.0);
    }
    let (bar, beat) = words.split_once('.').unwrap_or((words, "1"));
    Some((number(bar)? - 1.0) * per_bar + number(beat)? - 1.0)
}

pub fn process(_: &mut State, p: &Ports) {
    let (per_bar, bpm) = (p.value(IN_PER_BAR), p.value(IN_BPM));
    let turn = p.value(IN_BARS) * per_bar;
    // A hair early rather than a block late.
    let now = p.value(IN_POSITION) + 0.02;

    // The line whose start was last, and when the next one is.
    let (mut line, mut row, mut from, mut to) = ("", 0, f32::MIN, f32::MAX);
    let mut sung = |words, of: usize, at: f32| {
        if at <= now && at >= from {
            (line, row, from) = (words, of, at);
        } else if at > now {
            to = to.min(at);
        }
    };
    let (mut next, mut end) = (0.0, 0.0_f32);
    for (i, whole) in p.text(IN_LYRICS).trim_end().lines().enumerate() {
        let (mut words, mut heading, mut marked) = (whole.trim(), false, false);
        while let Some((inside, after)) = in_brackets(words) {
            match mark(inside, per_bar, bpm) {
                Some(_) => marked = true,
                None => heading = true,
            }
            words = after;
        }
        // `[Chorus]` and `[ar: Somebody]` are not sung.
        if heading && words.is_empty() {
            continue;
        }
        let follows = next;
        let mut sing = |at: f32| {
            sung(words, i + 1, at);
            next = at + turn;
            end = end.max(next);
        };
        if !marked {
            sing(follows);
            continue;
        }
        // A chorus may carry a mark for each time it is sung.
        let mut rest = whole.trim();
        while let Some((inside, after)) = in_brackets(rest) {
            if let Some(at) = mark(inside, per_bar, bpm) {
                sing(at);
            }
            rest = after;
        }
    }
    // After the last line there is nothing more.
    sung("", 0, end);

    p.write(OUT_LINE, format_args!("{}", Sung(line)));
    p.set(OUT_ROW, if line.is_empty() { 0.0 } else { row as f32 });
    let along = if from == f32::MIN || to == f32::MAX {
        0.0
    } else {
        (now - from) / (to - from)
    };
    p.set(OUT_ALONG, along.clamp(0.0, 1.0));
}

/// The words of a line without what stands above them: `[G]Hello [C]you`.
struct Sung<'a>(&'a str);

impl core::fmt::Display for Sung<'_> {
    fn fmt(&self, f: &mut core::fmt::Formatter) -> core::fmt::Result {
        let mut rest = self.0;
        while let Some((before, after)) = rest.split_once('[') {
            let Some((_, words)) = after.split_once(']') else {
                break;
            };
            f.write_str(before)?;
            rest = words;
        }
        f.write_str(rest)
    }
}

/// What the brackets at the start of a line hold, and what comes after them.
fn in_brackets(line: &str) -> Option<(&str, &str)> {
    let (inside, after) = line.strip_prefix('[')?.split_once(']')?;
    Some((inside.trim(), after.trim_start()))
}
