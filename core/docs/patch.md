# A patch

```
node lfo    ctl.lfo        rate=0.5
node sweep  ctl.scale      low=200 high=2400
node osc    audio.saw      freq=110 level=0.4
node lp     audio.lowpass
node out    audio.out

wire lfo.value   -> sweep.value
wire sweep.value -> lp.cutoff
wire osc.audio   -> lp.audio
wire lp.audio    -> out.audio
```

Every line is an op. The same seven ops edit a patch and are the file format:

| Op | Meaning |
|---|---|
| `node <id> <kind> [port=value ...]` | add a node |
| `del <id>` | remove a node and its wires |
| `wire <a.out> -> <b.in>` | connect an output to an input (one wire per input) |
| `unwire <b.in>` | disconnect an input |
| `set <a.in> <value>` | give a value input a constant |
| `unset <a.in>` | return it to the kind's default |
| `kind <id> <kind>` | give a node another kind, in its place: it keeps its id, and the constants and wires of the ports the new kind has with the same flow and type; the rest is dropped |

A `kind` op is one line in the file. What it drops follows from the kinds, so it is not written; it is said, though: a served patch tells everyone `op kind f audio.gain` and then an `op unset` or `op unwire` for each thing dropped, so that a client that does not know the kinds stays right, and `oj op` prints `dropped: <op>` lines. Its undo is `kind <id> <old kind>` first, then a `set` or `wire` for each thing dropped. A patch read without its kinds (by a program that has none) keeps everything a `kind` op would drop.

A parameter is a value input. Wire something into it and it is modulated; leave it unwired and it holds its constant. There is no separate parameter system.

