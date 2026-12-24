# Groups

## A kind made of a patch

A kind can be a patch instead of source: a few nodes that are used as one. Its folder holds `patch.oj` in place of `kind.rs`, and every port in `kind.oj` ends in where it leads inside.

```text
kind audio.sweep
in  audio  stream                                    -> lp.audio
in  rate   value default=0.5 min=0.001 max=100 unit=Hz -> lfo.rate
out audio  stream                                    <- lp.audio
```

- An input leads to one or more inputs inside (`-> first.by second.by`), and an output comes from one output inside (`<- lp.audio`). Both ends carry the same flow and type.
- A number, colour or text input states its `default=`. The inputs it leads to are set to that, or to what the node using the kind sets, and a wire into the port reaches all of them. The range in the manifest holds what a patch may `set`; a wired value is held to the range of the port inside.
- Before anything is scheduled, a node of such a kind is replaced by the nodes inside it, so it costs nothing while running. Inside the node `wah` the node `lp` is `wah/lp`: that is the name in `oj check --clocks` and in a failure report.
- The nodes inside may be of kinds made of a patch themselves, as deep as you like. A kind may not contain itself.
- Such a kind has no `clock`, `limit`, `needs` or `worker` line and no `fail=`: the nodes inside have their own.

- A kind with no ports at all is made of a patch when its folder holds a `patch.oj` and no `kind.rs`: a group that takes nothing in and gives nothing out, such as a synth with its own `audio.out`.

`audio.sweep` is the shipped one and `examples/sweep.oj` uses it twice.

## Groups: making one from nodes

A served patch makes such a kind out of nodes it has, and back (see [The engine as a service](service.md)):

```bash
oj tell song.oj group group.1 voice osc lp     # osc and lp go inside the kind group.1; the node voice of it takes their place
oj tell song.oj inside group.1 set lp.cutoff 900
oj tell song.oj ungroup voice                  # osc and lp come out again
```

- **Where it lives.** The kind is a folder in `kinds/` beside the patch, as any kind of a project is, named after its id: `kinds/group.1/` with `kind.oj`, `patch.oj`, a `README.md` that says where it came from, and `patch.oj.layout`. The id is the client's to choose; it has a dot, and a kind of that id must not be there yet. The canvas of the app names them `group.1`, `group.2` and so on.
- **What goes inside.** The nodes named, their values, and the wires among them. Each wire that crossed the edge becomes a port: a wire into a node inside an input that leads to that input (`in cutoff value default=800 min=20 max=20000 unit=Hz -> lp.cutoff`), with the input's own value, or else its kind's default, as the port's default; one output wired into several inputs that differ in nothing but their name (the same range, the same value behind the wire) makes one input that leads to them all; a wire out of a node inside an output that comes from that output, one port for each output however many wires left it. A port is named after the port inside, or `<node>_<port>` when two would have the same name. The node of the new kind takes the crossing wires. No nodes named is an empty group: a kind with no ports and an empty patch, to put nodes into. A `timeline.track` is refused: it plays the song's track of its own name, which it would lose inside. The canvas leaves it outside, wired to the group.
- **Where things stand.** The places of the nodes go into the layout inside, as they were, and the new node is put where the member nearest the top left stood (the least `x + y`), so it does not land on a node outside that stood in the corner of the members' bounds.
- **One edit.** The patch's ops and the layout's are answered together, as the `undo` lines that put the nodes, their wires and their places back (the layout's as `undo layout <op>`). The kind's folder is left when the group is undone, so the same group asked for again, as a redo does, finds the kind as it was and takes it; a kind of that id that holds something else is refused.
- **Inside.** `inside <kind>` reads the patch a kind is made of and `inside <kind> layout` its places; `inside <kind> <op>` changes it, and `inside <kind> in|out <port line>` and `inside <kind> remove in|out <name>` change its ports. Only a kind of the project (in `kinds/` beside the patch, not frozen) is changed, and only when neither `kinds/` nor the kind's folder is a link to somewhere else; a shipped or shared kind can be read. A change is made when the patch inside still compiles on its own and the patch that runs compiles with it; it changes every node of that kind, and is answered with `undo inside <kind> ...` lines.
- **Ungrouping.** `ungroup <node>` puts the nodes inside back into the patch, each under its own name, or `<node>_<name>` when that is taken. An input's wire goes to every input inside it led to, and so does its value, or its default when it had none; a wire from an output comes from the output inside. The places inside are moved so that the node nearest the top left inside stands where the node stood, and the rest as they stood from it. The kind stays.
- **Pins.** A kind the engine wrote is pinned again by it as it writes it, when the patch pins that kind or the trust mode is cautious (see [Trust: pinning kinds](trust.md#trust-pinning-kinds)). A locked computer refuses to group or to change a kind inside.
- **Merging.** The patch's ops are stamped and merged like any edit, but the folder of the kind is not in the log: a copy that merges a group needs the kind's folder, as for any kind of a project.

`oj kinds` lists every kind with its ports, ranges and where it was found; `oj kinds --json` prints the same for programs. Name a patch (`oj kinds song.oj`) to include the kinds in the `kinds/` folder beside it.
