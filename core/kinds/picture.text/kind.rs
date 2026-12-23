/// The most characters drawn; more of a text is left out.
const LONGEST: usize = 160;
/// How many letters are kept drawn. A text has fewer different ones.
const KEPT: usize = 96;
/// How far a glow reaches from a letter. Lengths here are in ems, the size of the type.
const REACH: f32 = 0.5;
/// The light a letter throws, kept for each point of a grid, this many to an em.
const GRID: f32 = 24.0;
const COLUMNS: usize = 53;
const ROWS: usize = 54;
/// How high above the baseline a grid starts.
const TOP: f32 = 1.5;
const CAPITAL: f32 = 0.7;
const LINE: f32 = 1.1;
/// How many lines a row of pixels is cut into, to see how much of it a letter covers.
const CUTS: usize = 5;
/// The widest picture (`width`), and the most pieces a letter's outline is cut into.
const WIDEST: usize = 8192;
const PIECES: usize = 512;
/// The light of the whole text is kept on a grid of its own, at most this many to an em.
const HALO: f32 = 16.0;
const ACROSS: usize = 512;
const DOWN: usize = 288;

pub struct State {
    /// The letters that are kept, by their place in `LETTERS` and one.
    names: [u16; KEPT],
    kept: [Letter; KEPT],
    /// How much of each pixel of the row being drawn the letters cover.
    cover: [f32; WIDEST],
    /// What the light of all letters leaves dark, and which text on which lines that was.
    dark: [[f32; ACROSS]; DOWN],
    laid: u32,
}

struct Letter {
    /// Its outline, cut into straight pieces: where each starts and how far it goes.
    pieces: [[f32; 4]; PIECES],
    count: usize,
    /// How far it reaches past its place, to the left and to the right, as a j does.
    over: [f32; 2],
    light: [[f32; COLUMNS]; ROWS],
}

/// A character of the text: which letter it is (`None` for a space), how wide it is and where it stands.
#[derive(Clone, Copy)]
struct Placed {
    letter: Option<usize>,
    wide: f32,
    over: [f32; 2],
    x: f32,
    line: usize,
}

pub fn process(state: &mut State, p: &Ports) {
    let behind = p.picture(IN_BEHIND);
    let empty = behind.pixels.is_empty();
    let (width, height) = match empty {
        true => (p.value(IN_WIDTH) as usize, p.value(IN_HEIGHT) as usize),
        false => (behind.width, behind.height),
    };
    let pixels = p.new_picture(OUT_PICTURE, width, height);
    if empty {
        let back = p.colour(IN_BACK);
        let mut pixel = [0, 0, 0, (back[3].clamp(0.0, 1.0) * 255.0 + 0.5) as u8];
        for c in 0..3 {
            pixel[c] = srgb_byte(back[c]);
        }
        for out in pixels.chunks_exact_mut(4) {
            out.copy_from_slice(&pixel);
        }
    } else {
        pixels.copy_from_slice(behind.pixels);
    }

    let mut placed = [Placed {
        letter: None,
        wide: 0.0,
        over: [0.0; 2],
        x: 0.0,
        line: 0,
    }; LONGEST];
    let count = state.read(p.text(IN_TEXT), &mut placed);
    let placed = &mut placed[..count];
    let size = p.value(IN_SIZE);
    if size <= 0.0
        || p.value(IN_OPACITY) <= 0.0
        || placed.iter().all(|c| c.letter.is_none())
        || width > WIDEST
    {
        return;
    }
    // The largest type whose lines all fit. The lines break as they do at
    // full size, so they stay as they are while the size moves.
    let (wide, high) = (width as f32, height as f32);
    let (mut fits, mut too_large) = (0.0, high / CAPITAL);
    for _ in 0..20 {
        let em = (fits + too_large) * 0.5;
        match lines(placed, wide / em) {
            Some(n) if ((n - 1) as f32 * LINE + 1.16) * em <= high => fits = em,
            _ => too_large = em,
        }
    }
    let Some(n) = lines(placed, wide / fits) else {
        return;
    };
    let em = fits * size;
    let first = p.value(IN_Y) * high + (CAPITAL - (n - 1) as f32 * LINE) * 0.5 * em;
    let middle = p.value(IN_X) * wide;

    let mut colour = p.colour(IN_COLOUR);
    colour[3] *= p.value(IN_OPACITY);
    let glow = p.value(IN_GLOW);
    // What glows is white hot inside.
    let mut core = colour;
    for c in 0..3 {
        core[c] += (1.0 - core[c]).max(0.0) * 0.6 * glow;
    }
    let half = placed
        .iter()
        .fold(0.0, |half: f32, c| half.max(c.x + c.wide + c.over[1]))
        + REACH;
    let tall = (n - 1) as f32 * LINE + ROWS as f32 / GRID;
    let fine = HALO
        .min((ACROSS - 2) as f32 / (2.0 * half))
        .min((DOWN - 2) as f32 / tall);
    if glow > 0.0 {
        state.spread(placed, half, fine);
    }
    let rows = |ems: f32| ((first + ems * em).max(0.0) as usize).min(height);
    for y in rows(-TOP)..rows(tall - TOP) {
        let cover = &mut state.cover[..width];
        cover.fill(0.0);
        for c in placed.iter() {
            let up = c.line as f32 * LINE - (y as f32 - first) / em;
            let Some(letter) = c.letter.filter(|_| up > -0.3 && up < 1.1) else {
                continue;
            };
            for cut in 0..CUTS {
                let up = up - (cut as f32 + 0.5) / CUTS as f32 / em;
                state.kept[letter].fill(up, middle + c.x * em, em, cover);
            }
        }
        let down = (((y as f32 + 0.5 - first) / em + TOP) * fine).max(0.0);
        let (above, part) = (down as usize, down - down as usize as f32);
        let (above, below) = (&state.dark[above], &state.dark[above + 1]);
        let end = 2.0 * half * fine;
        for (x, cover) in cover.iter().enumerate() {
            let along = ((x as f32 + 0.5 - middle) / em + half) * fine;
            if along < 0.0 || along >= end {
                continue;
            }
            let mut halo = 0.0;
            if glow > 0.0 {
                let (i, across) = (along as usize, along - along as usize as f32);
                let on = |line: &[f32; ACROSS]| line[i] + (line[i + 1] - line[i]) * across;
                let dark = on(above);
                halo = glow * (1.0 - dark - (on(below) - dark) * part) * colour[3];
            }
            let cover = cover.min(1.0) * colour[3];
            if cover <= 0.0 && halo <= 0.0 {
                continue;
            }
            let at = (y * width + x) * 4;
            let out = &mut pixels[at..at + 4];
            // What is see-through behind the words gives them none of its colour.
            let behind = out[3] as f32 / 255.0;
            let lit = behind + halo - behind * halo;
            let solid = lit + cover - lit * cover;
            let halo = if lit > 0.0 { halo / lit } else { 0.0 };
            let cover = cover / solid;
            for c in 0..3 {
                let light = linear_light(out[c]);
                let light = light + (colour[c] - light) * halo;
                out[c] = srgb_byte(light + (core[c] - light) * cover);
            }
            out[3] = (solid * 255.0 + 0.5) as u8;
        }
    }
}

/// Set every character on a line no wider than `most`, as many words on each
/// as go, each line in the middle. Returns how many lines, or `None` when a
/// word is wider.
fn lines(placed: &mut [Placed], most: f32) -> Option<usize> {
    let (mut start, mut line) = (0, 0);
    while start < placed.len() {
        let before = placed[start].over[0];
        let (mut x, mut end) = (before, start);
        let (mut reached, mut width) = (0.0, 0.0);
        for (i, c) in placed.iter().enumerate().skip(start) {
            if c.letter.is_none() {
                (end, width) = (i, reached);
            }
            x += c.wide;
            reached = x + c.over[1];
            if reached > most && c.letter.is_some() {
                break;
            }
            if i + 1 == placed.len() {
                (end, width) = (i + 1, reached);
            }
        }
        if end == start {
            return None;
        }
        let mut x = before - width * 0.5;
        for c in &mut placed[start..end] {
            (c.x, c.line) = (x, line);
            x += c.wide;
        }
        // The space the line broke at is on none.
        start = end + 1;
        line += 1;
    }
    Some(line.max(1))
}

impl State {
    /// Look up the letters of a text, and draw those not kept yet. Spaces
    /// are one between words and none around them.
    fn read(&mut self, text: &str, placed: &mut [Placed; LONGEST]) -> usize {
        let mut count = 0;
        let mut used = [false; KEPT];
        for c in text.chars() {
            let blank = Placed {
                letter: None,
                wide: 0.25,
                over: [0.0; 2],
                x: 0.0,
                line: 0,
            };
            let found = LETTERS.binary_search_by_key(&c, |letter| letter.0).ok();
            let letter = match found {
                Some(at) => self.keep(at, &mut used),
                None => None,
            };
            let next = match (letter, found) {
                (Some(kept), Some(at)) => Placed {
                    letter,
                    wide: LETTERS[at].1 as f32 / 1000.0,
                    over: self.kept[kept].over,
                    ..blank
                },
                _ if count == 0 || placed[count - 1].letter.is_none() => continue,
                _ => blank,
            };
            placed[count] = next;
            count += 1;
            if count == LONGEST {
                break;
            }
        }
        if count > 0 && placed[count - 1].letter.is_none() {
            count -= 1;
        }
        count
    }

    /// Add up the light of a text that stands `half` ems to each side, `fine` points to an em.
    fn spread(&mut self, placed: &[Placed], half: f32, fine: f32) {
        let mut laid = 0x811c_9dc5u32;
        for c in placed {
            let name = c.letter.map_or(0, |at| self.names[at]) as u32;
            for part in [name, c.x.to_bits(), c.line as u32] {
                laid = (laid ^ part).wrapping_mul(0x0100_0193).rotate_left(5);
            }
        }
        if laid == self.laid {
            return;
        }
        self.laid = laid;
        for (j, dark) in self.dark.iter_mut().enumerate() {
            dark.fill(1.0);
            for c in placed {
                let down = (j as f32 / fine - c.line as f32 * LINE) * GRID;
                let Some(letter) = c.letter.filter(|_| down >= 0.0 && down < (ROWS - 1) as f32)
                else {
                    continue;
                };
                self.kept[letter].shine(down, (c.x - REACH + half) * fine, fine, dark);
            }
        }
    }

    /// Where the letter is kept. One this text does not use makes way.
    fn keep(&mut self, at: usize, used: &mut [bool; KEPT]) -> Option<usize> {
        let name = at as u16 + 1;
        let place = match self.names.iter().position(|kept| *kept == name) {
            Some(place) => place,
            None => {
                let place = used.iter().position(|used| !used)?;
                self.names[place] = name;
                self.kept[place].draw(LETTERS[at].2, LETTERS[at].1 as f32 / 1000.0);
                place
            }
        };
        used[place] = true;
        Some(place)
    }
}

impl Letter {
    /// Add what this letter covers of a row, on one of the lines it is cut into: `up` ems above the baseline.
    fn fill(&self, up: f32, left: f32, em: f32, cover: &mut [f32]) {
        // Where the outline crosses the line, and which way.
        let mut crossings = [(0.0f32, 0i32); 32];
        let mut count = 0;
        for &[x, y, dx, dy] in &self.pieces[..self.count] {
            let past = up - y;
            if (past >= 0.0) == (past >= dy) || count == crossings.len() {
                continue;
            }
            let at = left + (x + dx * past / dy) * em;
            let mut i = count;
            while i > 0 && crossings[i - 1].0 > at {
                crossings[i] = crossings[i - 1];
                i -= 1;
            }
            crossings[i] = (at, if dy > 0.0 { 1 } else { -1 });
            count += 1;
        }
        let mut turns = 0;
        for pair in crossings[..count].windows(2) {
            turns += pair[0].1;
            let (from, to) = (pair[0].0.max(0.0), pair[1].0.min(cover.len() as f32));
            if turns == 0 || to <= from {
                continue;
            }
            for (i, cover) in cover
                .iter_mut()
                .enumerate()
                .take(to as usize + 1)
                .skip(from as usize)
            {
                *cover += (to.min(i as f32 + 1.0) - from.max(i as f32)) / CUTS as f32;
            }
        }
    }