A constant is written by its type: a number as `0.5`, a colour as `red,green,blue` or `red,green,blue,alpha` with no spaces (`1,0.5,0`), and a text in double quotes (`prompt="a red fox"`). Inside the quotes, `\"` is a quote, `\\` a backslash and `\n` a new line. Bytes kept outside the patch, such as a sample, are named by their hash: `sample=blob:<hash>:kick.wav` (see [Stored bytes](kinds.md#stored-bytes-blob-constants)).

`oj op <patch> <op>` applies one op, appends it to the file only if the patch still compiles, and prints the op that undoes it:

```
$ oj op song.oj set lp.cutoff 800
applied: set lp.cutoff 800
undo:    unset lp.cutoff
$ oj op song.oj set osc.freq 99999
node 'osc': freq=99999 is outside 20..20000
the op was refused and the file is unchanged
```

`oj fmt <patch>` rewrites the file as the shortest op list that builds the same patch. It drops comments.

## Merging two copies

Two people, or a person and an agent, can edit copies of one patch apart and merge them afterwards. Nobody's copy is the main one.

```bash
oj merge song.oj                 # start the log song.oj.log, or bring it up to date
# give someone song.oj and song.oj.log; both of you edit
oj merge song.oj theirs/song.oj  # take in what they did
```

The patch file stays clean text. Beside it, `song.oj.log` holds the same edits as stamped ops: each op with the time it was made, a counter and the name of the computer that made it, such as `1796295857447.0@p3fa91c07 ... set osc.freq 330`. Editing by hand, `oj op` and an engine that nobody asked to sync leave the log alone; the next `oj merge` sees what the file holds that the log does not and stamps it with the time the file was last written.

The rules of a merge depend on the ops alone, never on the order they arrive in, so everyone who has seen the same ops holds the same patch and the same log:

- **A node that is added wins over a deletion that had not seen it.** A `del` removes the additions of that node its author knew. A node of the same id added elsewhere at the same time survives.
- **On one input the later op wins.** An input has a slot for its wire and a slot for its constant, and in each the op with the latest stamp counts: of two `set` on `osc.freq`, the later one is the value on both sides.
- **An op on a deleted node is kept and does nothing.** It does not come back to life on a new node that takes the same id.
- **A swapped node keeps what fits its new kind.** A `kind` op is about the node it was made on, and the latest one counts. Whatever the order, a constant or wire made on that node at the same time elsewhere stays when the new kind has its port alike, and is dropped when it does not: a `set lp.cutoff 800` made while someone else made `lp` a gain is not in the merged patch. A text editor's change of a node's kind becomes a `kind` op, not a deletion and a new node.

A merge always gives a patch, but it may not compile: two wires that are each fine can close a loop. `oj merge` then writes the patch, prints the problems and exits non-zero, and one op or a hand edit mends it. The changes a merge makes are put on the end of the patch file as ops, so comments stay where they are.

- `oj merge` refuses a copy whose log is behind its file: run `oj merge <that patch>` where it is edited first, so its edits are stamped by the computer that made them.
- A patch that never had a log is merged as new work: its nodes and values are added, and what was deleted in it is not deleted here.
- A `blob:` constant merges like any value: of two `set` on one input, the later wins. The bytes the merged patch names come along: `oj merge` copies those this copy lacks from `theirs/song.oj.blobs`, each checked, and says `took` for each.
- The name a computer signs with is made up on first use and kept in `~/.config/openjammer/peer`; `OJ_PEER` overrides it. A served patch signs with that name and a short hash of where its file lies, so that two engines of one user never give two edits the same stamp. It says nothing about the person or the computer.
- A write that a later write to the same input replaces is dropped from the log, so the log stays about as long as the patch plus what was deleted. Delete the log when no copy is left to merge.
- A library that embeds `oj-core` uses `Doc`, `Clock` and `Stamped` directly: `Doc::stamp` an op made here, `Doc::merge` an op from anywhere, `Doc::patch` for the result (`Doc::patch_with` with the kinds, so that a swap keeps only what fits).

## Merging while both run

Two served copies of a patch merge as the edits are made:

```bash
oj serve song.oj &                    # yours
oj serve theirs/song.oj &             # a copy that left with its log
oj link song.oj theirs/song.oj        # until one of the engines ends
```

`oj link` is small: it says `sync` to both engines and hands each `stamped` line of one to the other as `merge`. Anything that carries lines can do the same, which is how an engine and a page merge live: the page's module answers its edits with the same `stamped` lines (see [In the browser](browser.md)), and takes the engine's with `merge`.

- An engine that was asked to `sync` keeps `song.oj.log` itself from then on. It stamps every edit made there as it is made: an op from a client, and the file saved in an editor.
- An edit from elsewhere always goes into the log, so both sides end with the same patch. When the result does not compile, the engine says the problems, keeps running the patch as it last compiled, and takes any op that applies until it compiles again. `check` says so in the meantime.
- An engine passes an edit it merged on to its other clients that sync, so several engines and pages linked in a row or a ring end up the same.
- `oj link` reaches engines through their socket files, on this computer. To link with another computer, bring its socket here over a connection you trust (`ssh -L ./theirs/song.oj.sock:/path/there/song.oj.sock`, with a copy of the patch at `theirs/song.oj`). The engine has no door to the network of its own.
- Start from copies that share a log. Two copies that were each given a log apart count as different work, and their nodes are added to each other.
- **Stored bytes come along.** When an engine says `missing blob:<hash>`, in the answer to `sync` or after a merge, `oj link` asks the other engine to `fetch` it and hands the `blob` lines it answers to the one that lacks it. An engine takes only bytes its patch names and lacks, in pieces that fit a line, at most 256 MiB, and keeps them only when they are the bytes their hash names. This is the same in every trust mode: the hash pins the bytes as tightly as a pin pins a kind, and the kinds that read them are held to their pins as usual. A page at the WebSocket door may say `missing`, `fetch` and `blob` like any client, and gives what it fetched to its own module with `blob <hash>` (see [In the browser](browser.md)).
- The layout beside the patch goes the same way: the engines say `layout stamped <line>` and take `layout merge <line>`, and `oj link` passes these too. A change made to the layout file by another program (`oj op`, `oj layout`, an editor) is passed on with the next layout edit made through the engine.

## Linking two pages across computers

Two people on two computers can each run their own engine on their own copy of a patch and link the pages instead of the engines. In the canvas, open the people menu, then **Across computers**: one person presses **Invite** and sends the invitation (a line of text) any way they like; the other presses **Join**, pastes it, and sends back the answer; the first pastes the answer and presses **Link**. The pages then talk over a WebRTC data channel. No server carries the edits and the engine's door stays on its own computer.

- **What travels.** Only these lines cross, and each page reads every one it is given into its parts and writes it again before its engine sees it: stamped edits of the patch (`stamped` out, `merge` in), stamped edits of the layout (`layout stamped` out, `layout merge` in), who is here (`here`, shown as remote in the people list and beside their pointer), and stored bytes the other engine said are `missing` (`blob`). Every other line is dropped and counted, whatever it says: the other person cannot stop the engine, mute it, change its devices, scan, pin, freeze, save to a file, or reach any other client. When they say a blob is `missing`, this page fetches it from its engine and sends it, as `oj link` does; the engine serves only blobs its patch names. What this side takes from them, edits and samples, is saved on this computer as any edit is: in the patch, its log and beside it. Notes played stay on each computer, as with `oj link`.
- **Undo.** A merged edit reaches every page on that engine as an `op` from elsewhere, so undo will not take back a change the other person made on top of yours.
- **Limits.** An edit at most 64 KiB after the word `stamped` (or `layout stamped`), a presence line at most 1 KiB, a message at most 160 KiB, and at most 4096 stamps in each list of stamps an edit carries (a `wire` carries two). After the first history, edits from the other side at 200 a second with bursts up to 2000; more are dropped and counted. Blob bytes come in pieces of at most 96 KiB, only for a hash this side's engine said is missing, in order, and at most 256 MiB in a session, as the engine allows. A sample is asked for at most three times: again when nothing came after 30 seconds (their copy may lack it too), or when this engine refused the bytes. An edit this engine refuses is counted and shown, and not sent again; linking anew sends both histories again. An edit of yours the link cannot carry (a line separator in a text, say) is counted and shown as not sent. An edit whose stamp was already seen with other text is dropped.
- **Kinds the patch does not pin are held back.** With **Hold back kinds this patch does not pin** on (the default; the setting is kept in the browser as `openjammer:core-remote`), an edit from the other computer that adds a node of a kind, or changes a node's kind, to one that is not shipped with Openjammer and not pinned by this patch waits. That covers plugins, project kinds and groups: each would run code here that you did not choose. The page shows how many edits wait and a **Let <kind> through** button for each kind, which merges them in order. Until then the two copies differ. Layout edits are never held. The engine's `kinds` answer says `"shipped":true` for a kind it ships and `"pinned":true` for one the patch pins, which is what the page reads.
- **Same patch only.** When both sides have stamped edits and none of them in common, the pages refuse to link and say so: start from copies that share a log, as with `oj link`.
- **Finding each other.** Both pages ask Google's public STUN server (`stun.l.google.com`) for their address, and each person sees the other's IP address. There is no relay (TURN): two computers that cannot reach each other directly, such as behind some company networks, do not link.
- **Leaving and losing the link.** **Leave** ends it for both; a closed channel shows **Lost** on the other page. To link again, make a fresh invitation.

## Where things are: the layout

A patch says what is connected, not where it is drawn. Positions, sizes and drawings live in a second file beside it, `song.oj.layout`, written in the same six ops. The engine never runs it, and a patch without one works: a canvas lays it out itself.

```
node osc place x=0 y=0
node lp place x=240 y=0 colour=1,0.6,0.1
node note draw.text x=40 y=-60 text="the bass"
node hint draw.arrow from="note" to="osc"
```

```bash
oj layout song.oj                          # a place for every node that has none
oj op song.oj.layout set lp.y 200          # edit it like a patch
oj tell song.oj layout set lp.y 200        # or through the engine, which tells every client
```

| Kind | What it is | Inputs |
|---|---|---|
| `place` | where the patch node of the same id is drawn | `x`, `y`, `z`, `w`, `h` (0 lets the canvas choose), `colour`, `folded`, `key` (the number key, 2 to 9, that switches a `keys.in` on in the React canvas; 0 for none), `rows` (the rows of the computer's keyboard that sound on a `keys.in`, `13` for the first and the third; 0 for a piano over all of them), `text` (a name the canvas shows for the node, such as a group's) |
| `draw.rect` | a box, to frame a group | `x`, `y`, `z`, `w`, `h`, `colour`, `fill`, `line`, `round`, `text` |
| `draw.text` | a note | `x`, `y`, `z`, `w`, `text`, `size`, `colour` |
| `draw.arrow` | an arrow from `x`,`y` to `x2`,`y2`; `from` and `to` name items its ends follow | `x`, `y`, `z`, `x2`, `y2`, `from`, `to`, `colour`, `line`, `text` |
| `draw.ink` | a freehand line: `points` is `x,y` pairs with spaces between, from its `x`,`y` | `x`, `y`, `z`, `points`, `colour`, `line` |

- One unit is one pixel at a zoom of one. `x` grows to the right, `y` downwards. Every item also takes `z`: items are drawn from the lowest `z` up, and items with the same `z` in the order of their ids. The order of the file means nothing, as in a patch, so a merge keeps what is on top.
- `oj check song.oj` checks the layout too: an unknown kind, a value out of range or a wire in a layout is a problem. A place whose node is gone is only noted, and `oj layout` removes it.
- `oj layout` puts new nodes in columns from left to right along the wires, below what already stands in a column, and never moves a place that exists.
- An id is used once in a layout, so a drawing with the id of a node leaves that node without a place: `oj check` notes it and `oj layout` refuses until the drawing has another id.
- Every writer of a patch or a layout (`oj op`, `oj layout`, `oj merge`, the engine) waits for its turn at the file, so ops made at the same moment from several programs all arrive. An op is checked after it is applied, so an op can mend a layout that is wrong.
- Through the engine, `layout <op>` is answered like an op and said to every client as `layout <op>`; `layout` alone lists the file as `at <op>` lines. The engine keeps no layout in memory: the file is the layout, so an edit by hand is there at the next request.
- `oj merge` merges the layout beside a patch with it, by the same rules and with a log of its own (`song.oj.layout.log`).

## Freezing a patch

`oj freeze song.oj` keeps the kinds the patch uses beside it, built, in `song.oj.frozen`, and pins the patch to them. From then on:

- The patch plays with no compiler on the computer: a frozen kind runs from its built module, `kind.wasm`, which lies beside its source.
- The patch keeps playing the same while its kinds are edited further. Kinds are found in `<patch>.frozen` before anywhere else.
- A module that is swapped afterwards does not run: the pin of a frozen kind is the hash of its manifest, its source and its module.

Give someone the patch, its `.pins` file, its `.frozen` folder and its `.blobs` folder, and it plays there as it does here, in every trust mode. `oj freeze` copies into `song.oj.blobs` the stored bytes the patch and its kinds name that lie only in the shared folder or among the [shipped sounds](#shipped-sounds), and notes those that are nowhere. A frozen module is still sandboxed: it imports nothing and is held to its time and memory like any other kind. Only a folder whose name ends in `.frozen` may hold built modules; a `kind.wasm` in any other kinds folder is ignored.

```sh
oj freeze song.oj      # build, keep and pin; again after an edit, to take the edit in
oj thaw song.oj        # remove song.oj.frozen: the kinds as they are edited run again
oj pin song.oj         # after a thaw, pin what is there now
```

`oj freeze` takes each kind from where it is edited, not from the freeze before. A kind that is nowhere else any more is kept from the freeze before, and the output says `kept`. A kind run by a worker is a program of the computer it runs on and is not frozen. A locked computer neither freezes nor thaws. The file `interface` in the folder says which interface between host and kind the modules were built for; a later `oj` that changed it does not use them and asks you to freeze again.

**Why frozen kinds are not native code.** Measured on one x86-64 computer, optimised builds, the same source in the sandbox and as native code: `audio.lowpass` takes 188 ns for a block of 64 frames in the sandbox and 240 ns native, so nothing is gained for audio. `picture.plasma` takes 119 ms for a picture of 1024 by 1024 in the sandbox and 55 ms native, so heavy picture arithmetic gains about two times. Native code inside the engine would need unsafe code there, and a kind could then crash or take over the engine. That is not worth two times on picture kinds, which run as jobs whose results are kept.
