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
    let (mut line, mut from, mut to) = ("", f32::MIN, f32::MAX);
    let mut sung = |words, at: f32| {
        if at <= now && at >= from {
            (line, from) = (words, at);
        } else if at > now {
            to = to.min(at);
        }
    };
    let mut next = 0.0;
    for whole in p.text(IN_LYRICS).trim_end().lines() {
        let mut words = whole.trim();
        let (mut marks, mut heading) = ([0.0; 16], false);
        let mut count = 0;
        // A chorus may carry a mark for each time it is sung.
        while let Some((inside, after)) = words
            .strip_prefix('[')
            .and_then(|rest| rest.split_once(']'))
        {
            match mark(inside.trim(), per_bar, bpm) {
                Some(at) if count < marks.len() => {
                    marks[count] = at;
                    count += 1;
                }
                Some(_) => {}
                None => heading = true,
            }
            words = after.trim_start();
        }
        // `[Chorus]` and `[ar: Somebody]` are not sung.
        if heading && words.is_empty() {
            continue;
        }
        if count == 0 {
            marks[0] = next;
            count = 1;
        }
        for at in &marks[..count] {
            sung(words, *at);
            next = at + turn;
        }
    }
    // After the last line there is nothing more.
    sung("", next);

    p.set_text(OUT_LINE, line);
    let along = if from == f32::MIN || to == f32::MAX {
        0.0
    } else {
        (now - from) / (to - from)
    };
    p.set(OUT_ALONG, along.clamp(0.0, 1.0));
}