    /// Take from the dark of a row what this letter lights. `down` is the row on its grid, from the top.
    fn shine(&self, down: f32, left: f32, em: f32, dark: &mut [f32]) {
        let (row, part) = (down as usize, down - down as usize as f32);
        let end = (left + (COLUMNS - 1) as f32 / GRID * em) as usize;
        for (x, dark) in dark.iter_mut().enumerate().take(end).skip(left as usize) {
            let along = ((x as f32 - left) / em * GRID).clamp(0.0, (COLUMNS - 2) as f32);
            let (i, across) = (along as usize, along - along as usize as f32);
            let on = |line: &[f32; COLUMNS]| line[i] + (line[i + 1] - line[i]) * across;
            let (above, below) = (on(&self.light[row]), on(&self.light[row + 1]));
            *dark *= 1.0 - above - (below - above) * part;
        }
    }

    /// Cut an outline into pieces, and work out the light around it.
    fn draw(&mut self, outline: &str, wide: f32) {
        let mut count = 0;
        let (mut start, mut now) = ([0.0; 2], [0.0; 2]);
        let pieces = &mut self.pieces;
        let mut add = |from: [f32; 2], to: [f32; 2]| {
            if count < PIECES && from != to {
                pieces[count] = [from[0], from[1], to[0] - from[0], to[1] - from[1]];
                count += 1;
            }
        };
        let mut rest = outline.as_bytes();
        while let [verb, after @ ..] = rest {
            rest = after;
            let mut numbers = [0.0; 4];
            let many = match verb {
                b'Q' => 4,
                b'Z' => 0,
                _ => 2,
            };
            for number in &mut numbers[..many] {
                *number = read_number(&mut rest);
            }
            let to = [numbers[0], numbers[1]];
            match verb {
                b'M' => (start, now) = (to, to),
                b'L' => {
                    add(now, to);
                    now = to;
                }
                b'Q' => {
                    let end = [numbers[2], numbers[3]];
                    let mut last = now;
                    for step in 1..=6 {
                        let t = step as f32 / 6.0;
                        let on = |c: usize| {
                            let (a, b) =
                                (now[c] + (to[c] - now[c]) * t, to[c] + (end[c] - to[c]) * t);
                            a + (b - a) * t
                        };
                        let next = [on(0), on(1)];
                        add(last, next);
                        last = next;
                    }
                    now = end;
                }
                _ => add(now, start),
            }
        }
        self.count = count;
        self.over = [0.0; 2];
        for [x, ..] in &self.pieces[..count] {
            self.over = [self.over[0].max(-x), self.over[1].max(x - wide)];
        }
        for (j, line) in self.light.iter_mut().enumerate() {
            let y = TOP - j as f32 / GRID;
            for (i, light) in line.iter_mut().enumerate() {
                let x = i as f32 / GRID - REACH;
                let mut nearest = f32::MAX;
                for &[ax, ay, dx, dy] in &self.pieces[..count] {
                    let (px, py) = (x - ax, y - ay);
                    let t = ((px * dx + py * dy) / (dx * dx + dy * dy)).clamp(0.0, 1.0);
                    let (ex, ey) = (px - dx * t, py - dy * t);
                    nearest = nearest.min(ex * ex + ey * ey);
                }
                let left = (1.0 - root(nearest) / REACH).max(0.0);
                *light = left * left * left * 0.8;
            }
        }
    }
}

/// The next whole number of an outline, in ems.
fn read_number(rest: &mut &[u8]) -> f32 {
    let (mut number, mut sign, mut any) = (0.0, 1.0, false);
    while let [byte, after @ ..] = *rest {
        match byte {
            b'0'..=b'9' => (number, any) = (number * 10.0 + (byte - b'0') as f32, true),
            b'-' if !any => sign = -1.0,
            b' ' if !any => {}
            _ => break,
        }
        *rest = after;
    }
    number * sign / 1000.0
}

