//! What the sound costs: how long each kind of card works on it, and which
//! blocks and which stretches of blocks took longest, with what they were
//! spent on. It is worked out while somebody asks for it (`cost on`): a look
//! at the clock before and after each node, and nothing at all otherwise.
//!
//! The thread that makes the sound writes into room made before
//! ([`Costs::fit`]) and takes no memory.

use oj_core::Program;
use std::collections::HashMap;
use std::time::{Duration, Instant};

/// How many of the longest blocks and stretches are kept, and how many
/// groups each names.
const KEPT: usize = 6;
const NAMED: usize = 5;

/// The nodes of one kind in the cards of one kind.
#[derive(Clone)]
struct Group {
    card: String,
    kind: String,
    nodes: usize,
    spent: Duration,
    /// The longest one node of it took over one block.
    longest: Duration,
    /// What it took of the block and of the stretch being made.
    block: Duration,
    stretch: Duration,
}

/// A block, or a stretch of them, that took long.
#[derive(Clone, Copy, Default)]
struct Long {
    took: Duration,
    /// How long the thread itself was at work in that time, where the
    /// system says it: the rest was other programs, or waiting.
    ran: Option<Duration>,
    /// How long what was made of it lasts.
    lasts: Duration,
    /// When it was over, since the start.
    at: Duration,
    /// The groups most of it went to, by their place in the list.
    on: [(usize, Duration); NAMED],
}

/// A block or a stretch being made: since when, what the thread had run by
/// then, and how long what is made lasts.
#[derive(Clone)]
struct Under {
    since: Instant,
    ran: Option<Duration>,
    lasts: Duration,
}

impl Under {
    fn now() -> Under {
        Under {
            since: Instant::now(),
            ran: crate::wasm::spent(),
            lasts: Duration::ZERO,
        }
    }
}

/// What the sound cost since [`Costs::new`].
#[derive(Clone)]
pub struct Costs {
    began: Instant,
    groups: Vec<Group>,
    /// The group of each node of the program that runs.
    of: Vec<usize>,
    blocks: u64,
    lasts: Duration,
    spent: Duration,
    /// Blocks that took longer than they last.
    over: u64,
    block: Option<Under>,
    stretch: Option<Under>,
    longest: [Long; KEPT],
    stretches: [Long; KEPT],
}

impl Costs {
    /// Begin, with `program` as what plays: `cards` is the kind of
    /// each node of the patch, by its id.
    pub fn new(program: &Program, cards: &HashMap<&str, &str>) -> Costs {
        let mut costs = Costs {
            began: Instant::now(),
            groups: Vec::new(),
            of: Vec::new(),
            blocks: 0,
            lasts: Duration::ZERO,
            spent: Duration::ZERO,
            over: 0,
            block: None,
            stretch: None,
            longest: Default::default(),
            stretches: Default::default(),
        };
        costs.fit(program, cards);
        costs
    }

    /// Another program plays from here on.
    pub fn fit(&mut self, program: &Program, cards: &HashMap<&str, &str>) {
        self.groups.iter_mut().for_each(|group| group.nodes = 0);
        self.of.clear();
        self.of.resize(program.nodes.len(), 0);
        for step in program.all_steps() {
            let node = &program.nodes[step.node as usize];
            let kind = &program.kinds[step.kind as usize];
            // A node of a kind made of a patch is `<card>/<node inside>`.
            let own = node.split('/').next().unwrap_or(node);
            let card = cards.get(own).copied().unwrap_or(kind);
            let same = |group: &Group| group.card == card && group.kind == *kind;
            let at = self.groups.iter().position(same).unwrap_or_else(|| {
                self.groups.push(Group {
                    card: card.to_string(),
                    kind: kind.clone(),
                    nodes: 0,
                    spent: Duration::ZERO,
                    longest: Duration::ZERO,
                    block: Duration::ZERO,
                    stretch: Duration::ZERO,
                });
                self.groups.len() - 1
            });
            self.groups[at].nodes += 1;
            self.of[step.node as usize] = at;
        }
    }

    /// A node worked from `since` until now.
    pub fn worked(&mut self, node: u32, since: Instant) {
        self.worked_duration(node, since.elapsed());
    }

    /// Record a pre-measured duration `took` for `node` (used by parallel waves).
    pub fn worked_duration(&mut self, node: u32, took: Duration) {
        // Between two blocks, or with no card, nothing waits for it.
        let (Some(_), Some(&at)) = (&self.block, self.of.get(node as usize)) else {
            return;
        };
        let group = &mut self.groups[at];
        group.spent += took;
        group.longest = group.longest.max(took);
        group.block += took;
        group.stretch += took;
    }

