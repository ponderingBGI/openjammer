# keys.in

Notes that a client plays: the canvas from the computer's keyboard or from a MIDI device in the browser, an agent, or `oj tell`. The host provides this kind; it has no `kind.rs`.

A client sends `note <node> on <key> [<velocity>]`, `note <node> off <key>`, `note <node> bend <amount>`, `note <node> cc <controller> <value>` or `note <node> midi <bytes>` to the engine. The note is due one latency after it arrived, or at the frame `at=<frame>` asks for, and is given on that exact frame when its block has room for it. A note whose frame has already been played, or one of more notes than a block holds, is given at the start of a later block. Playing is not editing: nothing is written to the patch file.

- `channel` 0 takes every MIDI channel; 1 to 16 takes that one only. A note sent without `channel=` is on channel 1.
- `notes` gives each note-on and note-off. A key that is down when the page that played it is closed, or when `note <node> off all` is sent, is let go.
- `bend` is the pitch bend, -1 to 1. `wheel` is the modulation wheel (controller 1), `sustain` the pedal (controller 64) as 0 or 1, and `control` the controller that `cc` names, each 0 to 1. Controllers 120 and 123 let every key of their channel go.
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