/// Each letter by its character: its width and its outline, in thousandths of an em.
/// From Outfit, weight 600: Copyright 2021 The Outfit Project Authors
/// (https://github.com/Outfitio/Outfit-Fonts), SIL Open Font License 1.1.
#[rustfmt::skip]
static LETTERS: &[(char, u16, &str)] = &[
    ('!', 274, "M84 245L64 723L204 723L184 245ZM134 -10Q98 -10 75 14Q52 38 52 72Q52 108 75 132Q98 156 134 156Q170 156 193 132Q216 108 216 72Q216 38 193 14Q170 -10 134 -10Z"),
    ('"', 441, "M277 442L250 723L384 723L358 442ZM83 442L57 723L191 723L164 442Z"),
    ('#', 652, "M322 0L355 206L243 206L210 0L101 0L135 206L39 206L39 304L150 304L168 414L71 414L71 512L184 512L215 703L323 703L292 512L405 512L436 703L544 703L513 512L613 512L613 414L497 414L480 304L580 304L580 206L464 206L431 0ZM259 304L371 304L389 414L277 414Z"),
    ('$', 594, "M262 -100L262 -10Q198 -6 149 19Q90 48 42 106L130 195Q161 154 201 130Q228 113 262 108L262 306Q235 315 209 327Q174 342 144 364Q115 387 98 422Q80 458 80 512Q80 576 110 621Q141 666 195 690Q226 704 262 709L262 804L357 804L357 711Q399 705 438 687Q494 660 531 617L442 528Q412 562 380 580Q369 586 357 590L357 414Q384 405 411 393Q447 378 476 354Q506 330 524 292Q542 255 542 200Q542 102 474 46Q427 7 357 -5L357 -100ZM357 116Q368 120 378 127Q409 149 409 189Q409 221 391 241Q377 256 357 268ZM262 452L262 591Q247 587 237 579Q210 561 210 523Q210 494 228 476Q242 462 262 452Z"),
    ('%', 671, "M56 0L492 703L616 703L180 0ZM489 -10Q449 -10 416 9Q383 29 363 62Q344 94 344 135Q344 176 363 208Q383 240 415 259Q448 279 489 279Q530 279 563 259Q596 240 615 208Q635 176 635 135Q635 94 615 61Q596 29 563 9Q530 -10 489 -10ZM489 84Q511 84 525 99Q538 113 538 135Q538 156 524 170Q510 184 489 184Q468 184 454 170Q441 156 441 135Q441 113 454 99Q468 84 489 84ZM181 424Q142 424 108 444Q75 463 56 496Q36 529 36 569Q36 610 56 642Q75 674 108 694Q140 713 181 713Q222 713 255 694Q288 674 308 642Q327 610 327 569Q327 529 308 496Q288 463 256 444Q223 424 181 424ZM181 519Q204 519 217 533Q230 547 230 569Q230 591 216 605Q203 618 181 618Q160 618 147 605Q134 591 134 569Q134 547 147 533Q160 519 181 519Z"),
    ('&', 680, "M518 0L468 55Q455 45 440 35Q408 15 368 2Q328 -10 283 -10Q211 -10 158 18Q104 46 74 94Q45 143 45 205Q45 269 79 320Q109 363 163 393Q145 416 135 438Q117 476 117 521Q117 574 144 618Q170 662 216 688Q263 714 323 714Q370 714 407 700Q444 685 472 662Q499 639 516 613L426 529Q405 558 381 574Q357 591 325 591Q291 591 268 571Q245 551 245 521Q245 493 257 474Q269 454 290 429L673 0ZM231 314Q204 299 189 276Q172 250 172 211Q172 181 186 158Q200 136 226 124Q252 111 286 111Q329 111 358 129Q372 138 383 148Z"),
    ('\'', 246, "M82 442L56 723L190 723L163 442Z"),
    ('(', 304, "M211 -123Q156 -75 117 -7Q78 62 57 143Q36 225 36 313Q36 402 57 483Q78 565 117 633Q156 702 211 750L285 682Q220 620 184 526Q149 432 149 313Q149 195 184 101Q220 7 285 -55Z"),
    (')', 304, "M93 -123L20 -55Q84 7 120 101Q155 195 155 313Q155 432 120 526Q84 620 20 682L93 750Q148 702 187 633Q226 565 247 483Q268 402 268 313Q268 225 247 143Q226 62 187 -7Q148 -75 93 -123Z"),
    ('*', 490, "M217 318L214 476L88 388L37 487L181 538L61 629L140 708L231 588L281 733L381 682L293 554L449 552L431 441L283 487L328 336Z"),
    ('+', 555, "M51 278L51 392L220 392L220 573L336 573L336 392L504 392L504 278L336 278L336 98L220 98L220 278Z"),
    (',', 280, "M57 -119L118 -5Q100 -1 85 15Q63 37 63 70Q63 106 87 131Q111 156 147 156Q180 156 205 131Q230 106 230 70Q230 56 224 36Q218 17 202 -13L125 -155Z"),
    ('-', 462, "M58 196L58 314L404 314L404 196Z"),
    ('.', 295, "M148 -10Q112 -10 89 14Q66 38 66 72Q66 108 89 132Q112 156 148 156Q183 156 206 132Q229 108 229 72Q229 38 206 14Q183 -10 148 -10Z"),
    ('/', 393, "M6 -48L268 748L386 748L124 -48Z"),
    ('0', 660, "M332 -10Q249 -10 182 35Q115 80 76 162Q36 244 36 352Q36 462 75 543Q114 624 181 669Q247 714 329 714Q413 714 479 669Q546 624 585 543Q624 461 624 351Q624 242 585 160Q546 79 480 34Q414 -10 332 -10ZM330 113Q378 113 413 140Q448 166 468 220Q487 273 487 352Q487 431 468 484Q448 537 413 564Q377 590 329 590Q282 590 247 564Q212 537 192 485Q173 432 173 353Q173 273 192 220Q212 167 247 140Q282 113 330 113Z"),
    ('1', 367, "M161 0L161 585L23 585L23 703L295 703L295 0Z"),
    ('2', 553, "M26 0L26 78L291 355Q319 385 336 408Q354 432 362 454Q370 475 370 497Q370 541 342 566Q313 591 268 591Q222 591 186 567Q151 543 120 491L27 570Q69 641 132 678Q194 714 275 714Q344 714 396 687Q447 660 475 612Q503 564 503 500Q503 457 492 422Q482 387 458 352Q433 318 390 275L236 118L518 118L518 0Z"),
    ('3', 550, "M249 -10Q178 -10 119 16Q60 41 20 89L110 178Q130 148 167 130Q204 112 247 112Q287 112 316 126Q345 141 362 168Q378 194 378 229Q378 266 362 292Q345 318 314 332Q283 346 240 346Q221 346 201 344Q181 341 167 336L167 414L314 585L59 585L59 703L503 703L503 625L334 431Q381 429 420 406Q463 380 488 334Q514 287 514 224Q514 154 481 102Q448 49 388 20Q329 -10 249 -10Z"),
    ('4', 604, "M25 248L265 703L415 703L190 287L357 287L357 448L491 448L491 287L579 287L579 168L491 168L491 0L357 0L357 168L25 168Z"),
    ('5', 553, "M250 -10Q177 -10 117 16Q57 41 17 89L107 178Q127 148 164 130Q202 112 247 112Q288 112 318 127Q349 142 366 170Q384 197 384 234Q384 273 366 300Q349 327 320 341Q291 355 255 355Q217 355 186 346Q156 336 128 315L63 379L95 703L481 703L481 585L205 585L189 440Q205 448 224 452Q250 459 286 459Q363 459 414 428Q466 396 493 344Q520 291 520 228Q520 159 486 105Q452 51 392 20Q331 -10 250 -10Z"),
    ('6', 568, "M284 -10Q212 -10 154 22Q97 55 64 110Q30 166 30 234Q30 327 94 421L289 703L445 703L273 463Q290 466 312 466Q375 466 426 436Q477 407 508 356Q539 304 539 237Q539 168 505 112Q471 56 413 23Q355 -10 284 -10ZM284 112Q319 112 346 128Q373 145 389 174Q405 202 405 238Q405 274 389 302Q373 331 346 347Q319 363 284 363Q249 363 222 346Q194 330 178 302Q163 274 163 238Q163 202 178 174Q194 145 222 128Q249 112 284 112Z"),
    ('7', 525, "M120 0L352 585L23 585L23 703L501 703L501 624L261 0Z"),
    ('8', 555, "M278 -10Q203 -10 148 16Q94 42 64 89Q33 136 33 195Q33 244 52 284Q71 324 106 351Q124 365 144 374Q131 382 119 392Q91 417 77 452Q63 486 63 523Q63 580 90 623Q118 666 166 690Q215 714 278 714Q341 714 389 690Q437 666 464 623Q492 580 492 523Q492 486 478 452Q464 417 436 392Q425 382 411 374Q432 364 449 351Q484 324 503 284Q522 244 522 195Q522 136 492 89Q462 42 407 16Q352 -10 278 -10ZM278 109Q311 109 337 122Q363 136 378 160Q392 184 392 214Q392 245 378 268Q363 292 337 306Q311 319 278 319Q244 319 218 306Q193 292 178 268Q163 245 163 214Q163 184 178 160Q193 136 218 122Q244 109 278 109ZM278 422Q317 422 342 447Q367 472 367 511Q367 551 342 576Q317 601 278 601Q239 601 214 576Q188 551 188 512Q188 472 214 447Q239 422 278 422Z"),
    ('9', 568, "M123 0L295 240Q278 237 256 237Q194 237 142 266Q91 296 60 348Q29 400 29 467Q29 535 63 592Q97 648 155 681Q213 714 284 714Q356 714 414 681Q471 648 504 593Q538 538 538 470Q538 377 473 282L278 0ZM284 341Q319 341 346 357Q373 373 388 402Q404 430 404 465Q404 502 388 530Q373 558 346 574Q319 591 284 591Q249 591 222 574Q194 558 178 530Q163 502 163 465Q163 429 178 401Q194 373 222 357Q250 341 284 341Z"),
    (':', 281, "M140 -10Q104 -10 81 14Q58 38 58 72Q58 108 81 132Q104 156 140 156Q176 156 199 132Q222 108 222 72Q222 38 199 14Q176 -10 140 -10ZM140 292Q104 292 81 316Q58 340 58 375Q58 411 81 435Q104 458 140 458Q176 458 199 435Q222 411 222 375Q222 340 199 316Q176 292 140 292Z"),
    (';', 275, "M53 -119L113 -5Q96 -1 80 15Q58 37 58 70Q58 105 82 130Q107 156 142 156Q175 156 200 131Q225 106 225 70Q225 56 220 36Q214 17 198 -13L120 -155ZM138 292Q103 292 80 316Q56 340 56 375Q56 411 80 434Q103 458 138 458Q174 458 197 434Q220 411 220 375Q220 340 197 316Q174 292 138 292Z"),
    ('<', 555, "M505 93L51 289L51 381L505 577L505 452L215 335L505 218Z"),
    ('=', 555, "M51 394L51 508L504 508L504 394ZM51 159L51 273L504 273L504 159Z"),
    ('>', 555, "M51 452L51 577L505 381L505 289L51 93L51 218L340 335Z"),
    ('?', 503, "M207 244L203 436L238 436Q267 436 288 446Q310 457 322 477Q334 497 334 523Q334 549 322 568Q311 587 290 598Q269 608 240 608Q200 608 168 586Q136 563 117 522L28 600Q58 663 114 698Q171 734 247 734Q311 734 360 708Q410 681 438 636Q465 590 465 532Q465 476 441 434Q417 392 375 365Q350 349 321 338L315 244ZM260 -10Q225 -10 202 14Q178 38 178 73Q178 108 202 132Q225 156 260 156Q296 156 319 132Q342 108 342 73Q342 38 319 14Q296 -10 260 -10Z"),
    ('@', 747, "M377 -102Q306 -102 244 -77Q183 -52 137 -6Q91 39 66 100Q40 160 40 231Q40 303 66 364Q92 425 139 470Q186 516 248 542Q311 567 383 567Q478 567 551 525Q624 483 665 408Q706 334 706 237Q706 191 698 154Q689 118 669 88L436 88L436 106Q435 105 434 105Q406 83 357 83Q319 83 286 102Q254 122 234 156Q214 190 214 231Q214 274 234 308Q254 342 286 362Q319 383 357 383Q405 383 434 361Q435 360 436 359L436 376L521 376L521 166L600 166Q602 174 603 182Q608 210 608 242Q608 317 582 368Q555 419 505 446Q455 472 385 472Q313 472 258 443Q204 414 174 360Q144 306 144 230Q144 157 173 104Q202 50 254 22Q306 -7 375 -7Q423 -7 462 6Q501 19 532 45L599 -23Q554 -62 498 -82Q441 -102 377 -102ZM364 166Q392 166 408 185Q425 204 425 232Q425 262 408 280Q392 298 364 298Q336 298 319 280Q302 261 302 232Q302 204 319 185Q336 166 364 166Z"),
    ('A', 715, "M20 0L303 703L414 703L696 0L551 0L501 131L212 131L162 0ZM458 245L358 511L256 245Z"),
    ('B', 631, "M72 0L72 703L356 703Q426 703 474 678Q521 652 545 610Q569 569 569 520Q569 460 532 416Q513 393 483 376Q525 355 552 323Q595 273 595 202Q595 146 568 100Q540 55 488 28Q435 0 360 0ZM207 313L207 111L355 111Q404 111 432 141Q459 171 459 212Q459 240 447 263Q435 286 412 300Q388 313 355 313ZM207 592L207 423L340 423Q382 423 408 444Q433 465 433 508Q433 550 408 571Q382 592 340 592Z"),
    ('C', 686, "M398 -10Q321 -10 255 17Q189 44 140 94Q90 144 63 210Q36 276 36 352Q36 428 63 494Q90 560 139 609Q188 658 254 686Q320 714 398 714Q482 714 546 686Q610 658 658 611L567 519Q538 551 496 569Q454 587 398 587Q349 587 308 570Q268 554 238 522Q208 491 192 447Q176 404 176 352Q176 299 192 256Q208 212 238 181Q268 150 308 133Q349 116 398 116Q457 116 499 134Q542 152 571 184L663 92Q614 44 549 17Q484 -10 398 -10Z"),
    ('D', 747, "M72 0L72 703L346 703Q424 703 490 677Q557 651 606 604Q656 556 684 492Q711 428 711 352Q711 276 684 212Q656 147 607 100Q558 52 492 26Q425 0 348 0ZM208 582L208 121L344 121Q412 121 463 150Q514 178 542 230Q571 282 571 353Q571 422 542 474Q513 525 462 554Q411 582 344 582Z"),
    ('E', 602, "M72 0L72 703L556 703L556 583L208 583L208 417L526 417L526 301L208 301L208 120L561 120L561 0Z"),
    ('F', 578, "M72 0L72 703L543 703L543 583L208 583L208 409L526 409L526 288L208 288L208 0Z"),
    ('G', 778, "M397 -10Q322 -10 256 18Q191 45 142 95Q92 145 64 210Q37 276 37 352Q37 429 65 494Q93 560 143 610Q193 659 260 686Q327 714 405 714Q492 714 565 682Q638 649 686 590L594 498Q561 541 512 564Q463 587 404 587Q337 587 286 558Q234 528 205 476Q176 423 176 353Q176 283 204 230Q233 176 282 146Q332 116 396 116Q462 116 509 140Q556 165 581 212Q594 238 601 269L388 271L388 389L746 389L746 370Q746 244 701 160Q656 75 578 32Q499 -10 397 -10Z"),
    ('H', 721, "M72 0L72 703L208 703L208 423L513 423L513 703L649 703L649 0L513 0L513 303L208 303L208 0Z"),
    ('I', 280, "M72 0L72 703L208 703L208 0Z"),
    ('J', 513, "M212 -10Q148 -10 99 14Q50 38 18 81L111 168Q129 143 154 130Q180 116 210 116Q242 116 265 129Q288 142 301 167Q314 192 314 228L314 703L451 703L451 236Q451 162 421 106Q392 51 338 20Q284 -10 212 -10Z"),
    ('K', 688, "M497 0L208 347L208 0L72 0L72 703L208 703L208 385L489 703L659 703L356 368L670 0Z"),
    ('L', 556, "M72 0L72 703L208 703L208 121L530 121L530 0Z"),
    ('M', 850, "M72 0L72 703L168 703L425 291L682 703L778 703L778 0L643 0L643 419L471 144L379 144L208 420L208 0Z"),
    ('N', 727, "M72 0L72 703L167 703L519 247L519 703L656 703L656 0L558 0L208 453L208 0Z"),
    ('O', 800, "M401 -11Q324 -11 258 17Q191 45 141 95Q92 144 64 210Q36 276 36 352Q36 429 64 494Q91 560 141 609Q190 659 256 686Q322 714 399 714Q476 714 542 686Q608 659 658 609Q708 560 736 494Q764 428 764 352Q764 276 736 210Q708 144 659 94Q609 45 543 17Q478 -11 401 -11ZM399 116Q466 116 517 146Q567 176 596 229Q624 282 624 352Q624 405 608 448Q592 491 562 522Q532 554 490 571Q450 588 399 588Q333 588 282 558Q232 528 204 476Q175 423 175 352Q175 300 192 256Q208 212 237 181Q267 150 308 133Q350 116 399 116Z"),
    ('P', 616, "M72 0L72 703L349 703Q416 703 470 676Q523 649 554 600Q585 550 585 482Q585 414 554 364Q523 315 470 288Q416 261 349 261L208 261L208 0ZM208 592L208 372L335 372Q367 372 393 385Q419 398 434 422Q449 447 449 482Q449 516 434 541Q419 566 393 579Q367 592 335 592Z"),
    ('Q', 820, "M402 -11Q325 -11 258 17Q192 45 142 94Q92 144 64 210Q37 277 37 353Q37 429 64 494Q92 560 142 610Q191 659 257 686Q323 714 400 714Q477 714 543 686Q609 659 659 610Q709 560 736 494Q764 428 764 352Q764 276 737 210Q720 170 696 136L802 30L719 -52L612 55Q581 32 544 17Q478 -11 402 -11ZM400 116Q467 116 518 146Q519 146 520 147L397 270L479 353L599 233Q625 285 625 353Q625 405 608 448Q592 491 562 522Q532 554 491 571Q450 588 400 588Q334 588 284 558Q233 529 204 476Q176 423 176 353Q176 300 192 256Q209 212 238 181Q268 150 310 133Q351 116 400 116Z"),
    ('R', 640, "M72 0L72 703L347 703Q415 703 466 676Q518 650 546 604Q575 558 575 498Q575 436 546 390Q518 345 466 319Q430 302 386 296L621 0L456 0L231 294L208 294L208 0ZM208 592L208 400L335 400Q385 400 412 426Q440 451 440 496Q440 537 412 564Q385 592 335 592Z"),
    ('S', 569, "M276 -10Q190 -10 130 19Q70 48 21 106L111 196Q142 155 183 132Q224 110 282 110Q336 110 367 131Q398 152 398 189Q398 221 380 241Q362 261 333 275Q304 288 268 300Q232 312 197 327Q162 342 132 365Q103 387 85 423Q67 458 67 512Q67 576 98 621Q129 666 183 690Q237 714 305 714Q377 714 435 687Q493 660 530 617L440 527Q409 561 376 577Q344 593 302 593Q256 593 229 575Q202 557 202 523Q202 494 220 476Q238 458 268 445Q297 432 333 420Q368 408 404 393Q439 378 468 354Q498 330 516 292Q534 255 534 200Q534 102 465 46Q396 -10 276 -10Z"),
    ('T', 629, "M246 0L246 582L22 582L22 703L607 703L607 582L383 582L383 0Z"),
    ('U', 696, "M349 -10Q266 -10 201 26Q137 63 100 127Q62 191 62 272L62 703L199 703L199 268Q199 221 219 187Q238 153 273 134Q307 116 349 116Q392 116 425 134Q458 153 478 187Q497 221 497 267L497 703L634 703L634 271Q634 190 597 126Q560 63 496 26Q432 -10 349 -10Z"),
    ('V', 705, "M297 0L20 703L167 703L352 209L540 703L685 703L405 0Z"),
    ('W', 992, "M250 0L22 703L156 703L302 235L446 703L547 703L690 235L837 703L971 703L742 0L641 0L496 469L352 0Z"),
    ('X', 707, "M528 0L355 268L174 0L20 0L273 361L32 703L193 703L359 459L521 703L675 703L442 365L687 0Z"),
    ('Y', 679, "M272 0L272 299L18 703L175 703L341 430L507 703L662 703L409 305L409 0Z"),
    ('Z', 598, "M32 0L32 95L382 583L53 583L53 703L563 703L563 608L212 120L555 120L555 0Z"),
    ('[', 345, "M69 -96L69 723L313 723L313 624L177 624L177 4L313 4L313 -96Z"),
    ('\\', 393, "M268 -48L6 748L124 748L386 -48Z"),
    (']', 345, "M32 -96L32 4L168 4L168 624L32 624L32 723L276 723L276 -96Z"),
    ('^', 459, "M315 455L230 613L144 455L39 455L188 723L270 723L419 455Z"),
    ('_', 493, "M0 -147L0 -40L493 -40L493 -147Z"),
    ('`', 308, "M218 540L40 656L124 758L268 602Z"),
    ('a', 588, "M260 -10Q194 -10 141 23Q88 56 58 113Q28 170 28 241Q28 313 58 370Q88 427 141 460Q194 493 260 493Q312 493 353 472Q380 458 400 437L400 483L530 483L530 0L400 0L400 46Q380 25 353 11Q312 -10 260 -10ZM284 111Q339 111 373 148Q407 184 407 242Q407 280 392 310Q376 339 348 356Q321 372 284 372Q248 372 220 356Q193 339 178 310Q162 280 162 242Q162 203 178 174Q193 144 220 128Q248 111 284 111Z"),
    ('b', 588, "M326 -10Q274 -10 232 12Q207 25 188 44L188 0L58 0L58 723L189 723L189 441Q208 459 233 472Q275 493 326 493Q393 493 446 460Q499 427 530 370Q560 313 560 241Q560 170 530 113Q499 56 446 23Q393 -10 326 -10ZM304 111Q340 111 368 128Q395 144 410 174Q426 203 426 242Q426 280 410 310Q395 339 367 356Q339 372 303 372Q267 372 240 356Q212 339 196 310Q181 280 181 242Q181 203 196 174Q212 144 240 128Q268 111 304 111Z"),
    ('c', 492, "M286 -10Q212 -10 153 22Q94 56 60 113Q26 170 26 241Q26 313 60 370Q94 427 154 460Q213 494 286 494Q343 494 391 473Q439 452 474 413L390 328Q370 349 344 360Q318 371 286 371Q250 371 221 354Q192 338 176 309Q160 280 160 242Q160 204 176 174Q192 145 221 129Q250 112 286 112Q319 112 345 123Q372 135 391 157L476 72Q439 32 391 10Q343 -10 286 -10Z"),
    ('d', 588, "M262 -10Q195 -10 142 23Q89 56 58 113Q28 170 28 241Q28 313 58 370Q89 427 142 460Q194 493 262 493Q314 493 355 472Q380 459 399 442L399 723L530 723L530 0L400 0L400 44Q381 25 356 12Q314 -10 262 -10ZM284 111Q321 111 348 128Q376 144 392 174Q407 203 407 242Q407 280 392 310Q376 339 348 356Q321 372 284 372Q248 372 220 355Q193 338 178 309Q162 280 162 242Q162 203 178 174Q193 144 221 128Q249 111 284 111Z"),
    ('e', 541, "M289 -10Q213 -10 154 22Q95 55 60 112Q26 169 26 242Q26 314 60 370Q93 427 151 460Q209 494 280 494Q350 494 404 462Q457 431 488 376Q518 322 518 253Q518 240 516 226Q515 213 511 196L158 195Q162 180 169 167Q185 135 216 118Q247 100 288 100Q325 100 355 112Q385 125 407 150L484 73Q449 32 398 11Q348 -10 289 -10ZM158 293L392 293Q388 311 381 325Q368 354 342 370Q317 385 280 385Q241 385 212 368Q183 350 168 319Q162 307 158 293Z"),
    ('f', 419, "M122 0L122 368L10 368L10 483L122 483L122 535Q122 593 147 638Q172 682 218 708Q264 734 326 734Q373 734 407 718Q441 702 468 674L385 590Q374 601 361 607Q348 613 328 613Q292 613 272 594Q253 574 253 538L253 483L396 483L396 368L253 368L253 0Z"),
    ('g', 579, "M260 -214Q183 -214 124 -186Q65 -159 30 -109L113 -26Q141 -59 176 -76Q210 -94 259 -94Q320 -94 356 -63Q391 -32 391 23L391 63Q372 45 348 33Q307 13 254 13Q189 13 137 44Q85 76 56 131Q26 186 26 254Q26 322 56 376Q85 430 137 462Q189 493 254 493Q308 493 349 472Q373 460 392 442L392 483L522 483L522 25Q522 -47 488 -100Q455 -154 396 -184Q337 -214 260 -214ZM280 132Q316 132 342 148Q369 163 384 190Q399 218 399 254Q399 289 384 316Q369 343 342 358Q316 374 280 374Q244 374 217 358Q190 343 175 316Q160 288 160 253Q160 219 175 192Q190 164 217 148Q244 132 280 132Z"),
    ('h', 562, "M383 0L383 277Q383 320 356 347Q329 374 286 374Q258 374 236 362Q214 350 202 328Q189 306 189 277L189 0L58 0L58 723L189 723L189 438Q206 456 229 469Q271 493 326 493Q381 493 424 469Q466 445 490 403Q514 361 514 306L514 0Z"),
    ('i', 248, "M58 0L58 483L190 483L190 0ZM124 560Q92 560 71 582Q50 604 50 636Q50 667 71 689Q92 710 124 710Q156 710 177 689Q198 667 198 636Q198 604 177 582Q156 560 124 560Z"),
    ('j', 257, "M19 -214Q-33 -214 -68 -197Q-102 -180 -130 -149L-47 -66Q-35 -81 -22 -87Q-8 -94 10 -94Q34 -94 52 -79Q68 -64 68 -35L68 483L200 483L200 -33Q200 -90 176 -130Q151 -171 110 -192Q70 -214 19 -214ZM136 560Q104 560 83 582Q62 604 62 636Q62 667 83 689Q104 710 136 710Q168 710 189 689Q210 667 210 636Q210 604 189 582Q168 560 136 560Z"),
    ('k', 528, "M366 0L189 235L189 0L58 0L58 723L189 723L189 261L365 483L516 483L326 253L526 0Z"),
    ('l', 247, "M58 0L58 723L189 723L189 0Z"),
    ('m', 867, "M58 0L58 483L189 483L189 441Q207 458 229 470Q271 493 324 493Q374 493 415 471Q449 452 472 420Q496 451 531 470Q575 493 629 493Q683 493 726 470Q769 448 794 406Q819 364 819 306L819 0L688 0L688 285Q688 327 662 350Q635 374 596 374Q571 374 550 364Q528 353 516 333Q504 313 504 285L504 0L373 0L373 285Q373 327 346 350Q320 374 281 374Q255 374 234 364Q213 353 201 333Q189 313 189 285L189 0Z"),
    ('n', 562, "M383 0L383 277Q383 320 356 347Q329 374 286 374Q258 374 236 362Q214 350 202 328Q189 306 189 277L189 0L58 0L58 483L189 483L189 437Q207 456 230 469Q274 493 329 493Q382 493 424 466Q466 440 490 398Q514 355 514 306L514 0Z"),
    ('o', 569, "M284 -10Q212 -10 153 23Q94 56 60 114Q26 172 26 242Q26 314 60 370Q94 426 153 460Q212 494 284 494Q358 494 416 460Q475 427 509 370Q543 314 543 242Q543 172 509 114Q475 56 416 23Q358 -10 284 -10ZM284 112Q321 112 350 128Q378 145 393 175Q409 204 409 242Q409 280 393 309Q377 338 349 354Q321 371 284 371Q248 371 220 354Q192 338 176 309Q160 280 160 242Q160 204 176 175Q192 145 220 128Q248 112 284 112Z"),
    ('p', 588, "M326 -10Q274 -10 232 11Q207 24 188 42L188 -202L58 -202L58 483L189 483L189 440Q208 458 232 471Q274 493 326 493Q393 493 446 460Q499 427 530 370Q560 313 560 241Q560 170 530 113Q499 56 446 23Q393 -10 326 -10ZM303 111Q339 111 367 128Q395 144 410 174Q426 203 426 242Q426 280 410 310Q395 339 367 356Q339 372 304 372Q268 372 240 356Q212 339 196 310Q181 280 181 242Q181 203 196 174Q212 144 240 128Q267 111 303 111Z"),
    ('q', 588, "M260 -10Q194 -10 141 23Q88 56 58 113Q28 170 28 241Q28 313 58 370Q88 427 141 460Q194 493 260 493Q312 493 353 472Q380 458 400 437L400 483L530 483L530 -202L400 -202L400 46Q380 25 353 11Q312 -10 260 -10ZM284 111Q339 111 373 148Q407 184 407 242Q407 280 392 310Q376 339 348 356Q321 372 284 372Q248 372 220 356Q193 339 178 310Q162 280 162 242Q162 203 178 174Q193 144 220 128Q248 111 284 111Z"),
    ('r', 434, "M58 0L58 483L189 483L189 440Q190 440 190 441Q233 493 314 493Q349 493 377 482Q405 470 428 444L346 350Q335 362 320 368Q304 374 284 374Q242 374 216 348Q189 321 189 267L189 0Z"),
    ('s', 444, "M224 -11Q183 -11 144 0Q104 10 71 30Q38 50 14 78L92 157Q117 129 150 115Q182 100 222 100Q254 100 271 110Q288 119 288 137Q288 157 270 168Q252 178 225 186Q197 194 166 203Q136 212 108 228Q80 244 62 272Q45 299 45 343Q45 389 68 423Q90 457 132 476Q174 495 231 495Q291 495 339 474Q388 453 420 411L341 332Q319 359 291 371Q264 383 232 383Q203 383 187 374Q172 365 172 349Q172 331 190 321Q207 311 235 304Q262 296 293 287Q324 277 352 260Q379 243 397 215Q414 187 414 142Q414 72 363 30Q312 -11 224 -11Z"),
    ('t', 389, "M129 0L129 368L16 368L16 483L129 483L129 684L260 684L260 483L373 483L373 368L260 368L260 0Z"),
    ('u', 528, "M264 -10Q200 -10 151 17Q101 44 73 92Q45 140 45 203L45 483L177 483L177 206Q177 176 187 155Q197 133 217 122Q237 110 264 110Q305 110 328 136Q350 161 350 206L350 483L482 483L482 203Q482 139 454 91Q426 43 377 16Q328 -10 264 -10Z"),
    ('v', 523, "M215 0L2 483L146 483L263 178L382 483L521 483L309 0Z"),
    ('w', 769, "M187 0L6 483L138 483L236 189L337 483L432 483L533 189L631 483L763 483L583 0L488 0L385 283L281 0Z"),
    ('x', 523, "M360 0L259 155L156 0L8 0L184 247L18 483L173 483L266 341L358 483L505 483L342 249L514 0Z"),
    ('y', 526, "M76 -202L191 41L8 483L150 483L260 176L375 483L518 483L303 -4L215 -202Z"),
    ('z', 466, "M24 0L24 75L250 369L42 369L42 483L438 483L438 408L212 114L432 114L432 0Z"),
    ('{', 334, "M244 -96Q160 -96 118 -52Q76 -8 84 79L95 204Q98 237 88 252Q78 266 50 266L22 266L22 364L50 364Q78 364 88 379Q98 394 95 426L84 548Q76 634 118 678Q160 723 244 723L302 723L302 624L259 624Q217 624 203 606Q189 588 192 550L201 445Q205 403 198 374Q190 345 165 326Q158 320 148 315Q158 310 165 304Q190 286 198 257Q205 228 201 186L192 78Q190 39 204 22Q217 4 259 4L302 4L302 -96Z"),
    ('|', 291, "M86 -130L86 773L205 773L205 -130Z"),
    ('}', 334, "M88 -96L29 -96L29 4L72 4Q114 4 128 22Q142 39 139 78L130 186Q127 228 134 257Q142 286 166 304Q173 310 183 315Q173 320 166 326Q142 345 134 374Q127 403 130 445L139 550Q143 588 128 606Q114 624 72 624L29 624L29 723L88 723Q172 723 214 678Q256 634 248 548L236 426Q233 394 244 379Q254 364 282 364L310 364L310 266L282 266Q254 266 244 252Q233 237 236 204L247 79Q255 -8 214 -52Q172 -96 88 -96Z"),
    ('~', 555, "M362 268Q332 268 310 276Q288 283 270 293Q252 303 235 310Q217 318 195 318Q170 318 150 307Q130 297 111 276L40 347Q72 391 109 413Q146 434 192 434Q222 434 244 427Q266 420 284 410Q302 400 320 392Q337 385 360 385Q384 385 405 395Q426 405 445 427L516 356Q484 312 446 290Q408 268 362 268Z"),
    ('¡', 278, "M69 -202L89 238L189 238L209 -202ZM139 327Q103 327 80 351Q57 375 57 410Q57 446 80 469Q103 493 139 493Q174 493 198 469Q220 446 220 410Q220 375 198 351Q174 327 139 327Z"),
    ('£', 625, "M59 0L59 121L151 121L151 291L59 291L59 394L151 394L151 486Q151 557 181 609Q211 661 264 690Q316 718 382 718Q453 718 501 690Q549 661 578 619L491 532Q470 563 447 579Q424 595 385 595Q356 595 334 582Q311 570 299 547Q287 524 287 491L287 394L466 394L466 291L287 291L287 121L561 121L561 0Z"),
    ('«', 493, "M131 76L28 243L131 410L257 410L149 243L257 76ZM340 76L237 243L340 410L466 410L358 243L466 76Z"),
    ('°', 394, "M197 391Q149 391 112 412Q75 434 54 470Q33 506 33 551Q33 597 54 634Q75 670 112 692Q149 713 197 713Q245 713 282 691Q319 670 340 634Q361 597 361 551Q361 506 340 470Q319 434 282 412Q245 391 197 391ZM197 489Q223 489 240 507Q257 526 257 551Q257 579 240 597Q223 615 197 615Q170 615 154 597Q136 579 136 551Q136 526 154 507Q171 489 197 489Z"),
    ('·', 164, "M82 285Q46 285 23 309Q0 333 0 368Q0 404 23 428Q46 451 82 451Q118 451 141 428Q164 404 164 368Q164 333 141 309Q118 285 82 285Z"),
    ('»', 493, "M236 76L344 243L236 410L362 410L465 243L362 76ZM27 76L135 243L27 410L153 410L256 243L153 76Z"),
    ('¿', 486, "M253 -213Q191 -213 142 -188Q94 -162 66 -118Q39 -73 39 -15Q39 40 63 82Q87 123 130 151Q154 166 183 177L189 239L297 239L300 85L266 85Q223 85 196 61Q170 37 170 -2Q170 -28 182 -48Q193 -67 213 -77Q233 -87 259 -87Q300 -87 332 -64Q363 -42 383 -1L472 -80Q442 -141 386 -177Q329 -213 253 -213ZM243 327Q208 327 184 351Q161 375 161 410Q161 446 184 470Q208 493 243 493Q279 493 302 470Q325 446 325 410Q325 375 302 351Q279 327 243 327Z"),
    ('À', 715, "M20 0L303 703L414 703L696 0L551 0L501 131L212 131L162 0ZM458 245L358 511L256 245ZM404 760L226 876L311 978L454 822Z"),
    ('Á', 715, "M20 0L303 703L414 703L696 0L551 0L501 131L212 131L162 0ZM458 245L358 511L256 245ZM293 765L243 826L387 982L471 881Z"),
    ('Â', 715, "M20 0L303 703L414 703L696 0L551 0L501 131L212 131L162 0ZM458 245L358 511L256 245ZM224 762L174 820L314 970L400 970L542 820L492 762L358 856Z"),
    ('Ã', 715, "M20 0L303 703L414 703L696 0L551 0L501 131L212 131L162 0ZM458 245L358 511L256 245ZM430 765Q398 765 374 777Q351 788 332 800Q312 811 289 811Q264 811 249 802Q234 792 220 774L154 840Q182 878 213 898Q244 918 285 918Q318 918 341 906Q364 895 384 884Q404 872 426 872Q452 872 467 881Q483 890 496 909L562 844Q533 806 502 786Q471 765 430 765Z"),
    ('Ä', 715, "M20 0L303 703L414 703L696 0L551 0L501 131L212 131L162 0ZM458 245L358 511L256 245ZM250 773Q218 773 198 795Q176 816 176 848Q176 880 198 901Q218 923 250 923Q283 923 304 901Q324 880 324 848Q324 816 304 795Q283 773 250 773ZM465 773Q434 773 412 795Q392 816 392 848Q392 880 412 901Q434 923 465 923Q498 923 518 901Q539 880 539 848Q539 816 518 795Q498 773 465 773Z"),
    ('Å', 715, "M20 0L291 674Q263 691 246 719Q229 748 229 784Q229 820 246 848Q263 877 292 894Q321 911 358 911Q395 911 424 894Q452 877 469 848Q486 820 486 784Q486 748 469 720Q453 692 425 675L696 0L551 0L501 131L212 131L162 0ZM458 245L358 511L256 245ZM359 739Q377 739 390 752Q402 765 402 784Q402 804 390 817Q377 830 359 830Q338 830 326 817Q313 804 313 784Q313 765 326 752Q338 739 359 739Z"),
    ('Æ', 988, "M20 0L303 703L942 703L942 583L621 583L621 417L912 417L912 301L621 301L621 120L947 120L947 0L485 0L485 219L246 219L162 0ZM485 583L386 583L290 333L485 333Z"),
    ('Ç', 686, "M355 -212Q317 -212 289 -203Q261 -194 233 -177L280 -118Q292 -127 308 -133Q323 -139 344 -139Q367 -139 378 -132Q388 -126 388 -117Q388 -106 378 -98Q367 -91 344 -91L302 -91L330 -5Q291 2 255 17Q189 45 140 94Q90 144 64 210Q37 276 37 352Q37 428 64 494Q90 560 140 609Q189 658 254 686Q320 714 398 714Q482 714 546 686Q610 659 659 611L567 519Q538 551 496 569Q454 587 398 587Q349 587 308 570Q268 554 238 522Q208 491 192 448Q176 404 176 352Q176 299 192 256Q208 213 238 182Q268 150 308 133Q349 116 398 116Q457 116 500 134Q542 152 571 185L663 93Q614 44 549 17Q488 -9 410 -10L403 -31Q432 -37 452 -51Q490 -78 490 -119Q490 -159 453 -186Q416 -212 355 -212Z"),
    ('È', 602, "M72 0L72 703L556 703L556 583L208 583L208 417L526 417L526 301L208 301L208 120L561 120L561 0ZM368 760L190 876L274 978L418 822Z"),
    ('É', 602, "M72 0L72 703L556 703L556 583L208 583L208 417L526 417L526 301L208 301L208 120L561 120L561 0ZM257 765L207 826L350 982L435 881Z"),
    ('Ê', 602, "M72 0L72 703L556 703L556 583L208 583L208 417L526 417L526 301L208 301L208 120L561 120L561 0ZM187 762L137 820L278 970L364 970L505 820L455 762L322 856Z"),
    ('Ë', 602, "M72 0L72 703L556 703L556 583L208 583L208 417L526 417L526 301L208 301L208 120L561 120L561 0ZM214 773Q182 773 161 795Q140 816 140 848Q140 880 161 901Q182 923 214 923Q246 923 267 901Q288 880 288 848Q288 816 267 795Q246 773 214 773ZM429 773Q397 773 376 795Q355 816 355 848Q355 880 376 901Q397 923 429 923Q462 923 482 901Q502 880 502 848Q502 816 482 795Q462 773 429 773Z"),
    ('Ì', 280, "M72 0L72 703L208 703L208 0ZM187 760L9 876L93 978L237 822Z"),
    ('Í', 280, "M72 0L72 703L208 703L208 0ZM76 765L26 826L169 982L254 881Z"),
    ('Î', 280, "M72 0L72 703L208 703L208 0ZM6 762L-44 820L97 970L183 970L324 820L274 762L141 856Z"),
    ('Ï', 280, "M72 0L72 703L208 703L208 0ZM33 773Q1 773 -20 795Q-41 816 -41 848Q-41 880 -20 901Q1 923 33 923Q66 923 86 901Q106 880 106 848Q106 816 86 795Q66 773 33 773ZM248 773Q216 773 195 795Q174 816 174 848Q174 880 195 901Q216 923 248 923Q280 923 301 901Q322 880 322 848Q322 816 301 795Q280 773 248 773Z"),
    ('Ð', 767, "M23 408L92 408L92 703L366 703Q444 703 510 677Q577 651 626 604Q676 556 704 492Q731 428 731 352Q731 276 704 212Q676 147 627 100Q578 52 512 26Q445 0 368 0L92 0L92 300L23 300ZM228 408L405 408L405 300L228 300L228 121L364 121Q432 121 483 150Q534 178 562 230Q591 282 591 353Q591 422 562 474Q533 525 482 554Q431 582 364 582L228 582Z"),
    ('Ñ', 727, "M72 0L72 703L167 703L519 247L519 703L656 703L656 0L558 0L208 453L208 0ZM436 765Q404 765 381 777Q358 788 338 800Q318 811 295 811Q271 811 255 802Q240 792 226 774L160 840Q189 878 220 898Q250 918 291 918Q324 918 347 906Q370 895 390 884Q410 872 433 872Q458 872 474 881Q489 890 502 909L568 844Q539 806 508 786Q478 765 436 765Z"),
    ('Ò', 800, "M401 -11Q324 -11 258 17Q191 45 141 95Q92 144 64 210Q36 276 36 352Q36 429 64 494Q91 560 141 609Q190 659 256 686Q322 714 399 714Q476 714 542 686Q608 659 658 609Q708 560 736 494Q764 428 764 352Q764 276 736 210Q708 144 659 94Q609 45 543 17Q478 -11 401 -11ZM399 116Q466 116 517 146Q567 176 596 229Q624 282 624 352Q624 405 608 448Q592 491 562 522Q532 554 490 571Q450 588 399 588Q333 588 282 558Q232 528 204 476Q175 423 175 352Q175 300 192 256Q208 212 237 181Q267 150 308 133Q350 116 399 116ZM446 760L268 876L353 978L496 822Z"),
    ('Ó', 800, "M401 -11Q324 -11 258 17Q191 45 141 95Q92 144 64 210Q36 276 36 352Q36 429 64 494Q91 560 141 609Q190 659 256 686Q322 714 399 714Q476 714 542 686Q608 659 658 609Q708 560 736 494Q764 428 764 352Q764 276 736 210Q708 144 659 94Q609 45 543 17Q478 -11 401 -11ZM399 116Q466 116 517 146Q567 176 596 229Q624 282 624 352Q624 405 608 448Q592 491 562 522Q532 554 490 571Q450 588 399 588Q333 588 282 558Q232 528 204 476Q175 423 175 352Q175 300 192 256Q208 212 237 181Q267 150 308 133Q350 116 399 116ZM336 765L286 826L429 982L514 881Z"),
    ('Ô', 800, "M401 -11Q324 -11 258 17Q191 45 141 95Q92 144 64 210Q36 276 36 352Q36 429 64 494Q91 560 141 609Q190 659 256 686Q322 714 399 714Q476 714 542 686Q608 659 658 609Q708 560 736 494Q764 428 764 352Q764 276 736 210Q708 144 659 94Q609 45 543 17Q478 -11 401 -11ZM399 116Q466 116 517 146Q567 176 596 229Q624 282 624 352Q624 405 608 448Q592 491 562 522Q532 554 490 571Q450 588 399 588Q333 588 282 558Q232 528 204 476Q175 423 175 352Q175 300 192 256Q208 212 237 181Q267 150 308 133Q350 116 399 116ZM266 762L216 820L357 970L443 970L584 820L534 762L401 856Z"),
    ('Õ', 800, "M401 -11Q324 -11 258 17Q191 45 141 95Q92 144 64 210Q36 276 36 352Q36 429 64 494Q91 560 141 609Q190 659 256 686Q322 714 399 714Q476 714 542 686Q608 659 658 609Q708 560 736 494Q764 428 764 352Q764 276 736 210Q708 144 659 94Q609 45 543 17Q478 -11 401 -11ZM399 116Q466 116 517 146Q567 176 596 229Q624 282 624 352Q624 405 608 448Q592 491 562 522Q532 554 490 571Q450 588 399 588Q333 588 282 558Q232 528 204 476Q175 423 175 352Q175 300 192 256Q208 212 237 181Q267 150 308 133Q350 116 399 116ZM472 765Q440 765 417 777Q394 788 374 800Q354 811 331 811Q307 811 291 802Q276 792 262 774L196 840Q225 878 256 898Q286 918 327 918Q360 918 383 906Q406 895 426 884Q446 872 469 872Q494 872 510 881Q525 890 538 909L604 844Q575 806 544 786Q514 765 472 765Z"),
    ('Ö', 800, "M401 -11Q324 -11 258 17Q191 45 141 95Q92 144 64 210Q36 276 36 352Q36 429 64 494Q91 560 141 609Q190 659 256 686Q322 714 399 714Q476 714 542 686Q608 659 658 609Q708 560 736 494Q764 428 764 352Q764 276 736 210Q708 144 659 94Q609 45 543 17Q478 -11 401 -11ZM399 116Q466 116 517 146Q567 176 596 229Q624 282 624 352Q624 405 608 448Q592 491 562 522Q532 554 490 571Q450 588 399 588Q333 588 282 558Q232 528 204 476Q175 423 175 352Q175 300 192 256Q208 212 237 181Q267 150 308 133Q350 116 399 116ZM292 773Q261 773 240 795Q219 816 219 848Q219 880 240 901Q261 923 292 923Q325 923 346 901Q366 880 366 848Q366 816 346 795Q325 773 292 773ZM508 773Q476 773 455 795Q434 816 434 848Q434 880 455 901Q476 923 508 923Q540 923 561 901Q581 880 581 848Q581 816 561 795Q540 773 508 773Z"),
    ('Ø', 800, "M679 718L766 631L698 562Q720 531 736 494Q764 428 764 352Q764 276 736 210Q708 144 658 94Q609 45 544 17Q478 -11 401 -11Q324 -11 258 17Q221 32 190 54L121 -15L34 73L102 141Q79 173 64 210Q36 277 36 353Q36 429 64 494Q91 560 140 610Q190 659 256 686Q322 714 400 714Q477 714 543 687Q579 671 611 649ZM199 238L518 557Q505 565 491 571Q450 588 399 588Q333 588 282 558Q232 529 204 476Q175 423 175 353Q175 300 192 256Q195 247 199 238ZM399 116Q467 116 517 146Q567 176 596 229Q624 282 624 353Q624 405 608 448Q604 457 601 465L282 146Q294 139 308 133Q350 116 399 116Z"),
    ('Ù', 696, "M349 -10Q266 -10 201 26Q137 63 100 127Q62 191 62 272L62 703L199 703L199 268Q199 221 219 187Q238 153 273 134Q307 116 349 116Q392 116 425 134Q458 153 478 187Q497 221 497 267L497 703L634 703L634 271Q634 190 597 126Q560 63 496 26Q432 -10 349 -10ZM394 760L216 876L301 978L444 822Z"),
    ('Ú', 696, "M349 -10Q266 -10 201 26Q137 63 100 127Q62 191 62 272L62 703L199 703L199 268Q199 221 219 187Q238 153 273 134Q307 116 349 116Q392 116 425 134Q458 153 478 187Q497 221 497 267L497 703L634 703L634 271Q634 190 597 126Q560 63 496 26Q432 -10 349 -10ZM284 765L234 826L377 982L462 881Z"),
    ('Û', 696, "M349 -10Q266 -10 201 26Q137 63 100 127Q62 191 62 272L62 703L199 703L199 268Q199 221 219 187Q238 153 273 134Q307 116 349 116Q392 116 425 134Q458 153 478 187Q497 221 497 267L497 703L634 703L634 271Q634 190 597 126Q560 63 496 26Q432 -10 349 -10ZM214 762L164 820L305 970L391 970L532 820L482 762L349 856Z"),
    ('Ü', 696, "M349 -10Q266 -10 201 26Q137 63 100 127Q62 191 62 272L62 703L199 703L199 268Q199 221 219 187Q238 153 273 134Q307 116 349 116Q392 116 425 134Q458 153 478 187Q497 221 497 267L497 703L634 703L634 271Q634 190 597 126Q560 63 496 26Q432 -10 349 -10ZM240 773Q209 773 188 795Q167 816 167 848Q167 880 188 901Q209 923 240 923Q273 923 294 901Q314 880 314 848Q314 816 294 795Q273 773 240 773ZM456 773Q424 773 403 795Q382 816 382 848Q382 880 403 901Q424 923 456 923Q488 923 509 901Q529 880 529 848Q529 816 509 795Q488 773 456 773Z"),
    ('Ý', 679, "M272 0L272 299L18 703L175 703L341 430L507 703L662 703L409 305L409 0ZM275 765L225 826L369 982L453 881Z"),
    ('Þ', 616, "M72 0L72 703L208 703L208 580L349 580Q416 580 470 553Q523 526 554 476Q585 427 585 359Q585 291 554 242Q523 192 470 165Q416 138 349 138L208 138L208 0ZM208 469L208 249L335 249Q367 249 393 262Q419 275 434 300Q449 324 449 358Q449 393 434 418Q419 443 393 456Q367 469 335 469Z"),
    ('ß', 585, "M333 -10Q289 -10 262 0Q234 10 211 29L269 128Q279 120 292 114Q306 109 329 109Q355 109 376 121Q397 133 410 156Q422 179 422 210Q422 240 408 264Q393 288 368 302Q343 317 312 317L260 317L260 427L292 427Q317 427 336 438Q356 450 366 472Q377 493 377 522Q377 549 366 570Q354 590 334 602Q313 614 285 614Q242 614 215 588Q188 563 188 519L188 0L58 0L58 516Q58 576 86 625Q115 674 166 703Q218 732 287 732Q355 732 404 704Q452 677 478 632Q505 586 505 532Q505 473 474 430Q460 410 441 395Q463 386 482 372Q520 344 540 302Q561 260 561 205Q561 160 544 121Q527 82 496 53Q466 24 424 7Q382 -10 333 -10Z"),
    ('à', 588, "M260 -10Q194 -10 141 23Q88 56 58 113Q28 170 28 241Q28 313 58 370Q88 427 141 460Q194 493 260 493Q312 493 353 472Q380 458 400 437L400 483L530 483L530 0L400 0L400 46Q380 25 353 11Q312 -10 260 -10ZM284 111Q339 111 373 148Q407 184 407 242Q407 280 392 310Q376 339 348 356Q321 372 284 372Q248 372 220 356Q193 339 178 310Q162 280 162 242Q162 203 178 174Q193 144 220 128Q248 111 284 111ZM343 540L165 656L249 758L393 602Z"),
    ('á', 588, "M260 -10Q194 -10 141 23Q88 56 58 113Q28 170 28 241Q28 313 58 370Q88 427 141 460Q194 493 260 493Q312 493 353 472Q380 458 400 437L400 483L530 483L530 0L400 0L400 46Q380 25 353 11Q312 -10 260 -10ZM284 111Q339 111 373 148Q407 184 407 242Q407 280 392 310Q376 339 348 356Q321 372 284 372Q248 372 220 356Q193 339 178 310Q162 280 162 242Q162 203 178 174Q193 144 220 128Q248 111 284 111ZM232 545L182 606L325 762L410 661Z"),
    ('â', 588, "M260 -10Q194 -10 141 23Q88 56 58 113Q28 170 28 241Q28 313 58 370Q88 427 141 460Q194 493 260 493Q312 493 353 472Q380 458 400 437L400 483L530 483L530 0L400 0L400 46Q380 25 353 11Q312 -10 260 -10ZM284 111Q339 111 373 148Q407 184 407 242Q407 280 392 310Q376 339 348 356Q321 372 284 372Q248 372 220 356Q193 339 178 310Q162 280 162 242Q162 203 178 174Q193 144 220 128Q248 111 284 111ZM162 542L112 600L253 750L339 750L480 600L430 542L297 636Z"),
    ('ã', 588, "M260 -10Q194 -10 141 23Q88 56 58 113Q28 170 28 241Q28 313 58 370Q88 427 141 460Q194 493 260 493Q312 493 353 472Q380 458 400 437L400 483L530 483L530 0L400 0L400 46Q380 25 353 11Q312 -10 260 -10ZM284 111Q339 111 373 148Q407 184 407 242Q407 280 392 310Q376 339 348 356Q321 372 284 372Q248 372 220 356Q193 339 178 310Q162 280 162 242Q162 203 178 174Q193 144 220 128Q248 111 284 111ZM369 545Q336 545 313 557Q290 568 270 580Q250 591 227 591Q203 591 188 582Q172 572 158 554L92 620Q121 658 152 678Q182 698 224 698Q256 698 279 686Q302 675 322 664Q342 652 365 652Q390 652 406 661Q421 670 434 689L500 624Q471 586 440 566Q410 545 369 545Z"),
    ('ä', 588, "M260 -10Q194 -10 141 23Q88 56 58 113Q28 170 28 241Q28 313 58 370Q88 427 141 460Q194 493 260 493Q312 493 353 472Q380 458 400 437L400 483L530 483L530 0L400 0L400 46Q380 25 353 11Q312 -10 260 -10ZM284 111Q339 111 373 148Q407 184 407 242Q407 280 392 310Q376 339 348 356Q321 372 284 372Q248 372 220 356Q193 339 178 310Q162 280 162 242Q162 203 178 174Q193 144 220 128Q248 111 284 111ZM189 553Q157 553 136 575Q115 596 115 628Q115 660 136 681Q157 703 189 703Q222 703 242 681Q262 660 262 628Q262 596 242 575Q222 553 189 553ZM404 553Q372 553 351 575Q330 596 330 628Q330 660 351 681Q372 703 404 703Q436 703 457 681Q478 660 478 628Q478 596 457 575Q436 553 404 553Z"),
    ('å', 588, "M260 -10Q194 -10 141 23Q88 56 58 113Q28 170 28 241Q28 313 58 370Q88 427 141 460Q194 493 260 493Q312 493 353 472Q380 458 400 437L400 483L530 483L530 0L400 0L400 46Q380 25 353 11Q312 -10 260 -10ZM284 111Q339 111 373 148Q407 184 407 242Q407 280 392 310Q376 339 348 356Q321 372 284 372Q248 372 220 356Q193 339 178 310Q162 280 162 242Q162 203 178 174Q193 144 220 128Q248 111 284 111ZM297 535Q259 535 230 552Q201 568 184 597Q168 625 168 661Q168 697 184 726Q201 754 230 771Q260 788 297 788Q333 788 362 771Q391 755 407 726Q424 698 424 662Q424 626 407 597Q391 568 362 552Q334 535 297 535ZM297 616Q315 616 328 629Q340 642 340 662Q340 681 328 694Q315 707 297 707Q276 707 264 694Q252 681 252 662Q252 642 264 629Q277 616 297 616Z"),
    ('æ', 927, "M676 -10Q600 -10 541 23Q535 25 530 29L530 0L400 0L400 46Q380 25 353 11Q312 -10 260 -10Q194 -10 141 23Q88 56 58 113Q28 170 28 241Q28 313 58 370Q88 427 141 460Q194 493 260 493Q312 493 353 472Q380 458 400 437L400 483L530 483L530 456Q534 458 538 461Q596 494 667 494Q737 494 790 462Q844 431 874 376Q905 322 905 253Q905 240 904 226Q902 213 898 196L545 195Q549 180 556 167Q572 135 603 118Q634 100 675 100Q712 100 742 112Q772 125 794 150L871 73Q836 32 786 11Q735 -10 676 -10ZM284 111Q339 111 373 148Q407 184 407 242Q407 280 392 310Q376 339 348 356Q321 372 284 372Q248 372 220 356Q193 339 178 310Q162 280 162 242Q162 203 178 174Q193 144 220 128Q248 111 284 111ZM545 293L779 293Q775 311 768 325Q755 354 730 370Q704 385 667 385Q628 385 599 368Q570 350 555 319Q549 307 545 293Z"),
    ('ç', 492, "M251 -212Q213 -212 185 -203Q157 -194 129 -177L176 -118Q188 -127 204 -133Q219 -139 240 -139Q263 -139 274 -132Q284 -126 284 -117Q284 -106 274 -98Q263 -91 240 -91L198 -91L226 -5Q187 4 153 23Q94 56 60 113Q26 170 26 241Q26 313 60 370Q94 427 154 460Q213 494 286 494Q343 494 391 473Q439 452 474 413L390 328Q371 349 344 360Q318 371 286 371Q250 371 222 354Q193 338 176 310Q160 281 160 242Q160 204 176 174Q193 145 222 128Q250 112 286 112Q319 112 346 124Q372 135 391 157L476 72Q439 32 391 11Q352 -7 306 -10L299 -31Q328 -37 348 -51Q386 -78 386 -119Q386 -159 349 -186Q312 -212 251 -212Z"),
    ('è', 541, "M289 -10Q213 -10 154 22Q95 55 60 112Q26 169 26 242Q26 314 60 370Q93 427 151 460Q209 494 280 494Q350 494 404 462Q457 431 488 376Q518 322 518 253Q518 240 516 226Q515 213 511 196L158 195Q162 180 169 167Q185 135 216 118Q247 100 288 100Q325 100 355 112Q385 125 407 150L484 73Q449 32 398 11Q348 -10 289 -10ZM158 293L392 293Q388 311 381 325Q368 354 342 370Q317 385 280 385Q241 385 212 368Q183 350 168 319Q162 307 158 293ZM326 540L148 656L233 758L376 602Z"),
    ('é', 541, "M289 -10Q213 -10 154 22Q95 55 60 112Q26 169 26 242Q26 314 60 370Q93 427 151 460Q209 494 280 494Q350 494 404 462Q457 431 488 376Q518 322 518 253Q518 240 516 226Q515 213 511 196L158 195Q162 180 169 167Q185 135 216 118Q247 100 288 100Q325 100 355 112Q385 125 407 150L484 73Q449 32 398 11Q348 -10 289 -10ZM158 293L392 293Q388 311 381 325Q368 354 342 370Q317 385 280 385Q241 385 212 368Q183 350 168 319Q162 307 158 293ZM216 545L166 606L309 762L394 661Z"),
    ('ê', 541, "M289 -10Q213 -10 154 22Q95 55 60 112Q26 169 26 242Q26 314 60 370Q93 427 151 460Q209 494 280 494Q350 494 404 462Q457 431 488 376Q518 322 518 253Q518 240 516 226Q515 213 511 196L158 195Q162 180 169 167Q185 135 216 118Q247 100 288 100Q325 100 355 112Q385 125 407 150L484 73Q449 32 398 11Q348 -10 289 -10ZM158 293L392 293Q388 311 381 325Q368 354 342 370Q317 385 280 385Q241 385 212 368Q183 350 168 319Q162 307 158 293ZM146 542L96 600L237 750L323 750L464 600L414 542L281 636Z"),
    ('ë', 541, "M289 -10Q213 -10 154 22Q95 55 60 112Q26 169 26 242Q26 314 60 370Q93 427 151 460Q209 494 280 494Q350 494 404 462Q457 431 488 376Q518 322 518 253Q518 240 516 226Q515 213 511 196L158 195Q162 180 169 167Q185 135 216 118Q247 100 288 100Q325 100 355 112Q385 125 407 150L484 73Q449 32 398 11Q348 -10 289 -10ZM158 293L392 293Q388 311 381 325Q368 354 342 370Q317 385 280 385Q241 385 212 368Q183 350 168 319Q162 307 158 293ZM172 553Q141 553 120 575Q99 596 99 628Q99 660 120 681Q141 703 172 703Q205 703 226 681Q246 660 246 628Q246 596 226 575Q205 553 172 553ZM388 553Q356 553 335 575Q314 596 314 628Q314 660 335 681Q356 703 388 703Q420 703 441 681Q461 660 461 628Q461 596 441 575Q420 553 388 553Z"),
    ('ì', 247, "M58 0L58 483L189 483L189 0ZM170 540L-8 656L76 758L220 602Z"),
    ('í', 247, "M58 0L58 483L189 483L189 0ZM59 545L9 606L152 762L237 661Z"),
    ('î', 247, "M58 0L58 483L189 483L189 0ZM-11 542L-61 600L80 750L166 750L307 600L257 542L124 636Z"),
    ('ï', 247, "M58 0L58 483L189 483L189 0ZM16 553Q-16 553 -37 575Q-58 596 -58 628Q-58 660 -37 681Q-16 703 16 703Q48 703 69 681Q90 660 90 628Q90 596 69 575Q48 553 16 553ZM231 553Q199 553 178 575Q157 596 157 628Q157 660 178 681Q199 703 231 703Q264 703 284 681Q304 660 304 628Q304 596 284 575Q264 553 231 553Z"),
    ('ð', 568, "M285 -10Q213 -10 156 23Q98 56 64 112Q30 168 30 237Q30 304 60 356Q91 407 143 436Q195 466 257 466Q278 466 295 463L242 537L103 486L71 569L189 612L124 703L279 703L311 657L435 703L468 621L363 582L474 421Q539 327 539 234Q539 166 506 110Q472 55 414 22Q357 -10 285 -10ZM285 112Q319 112 346 128Q374 145 390 174Q405 202 405 238Q405 274 390 302Q374 330 346 346Q319 363 285 363Q251 363 223 347Q195 331 179 302Q163 274 163 238Q163 202 179 174Q195 145 222 128Q250 112 285 112Z"),
    ('ñ', 562, "M383 0L383 277Q383 320 356 347Q329 374 286 374Q258 374 236 362Q214 350 202 328Q189 306 189 277L189 0L58 0L58 483L189 483L189 437Q207 456 230 469Q274 493 329 493Q382 493 424 466Q466 440 490 398Q514 355 514 306L514 0ZM354 545Q321 545 298 557Q275 568 255 580Q236 591 212 591Q188 591 172 582Q157 572 143 554L77 620Q106 658 137 678Q168 698 208 698Q241 698 264 686Q288 675 308 664Q328 652 350 652Q375 652 391 661Q406 670 419 689L485 624Q456 586 426 566Q395 545 354 545Z"),
    ('ò', 569, "M284 -10Q212 -10 153 23Q94 56 60 114Q26 172 26 242Q26 314 60 370Q94 426 153 460Q212 494 284 494Q358 494 416 460Q475 427 509 370Q543 314 543 242Q543 172 509 114Q475 56 416 23Q358 -10 284 -10ZM284 112Q321 112 350 128Q378 145 393 175Q409 204 409 242Q409 280 393 309Q377 338 349 354Q321 371 284 371Q248 371 220 354Q192 338 176 309Q160 280 160 242Q160 204 176 175Q192 145 220 128Q248 112 284 112ZM332 540L154 656L238 758L382 602Z"),
    ('ó', 569, "M284 -10Q212 -10 153 23Q94 56 60 114Q26 172 26 242Q26 314 60 370Q94 426 153 460Q212 494 284 494Q358 494 416 460Q475 427 509 370Q543 314 543 242Q543 172 509 114Q475 56 416 23Q358 -10 284 -10ZM284 112Q321 112 350 128Q378 145 393 175Q409 204 409 242Q409 280 393 309Q377 338 349 354Q321 371 284 371Q248 371 220 354Q192 338 176 309Q160 280 160 242Q160 204 176 175Q192 145 220 128Q248 112 284 112ZM220 545L170 606L314 762L398 661Z"),
    ('ô', 569, "M284 -10Q212 -10 153 23Q94 56 60 114Q26 172 26 242Q26 314 60 370Q94 426 153 460Q212 494 284 494Q358 494 416 460Q475 427 509 370Q543 314 543 242Q543 172 509 114Q475 56 416 23Q358 -10 284 -10ZM284 112Q321 112 350 128Q378 145 393 175Q409 204 409 242Q409 280 393 309Q377 338 349 354Q321 371 284 371Q248 371 220 354Q192 338 176 309Q160 280 160 242Q160 204 176 175Q192 145 220 128Q248 112 284 112ZM151 542L101 600L242 750L328 750L469 600L419 542L286 636Z"),
    ('õ', 569, "M284 -10Q212 -10 153 23Q94 56 60 114Q26 172 26 242Q26 314 60 370Q94 426 153 460Q212 494 284 494Q358 494 416 460Q475 427 509 370Q543 314 543 242Q543 172 509 114Q475 56 416 23Q358 -10 284 -10ZM284 112Q321 112 350 128Q378 145 393 175Q409 204 409 242Q409 280 393 309Q377 338 349 354Q321 371 284 371Q248 371 220 354Q192 338 176 309Q160 280 160 242Q160 204 176 175Q192 145 220 128Q248 112 284 112ZM358 545Q325 545 302 557Q278 568 259 580Q239 591 216 591Q192 591 176 582Q161 572 147 554L81 620Q110 658 140 678Q171 698 212 698Q245 698 268 686Q291 675 311 664Q331 652 354 652Q379 652 394 661Q410 670 423 689L489 624Q460 586 429 566Q398 545 358 545Z"),
    ('ö', 569, "M284 -10Q212 -10 153 23Q94 56 60 114Q26 172 26 242Q26 314 60 370Q94 426 153 460Q212 494 284 494Q358 494 416 460Q475 427 509 370Q543 314 543 242Q543 172 509 114Q475 56 416 23Q358 -10 284 -10ZM284 112Q321 112 350 128Q378 145 393 175Q409 204 409 242Q409 280 393 309Q377 338 349 354Q321 371 284 371Q248 371 220 354Q192 338 176 309Q160 280 160 242Q160 204 176 175Q192 145 220 128Q248 112 284 112ZM178 553Q146 553 125 575Q104 596 104 628Q104 660 125 681Q146 703 178 703Q210 703 231 681Q251 660 251 628Q251 596 231 575Q210 553 178 553ZM392 553Q361 553 340 575Q319 596 319 628Q319 660 340 681Q361 703 392 703Q425 703 446 681Q466 660 466 628Q466 596 446 575Q425 553 392 553Z"),
    ('ø', 569, "M87 -29L15 43L70 98Q65 106 60 114Q26 172 26 243Q26 314 60 370Q94 427 153 460Q212 494 284 494Q358 494 416 460Q421 457 426 454L484 512L556 440L500 384Q505 378 509 370Q543 314 543 243Q543 172 509 114Q475 57 416 24Q358 -10 284 -10Q212 -10 153 23Q148 26 144 28ZM161 189L340 368Q315 379 284 379Q246 379 216 362Q186 344 170 314Q153 283 153 242Q153 213 161 189ZM284 104Q323 104 353 122Q383 139 400 170Q416 202 416 242Q416 270 408 293L230 114Q255 104 284 104Z"),
    ('ù', 528, "M264 -10Q200 -10 151 17Q101 44 73 92Q45 140 45 203L45 483L177 483L177 206Q177 176 187 155Q197 133 217 122Q237 110 264 110Q305 110 328 136Q350 161 350 206L350 483L482 483L482 203Q482 139 454 91Q426 43 377 16Q328 -10 264 -10ZM311 540L133 656L218 758L361 602Z"),
    ('ú', 528, "M264 -10Q200 -10 151 17Q101 44 73 92Q45 140 45 203L45 483L177 483L177 206Q177 176 187 155Q197 133 217 122Q237 110 264 110Q305 110 328 136Q350 161 350 206L350 483L482 483L482 203Q482 139 454 91Q426 43 377 16Q328 -10 264 -10ZM200 545L150 606L294 762L378 661Z"),
    ('û', 528, "M264 -10Q200 -10 151 17Q101 44 73 92Q45 140 45 203L45 483L177 483L177 206Q177 176 187 155Q197 133 217 122Q237 110 264 110Q305 110 328 136Q350 161 350 206L350 483L482 483L482 203Q482 139 454 91Q426 43 377 16Q328 -10 264 -10ZM130 542L80 600L221 750L307 750L448 600L398 542L265 636Z"),
    ('ü', 528, "M264 -10Q200 -10 151 17Q101 44 73 92Q45 140 45 203L45 483L177 483L177 206Q177 176 187 155Q197 133 217 122Q237 110 264 110Q305 110 328 136Q350 161 350 206L350 483L482 483L482 203Q482 139 454 91Q426 43 377 16Q328 -10 264 -10ZM157 553Q125 553 104 575Q83 596 83 628Q83 660 104 681Q125 703 157 703Q190 703 210 681Q231 660 231 628Q231 596 210 575Q190 553 157 553ZM372 553Q340 553 319 575Q298 596 298 628Q298 660 319 681Q340 703 372 703Q405 703 425 681Q446 660 446 628Q446 596 425 575Q405 553 372 553Z"),
    ('ý', 526, "M76 -202L191 41L8 483L150 483L260 176L375 483L518 483L303 -4L215 -202ZM198 545L148 606L292 762L376 661Z"),
    ('þ', 588, "M326 -10Q274 -10 232 11Q207 24 188 42L188 -202L58 -202L58 723L189 723L189 440Q208 458 232 471Q274 493 326 493Q393 493 446 460Q499 427 530 370Q560 313 560 241Q560 170 530 113Q499 56 446 23Q393 -10 326 -10ZM303 111Q339 111 366 128Q394 144 410 174Q426 203 426 242Q426 280 410 310Q395 339 367 356Q339 372 304 372Q268 372 240 356Q212 339 196 310Q181 280 181 242Q181 203 196 174Q212 144 240 128Q267 111 303 111Z"),
    ('ÿ', 526, "M76 -202L191 41L8 483L150 483L260 176L375 483L518 483L303 -4L215 -202ZM156 553Q124 553 103 575Q82 596 82 628Q82 660 103 681Q124 703 156 703Q188 703 209 681Q229 660 229 628Q229 596 209 575Q188 553 156 553ZM370 553Q339 553 318 575Q297 596 297 628Q297 660 318 681Q339 703 370 703Q403 703 424 681Q444 660 444 628Q444 596 424 575Q403 553 370 553Z"),
    ('Œ', 1155, "M399 -11Q323 -11 257 17Q191 45 142 94Q92 144 64 210Q36 277 36 353Q36 429 64 494Q91 560 140 610Q190 659 256 686Q321 714 397 714Q474 714 534 687Q586 662 624 621L624 703L1108 703L1108 583L760 583L760 417L1079 417L1079 301L760 301L760 120L1113 120L1113 0L624 0L624 82Q586 41 535 17Q475 -11 399 -11ZM399 116Q467 116 517 146Q567 176 596 229Q624 282 624 353Q624 422 596 475Q567 528 516 558Q466 588 400 588Q333 588 282 558Q232 529 204 476Q175 423 175 353Q175 300 192 256Q208 212 238 181Q267 150 308 133Q350 116 399 116Z"),
    ('œ', 932, "M285 -10Q212 -10 154 24Q95 57 60 114Q26 172 26 243Q26 314 60 370Q94 427 153 460Q212 494 284 494Q358 494 416 460Q453 440 480 410Q506 440 542 461Q600 494 671 494Q741 494 794 462Q848 431 878 376Q909 322 909 253Q909 240 908 226Q906 213 902 196L549 195Q553 180 560 167Q576 135 607 118Q638 100 679 100Q716 100 746 112Q776 125 798 150L875 73Q840 32 790 11Q739 -10 680 -10Q604 -10 545 23Q507 43 480 74Q453 44 417 23Q358 -10 285 -10ZM284 112Q321 112 350 128Q378 145 394 174Q409 204 409 242Q409 280 393 309Q377 338 349 354Q321 371 284 371Q248 371 220 354Q192 338 176 309Q160 280 160 242Q160 204 176 174Q192 145 220 128Q248 112 284 112ZM549 293L783 293Q779 311 772 325Q759 354 734 370Q708 385 671 385Q632 385 603 368Q574 350 559 319Q553 307 549 293Z"),
    ('–', 561, "M58 200L58 310L503 310L503 200Z"),
    ('—', 864, "M58 202L58 308L800 308L800 202Z"),
    ('‘', 256, "M211 696L150 582Q168 577 183 562Q205 540 205 507Q205 472 181 446Q157 421 122 421Q88 421 63 446Q38 471 38 507Q38 521 44 540Q50 560 66 590L143 732Z"),
    ('’', 257, "M46 439L107 552Q89 557 73 572Q52 594 52 627Q52 663 76 688Q100 713 135 713Q169 713 194 688Q219 663 219 627Q219 613 213 594Q207 574 191 544L114 402Z"),
    ('“', 471, "M211 696L150 582Q168 577 183 562Q205 540 205 507Q205 472 181 446Q157 421 122 421Q88 421 63 446Q38 471 38 507Q38 521 44 540Q50 560 66 590L143 732ZM426 696L365 582Q383 577 398 562Q420 540 420 507Q420 472 396 446Q371 421 336 421Q303 421 278 446Q253 471 253 507Q253 521 259 540Q265 560 281 590L358 732Z"),
    ('”', 471, "M46 439L107 552Q89 557 73 572Q52 594 52 627Q52 663 76 688Q100 713 135 713Q169 713 194 688Q219 663 219 627Q219 613 213 594Q207 574 191 544L114 402ZM261 439L321 552Q304 557 288 572Q266 594 266 627Q266 663 290 688Q315 713 350 713Q383 713 408 688Q433 663 433 627Q433 613 428 594Q422 574 406 544L328 402Z"),
    ('„', 494, "M58 -118L118 -5Q100 0 84 15Q64 37 64 70Q64 106 88 131Q112 156 146 156Q180 156 206 131Q230 106 230 70Q230 56 224 36Q218 17 202 -13L126 -155ZM272 -118L332 -5Q316 0 300 15Q278 37 278 70Q278 106 302 131Q326 156 362 156Q394 156 420 131Q444 106 444 70Q444 56 439 36Q434 17 418 -13L340 -155Z"),
    ('•', 346, "M173 255Q140 255 114 270Q88 285 74 311Q59 338 59 369Q59 400 74 426Q88 452 114 467Q140 483 173 483Q206 483 232 467Q257 452 272 426Q286 400 286 369Q286 338 272 311Q257 285 232 270Q206 255 173 255Z"),
    ('…', 805, "M402 -10Q367 -10 344 14Q320 38 320 72Q320 108 344 132Q367 156 402 156Q438 156 461 132Q484 108 484 72Q484 38 461 14Q438 -10 402 -10ZM658 -10Q622 -10 599 14Q576 38 576 72Q576 108 599 132Q622 156 658 156Q693 156 716 132Q739 108 739 72Q739 38 716 14Q693 -10 658 -10ZM148 -10Q112 -10 89 14Q66 38 66 72Q66 108 89 132Q112 156 148 156Q183 156 206 132Q229 108 229 72Q229 38 206 14Q183 -10 148 -10Z"),
    ('€', 717, "M427 -10Q350 -10 286 18Q222 45 175 94Q128 144 102 210Q100 215 98 221L10 221L10 313L78 313Q77 332 77 352Q77 370 78 388L10 388L10 481L97 481Q99 487 102 494Q127 560 174 609Q221 658 285 686Q349 714 426 714Q506 714 566 686Q627 659 676 611L584 519Q555 553 516 571Q476 589 422 589Q360 589 313 560Q267 531 242 481L491 481L464 388L216 388Q214 370 214 352Q214 332 216 313L452 313L426 221L243 221Q269 172 314 144Q362 114 428 114Q480 114 520 132Q559 151 588 185L680 93Q631 44 569 17Q507 -10 427 -10Z"),
];
