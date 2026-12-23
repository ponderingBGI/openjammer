# keys.in

Notes that a client plays: the canvas from the computer's keyboard or from a MIDI device in the browser, an agent, or `oj tell`. The host provides this kind; it has no `kind.rs`.

A client sends `note <node> on <key> [<velocity>]`, `note <node> off <key>`, `note <node> bend <amount>`, `note <node> cc <controller> <value>` or `note <node> midi <bytes>` to the engine. The note is due one latency after it arrived, or at the frame `at=<frame>` asks for, and is given on that exact frame when its block has room for it. A note whose frame has already been played, or one of more notes than a block holds, is given at the start of a later block. Playing is not editing: nothing is written to the patch file.

- `channel` 0 takes every MIDI channel; 1 to 16 takes that one only. A note sent without `channel=` is on channel 1.
- `notes` gives each note-on and note-off. A key that is down when the page that played it is closed, or when `note <node> off all` is sent, is let go.
- `bend` is the pitch bend, -1 to 1. `wheel` is the modulation wheel (controller 1), `sustain` the pedal (controller 64) as 0 or 1, and `control` the controller that `cc` names, each 0 to 1. Controllers 120 and 123 let every key of their channel go.
- `row1`, `row2` and `row3` give the notes of one row of the computer's keyboard each, so each row can play an instrument of its own, as the old app's keyboard did. A note sent with `row=<1 to 3>` (`note keys on 60 row=1`) is given on that row's output as well as on `notes`; a note without one only on `notes`. A key comes up on the rows it went down on: a note-off needs no `row=` (one with a `row=` lets go of that row's key only; `notes` hears that key-up once no other row, and no note without a row, holds the key), and `off all`, controllers 120 and 123 and a page that closes let every row's keys go. A row output that nothing reads costs nothing.
- The pedal is `sustain`: the React canvas (the app's) sends controller 64 while a keyboard that is played as rows is on and Space is down, and while its Space key is held on the card; a device's sustain pedal does the same.
- The React canvas plays rows when some are chosen on the card or a row output of the node is wired, and only those sound: `Q` to `P` are row 1 from C5, `A` to `L` row 2 from C4 and `Z` to `/` row 3 from C3, a semitone a key, and `-` and `=` move all three by an octave. The numbers are then no notes, so each picks its keyboard mode. Otherwise it plays the tracker layout (`core/README.md`, Playing); the plain canvas of `oj canvas` always does, and has no pedal key. The card shows the row sockets once a row is wired, and while a wire from an input is dragged; played as rows its piano is the three rows of keys and Space.
- An old project's keyboard is imported with its `Row 1` to `Row 3` wires on `row1` to `row3` and its `Pedal` on `sustain`. A row that started on another octave than the canvas plays it from moves its instrument's `transpose` by as much; rows that met in one input take `notes`, since an input takes one wire.
- A served patch only: a render gets no notes.

```
node keys  keys.in
node synth audio.poly
node out   audio.out
wire keys.notes   -> synth.notes
wire keys.bend    -> synth.bend
wire keys.sustain -> synth.sustain
wire synth.audio  -> out.audio
```

Two rows on two instruments, and the pedal on both:

```
node keys keys.in
node bass audio.voice family=7
node lead audio.voice family=12
node mix  audio.mix
node out  audio.out
wire keys.row3    -> bass.notes
wire keys.row1    -> lead.notes
wire keys.sustain -> bass.pedal
wire keys.sustain -> lead.pedal
wire bass.audio   -> mix.a
wire lead.audio   -> mix.b
wire mix.audio    -> out.audio
```
