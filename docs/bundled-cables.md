# Bundled cables on the core

The old app had a bundle wire: a keyboard's rows left through one panel port
and arrived as one thick cable that an instrument grew inputs for
(in code since removed). The core keeps its rules: one
wire per input, fixed ports, no wire that carries many. So on the core a
bundle is **only a way the page shows and edits ordinary wires**. Nothing of it
is saved; the patch holds single wires, and any page, agent or file that adds
them gets the same cable.

**What is a cable.** At one level of the canvas, every wire from node A to
node B is one cable (`src/core/cables.ts`, `cablesOf`). One wire is drawn as
before. Two or more are drawn as one thicker rope (`CableBundle` in oj-ui) with
their count on it in a small pill, splitting into short strands at each end so
every strand still meets its own socket. The dials of a card are the exception: wires to them
go in with the rope, at its first socket. Pointing at it, or choosing it, fans
it out into its single wires, each of which can be chosen on its own.

**Two cables in one input.** Sounds and notes add up, and so do the
wheels and the pedals of two controllers on one instrument. The input still has one
wire: an `audio.mix`, a `note.mix` or, for wheels and pedals, a `ctl.add` stands between it and the sources
(`src/core/joins.ts`), and is no card. Every such node with both inputs wired
and one reader is hidden, whoever made it, and each source is drawn as a cable
of its own to the real socket; the cable's id is the input its wire ends in
(`mix.a`). Taking one out takes the node out too, in the same step, and leaves
the other as it was. An effect wired into an input takes the place of a sound
it hears itself, so putting an echo between a drum and the speaker is two
cables, and an edit that asks for the dry sound as well gets both. A track's
level moves from an output it now shares to a gain of its own.

**Editing a cable.** A click on the rope chooses all its wires; Delete deletes
them; dragging the rope to another node moves them there, and letting it go on
open paper takes them out. Where all of them end in one socket, as on a card at
rest, that socket takes the whole cable too. Each is ONE edit of
op lines (`unwire ...`, `wire ...`), asked for with `together`, so the engine
takes all or, when it refuses one, the adapter takes the others back
(`CoreSession.edit`). It is one step of undo and one guarded step for
`coreUndoGuard.ts`, as any edit of several lines.

**The bundle handle.** A kind whose outputs the old app bundled has a handle
on its card: `keys.in` its rows (`row1` to `row3`), a group its outputs
(`BUNDLES` in `cables.ts`). Dragging the handle onto a node wires every output
that has a match there, as one edit (`matchBundle`):

1. an input of the same name, free, of the same flow and type;
2. then, in order, free inputs of the same flow and type, starting from the
   input the handle was dropped on (the old app's "from the port you drop on");
   outputs not wired anywhere yet go first, so the rows dropped on three
   instruments one after another give row 1, row 2, row 3.

An output with no match stays unwired; the cable's count says how many went.
A node with no match at all takes nothing and nothing is asked for.

**Panels that keep one empty slot.** Inside a group the Inputs and Outputs
panels already keep one empty slot that becomes a port when a cable lands on
it and goes when its last lead goes (`coreGroups.ts`). On the group's card
from outside this cannot be done with today's requests: a port of a kind made
of a patch must lead inside (`oj-core` `kind.rs`, "every port leads inside"),
and a cable dropped from outside names nothing inside to lead to. It is left
out.

**When the connection drops half way.** The engine has no all-or-nothing
request for patch ops. If the door goes away between two lines of a bundle
edit, the lines the engine said it took stay, as one step of undo, and the
rest is not asked for: the cable shows the wires that are there.

**Cost.** Cables are worked out once per change of the wires shown (one pass,
a map by source and target), never per frame; a level with no rope draws
exactly the cables it drew before.
