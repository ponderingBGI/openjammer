//! What `midi.out` nodes say to synthesizers and drum machines. The page
//! opens the outputs of the computer and sends it, each message with the
//! sound of its frame ([`Stage::sent`]).

use super::{Half, Program, Stage};
use std::io::Write;

/// The kind that plays them.
pub const KIND: &str = "midi.out";

#[derive(Default)]
pub struct Machines {
    pub outbox: oj_notes::out::Outbox,
    /// What was said last, as the page reads it.
    lines: Vec<u8>,
}

impl Stage {
    /// The outputs of the computer, by the names of their ports.
    pub fn machines<'a>(&mut self, names: impl Iterator<Item = &'a str>) {
        self.machines.outbox.names = (0..).zip(names.map(String::from)).collect();
    }

    /// The nodes of the program that runs from now on. A render plays no
    /// machine, and pictures have none.
    pub(super) fn prepare_machines(&mut self, program: &Program) {
        let quiet = self.pasts.unheard || self.half == Half::Pictures;
        let nodes = (program.steps.iter())
            .filter(|step| !quiet && program.kinds[step.kind as usize] == KIND)
            .map(|step| program.nodes[step.node as usize].as_str());
        self.machines.outbox.prepare(nodes);
    }

    /// What was said since this was last asked, in order: a line `<frame>
    /// <bytes in hex> <port>` for each message, with the frame of the block
    /// that just ran.
    pub fn sent(&mut self) -> &[u8] {
        let Machines { outbox, lines } = &mut self.machines;
        lines.clear();
        if outbox.speaks() {
            for said in outbox.said().drain(..) {
                // Writing into a `Vec` does not fail.
                let _ = write!(lines, "{} ", said.frame);
                for byte in said.message() {
                    let _ = write!(lines, "{byte:02x}");
                }
                let _ = writeln!(lines, " {}", said.to);
            }
        }
        lines
    }
}
