//! Whatever order ops arrive in, and however often, every peer ends with the
//! same patch and the same log.

use oj_core::{Clock, Doc, Op, Stamped};

/// A small repeatable source of numbers, so a failure can be run again.
struct Dice(u64);

impl Dice {
    fn roll(&mut self, sides: usize) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 % sides as u64) as usize
    }
}

struct Peer {
    doc: Doc,
    clock: Clock,
    /// How far this peer has read in what was sent.
    read: usize,
}

const NODES: [&str; 5] = ["a", "b", "c", "d", "e"];
const KINDS: [&str; 3] = ["k.one", "k.two", "k.three"];
const PORTS: [&str; 3] = ["x", "y", "z"];

/// An op a person might make on the patch as this peer sees it, or now and
/// then one the patch would refuse: a doc takes those too.
fn some_op(dice: &mut Dice) -> Op {
    let node = NODES[dice.roll(NODES.len())];
    let other = NODES[dice.roll(NODES.len())];
    let port = PORTS[dice.roll(PORTS.len())];
    let line = match dice.roll(10) {
        0 | 1 => format!(
            "node {node} {} {port}={}",
            KINDS[dice.roll(KINDS.len())],
            dice.roll(9)
        ),
        2 => format!("del {node}"),
        3 | 4 => format!("wire {other}.out -> {node}.{port}"),
        5 => format!("unwire {node}.{port}"),
        6..=8 => format!("set {node}.{port} {}", dice.roll(99)),
        _ => format!("unset {node}.{port}"),
    };
    Op::parse(&line).unwrap().unwrap()
}

fn log(doc: &Doc) -> Vec<String> {
    doc.ops().map(ToString::to_string).collect()
}

#[test]
fn any_order_of_delivery_gives_the_same_patch() {
    for seed in 1..=60u64 {
        let mut dice = Dice(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15));
        let mut peers: Vec<Peer> = ["anna", "ben", "cy"]
            .iter()
            .map(|name| Peer {
                doc: Doc::new(),
                clock: Clock::new(name).unwrap(),
                read: 0,
            })
            .collect();
        let mut sent: Vec<Stamped> = Vec::new();

        // Three peers edit at once and now and then catch up on each other.
        for step in 0..120u64 {
            let p = dice.roll(peers.len());
            if dice.roll(4) == 0 {
                let peer = &mut peers[p];
                for s in &sent[peer.read..] {
                    peer.clock.see(&s.stamp);
                    peer.doc.merge(s.clone());
                }
                peer.read = sent.len();
            } else {
                let peer = &mut peers[p];
                // Wall clocks that disagree by more than the edits are apart.
                let now = 1_000 + step + (p as u64) * 17 - dice.roll(30) as u64;
                let stamped = peer.doc.stamp(&some_op(&mut dice), peer.clock.tick(now));
                peer.doc.merge(stamped.clone());
                sent.push(stamped);
            }
        }

        // Everyone gets everything, each in an order of their own, with some
        // ops twice.
        let mut ends: Vec<Doc> = Vec::new();
        for peer in &mut peers {
            let mut post: Vec<&Stamped> = sent.iter().chain(sent.iter().step_by(3)).collect();
            for i in (1..post.len()).rev() {
                post.swap(i, dice.roll(i + 1));
            }
            for s in post {
                peer.doc.merge(s.clone());
            }
            ends.push(peer.doc.clone());
        }
        // And someone who was never there reads it all backwards.
        let mut late = Doc::new();
        for s in sent.iter().rev() {
            late.merge(s.clone());
        }
        ends.push(late);

        let patch = ends[0].patch();
        for end in &ends {
            assert_eq!(end.patch(), patch, "seed {seed}");
            assert_eq!(log(end), log(&ends[0]), "seed {seed}");
        }

        // The merged patch is one a patch file can hold: its ops apply in
        // order to an empty patch and give it back.
        let text: Vec<String> = patch.ops().iter().map(ToString::to_string).collect();
        let read = oj_core::Patch::parse(&text.join("\n"))
            .unwrap_or_else(|e| panic!("seed {seed}: {e:?}\n{}", text.join("\n")));
        assert_eq!(oj_core::diff(&read, &patch), [], "seed {seed}");

        // The log read from its text is the same doc.
        let again = Doc::parse(&log(&ends[0]).join("\n")).unwrap();
        assert_eq!(again.patch(), patch, "seed {seed}");
    }
}