    /// A block is about to be made.
    pub fn begin(&mut self) {
        if self.stretch.is_none() {
            self.groups
                .iter_mut()
                .for_each(|g| g.stretch = Duration::ZERO);
            self.stretch = Some(Under::now());
        }
        self.groups
            .iter_mut()
            .for_each(|g| g.block = Duration::ZERO);
        self.block = Some(Under::now());
    }

    /// The block is made: `frames` at `rate`.
    pub fn end(&mut self, frames: usize, rate: u32) {
        let Some(mut block) = self.block.take() else {
            return;
        };
        block.lasts = Duration::from_secs_f64(frames as f64 / f64::from(rate));
        if let Some(stretch) = &mut self.stretch {
            stretch.lasts += block.lasts;
        }
        let took = keep(&mut self.longest, &self.groups, self.began, &block, |g| {
            g.block
        });
        self.blocks += 1;
        self.lasts += block.lasts;
        self.spent += took;
        self.over += u64::from(took > block.lasts);
    }

    /// There is no room for another block: the thread waits.
    pub fn rest(&mut self) {
        if let Some(stretch) = self.stretch.take() {
            keep(
                &mut self.stretches,
                &self.groups,
                self.began,
                &stretch,
                |g| g.stretch,
            );
        }
    }

    /// What it came to, for whoever asked: the whole, the kinds from the
    /// most to the least, the longest blocks and the longest stretches.
    pub fn lines(&self) -> Vec<String> {
        let sound = self.lasts.as_secs_f64().max(f64::MIN_POSITIVE);
        let share = |spent: Duration| 100.0 * spent.as_secs_f64() / sound;
        let ms = |time: Duration| time.as_secs_f64() * 1e3;
        let nodes = self.groups.iter().map(|group| group.spent).sum();
        let mut lines = vec![format!(
            "cost seconds={:.1} blocks={} share={:.1}% nodes={:.1}% over={}",
            self.began.elapsed().as_secs_f64(),
            self.blocks,
            share(self.spent),
            share(nodes),
            self.over,
        )];
        let mut groups: Vec<_> = self.groups.iter().collect();
        groups.sort_by_key(|group| std::cmp::Reverse(group.spent));
        lines.extend(groups.iter().map(|group| {
            format!(
                "cost of {} nodes={} share={:.2}% longest_ms={:.3}",
                named(group),
                group.nodes,
                share(group.spent),
                ms(group.longest),
            )
        }));
        for (what, kept) in [("block", &self.longest), ("stretch", &self.stretches)] {
            for long in kept.iter().filter(|long| !long.lasts.is_zero()) {
                let on = long.on.iter().filter(|(_, took)| !took.is_zero());
                let on: Vec<_> = on
                    .map(|(at, took)| format!("{}={:.2}", named(&self.groups[*at]), ms(*took)))
                    .collect();
                lines.push(format!(
                    "cost {what} ms={:.2}{} sound_ms={:.2} at={:.1} on {}",
                    ms(long.took),
                    (long.ran).map_or(String::new(), |ran| format!(" ran_ms={:.2}", ms(ran))),
                    ms(long.lasts),
                    long.at.as_secs_f64(),
                    on.join(" "),
                ));
            }
        }
        lines
    }
}

/// `instrument.strings/audio.multisample`, or `audio.mix` for one that is
/// no card made of others.
fn named(group: &Group) -> String {
    match group.card == group.kind {
        true => group.kind.clone(),
        false => format!("{}/{}", group.card, group.kind),
    }
}

/// Put `under` among the longest when it is one of them; `part` is what a
/// group took of it. Returns how long it took.
fn keep(
    kept: &mut [Long; KEPT],
    groups: &[Group],
    began: Instant,
    under: &Under,
    part: impl Fn(&Group) -> Duration,
) -> Duration {
    let took = under.since.elapsed();
    let Some(place) = kept.iter().position(|long| long.took < took) else {
        return took;
    };
    let mut on = [(0, Duration::ZERO); NAMED];
    for (at, group) in groups.iter().enumerate() {
        let mut next = (at, part(group));
        for held in &mut on {
            if next.1 > held.1 {
                std::mem::swap(held, &mut next);
            }
        }
    }
    kept[place..].rotate_right(1);
    kept[place] = Long {
        took,
        ran: crate::wasm::spent()
            .zip(under.ran)
            .map(|(now, then)| now.saturating_sub(then)),
        lasts: under.lasts,
        at: began.elapsed(),
        on,
    };
    took
}
