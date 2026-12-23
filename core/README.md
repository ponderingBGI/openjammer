# Openjammer core

The engine of Openjammer. A patch is a text file of nodes and wires. Each node runs a kind, which is a small plugin compiled to WebAssembly and run in a sandbox. The `oj` command checks, edits and renders patches.

The design and the reasons for it: [Openjammer core: a new foundation](https://claude.ai/artifact/San2eThqRe9Wp85W38j5me).

## Try it

You need Rust with the `wasm32-unknown-unknown` target (the repo's `rust-toolchain.toml` installs both). `oj` builds kinds with the `rustc` on the path, or the one `OJ_RUSTC` names (see [In the desktop app](#in-the-desktop-app)).

```bash
cd core
cargo build --release
./target/release/oj check  examples/wobble.oj
./target/release/oj render examples/wobble.oj --seconds 4 --out wobble.wav
./target/release/oj bench 1000
```

The first run compiles each kind once (about 0.1 s each) and caches the result. Edit a `kind.rs` and only that kind is rebuilt on the next run. An installed app runs the shipped kinds from modules built ahead of time instead and needs no compiler (see [Kinds built ahead of time](#kinds-built-ahead-of-time)).

## A patch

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

A constant is written by its type: a number as `0.5`, a colour as `red,green,blue` or `red,green,blue,alpha` with no spaces (`1,0.5,0`), and a text in double quotes (`prompt="a red fox"`). Inside the quotes, `\"` is a quote, `\\` a backslash and `\n` a new line. Bytes kept outside the patch, such as a sample, are named by their hash: `sample=blob:<hash>:kick.wav` (see [Stored bytes](#stored-bytes-blob-constants)).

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

## A kind

A kind is a folder named after its id with three files. All three are required, except that a written kind (`made.*`, see [Written kinds](#written-kinds)) may leave out `README.md`. A kind may be written in `kind.sig` in place of `kind.rs` (see [A kind written in kind.sig](#a-kind-written-in-kindsig)).

```
kinds/audio.lowpass/
  kind.oj      the ports
  kind.rs      the code
  README.md    what it does, what to watch for, one example patch
```

`kind.oj`:

```
kind audio.lowpass
in  audio  stream
in  cutoff value default=1000 min=20 max=20000 unit=Hz
out audio  stream
```

`kind.rs`:

```rust
/// The filter's last output sample.
pub struct State {
    last: f32,
}

pub fn process(state: &mut State, p: &Ports) {
    let w = 6.2831855 * p.value(IN_CUTOFF) / p.sample_rate;
    let k = w / (1.0 + w);
    for (out, sample) in p.output(OUT_AUDIO).iter_mut().zip(p.input(IN_AUDIO)) {
        state.last += k * (sample - state.last);
        *out = state.last;
    }
}
```

`oj` generates the `IN_*` and `OUT_*` constants from `kind.oj` and supplies `Ports` (`oj/src/kind_prelude.rs`). `State` starts as all zero bytes and is one per node.

### A kind written in kind.sig

In place of `kind.rs`, a folder may hold `kind.sig`: a program in a small signal language that `oj` compiles itself, in its own process, straight to the kind's module (`oj/src/sig.rs`). It needs no Rust compiler, so it builds on any computer that has `oj`. A folder with both is refused. Its `README.md` is welcome but not needed: the desktop app writes a written kind as `kind.oj` and `kind.sig` alone. Its id starts with `made.` (`kinds/made.wobble/`), so that a kind someone wrote never takes the place of a shipped one, and it is a **written kind**: it runs only once this version of it is allowed (see [Written kinds](#written-kinds)). A `kind.rs` whose id starts with `made.` is a written kind too.

```
# kinds/made.lp/kind.sig: audio.lowpass, written
audio = onepole(audio, cutoff)
```

The program runs once for every sample. Each line is `let <name> = <expression>` or `<output> = <expression>`, or one of the lines of [loops and tables](#loops-and-tables) (`;` also ends a line, `#` starts a comment, and inside brackets an expression may go on over lines). An expression reads:

- the ports of `kind.oj`: a mono `stream` or a `number` input is its value now; a `trigger` input is 1 on the frame of a trigger and 0 otherwise; a `note` input is read with `key(n)`, `gate(n)` and `vel(n)`, the last note played and whether it is held (one voice: the gate closes when that key stops on the channel it was played on). An input and an output of the same name (`in audio`, `out audio`) is the input when read and the output when set;
- the names bound above it, numbers, `sr` (the sample rate), `pi` and `tau`, and a table's place `t[i]`;
- `+ - * /`, `%` (the remainder, with the sign of `a`: exact while `a / b` is below 2^29; past that, and for `a % 0`, it is 0), `< > <= >= == !=` (1 or 0) and `-x`;
- maths: `min(a, b)`, `max(a, b)`, `clamp(x, lo, hi)`, `abs`, `floor`, `sqrt`, `select(c, a, b)` (`a` where `c > 0`, else `b`; both are worked out), `tanh`, `exp` (within about 3e-7 of the true value from -87 to 88.72; below that it is `exp(-87)`, about 1.6e-38, and above it the largest number, about 3.4e38), `sin` and `cos` (radians, within about 0.1%), `mtof(key)` (440 Hz at key 69);
- stateful calls, each with a state of its own: `phasor(hz)` (0 to 1), `sine(hz)` (as `audio.sine`), `noise()` or `noise(seed)` (-1 to 1), `onepole(x, hz)` (as `audio.lowpass`), `smooth(x, seconds)`, `biquad(x, b0, b1, b2, a1, a2)`, `lowpass(x, hz, q)`, `highpass(x, hz, q)`, `bandpass(x, hz, q)`, `delay(x, seconds)` or `delay(x, seconds, longest)` (`seconds` is held to 0 to `longest`, 1 second unless `longest`, a number, says otherwise), `env(gate, attack, release)` (straight up while `gate > 0`, straight down after, 0 to 1), and `prev(name)`, the value `name` had at the sample before, 0 at first: a name may be read with `prev` above its line, and in its own line, for feedback.

Every output is set once. A number output gives what it was at the block's last sample; before time starts, when the engine runs every node once for no frames, it gives what it would be at a first sample, and nothing moves on (a table is read as it is: what a `once` block writes is not kept from that run). There is no recursion, no loop whose count is decided as it plays, no functions of your own, no event, text, picture, colour or bytes ports, one channel per stream, and no `limit`, `clock`, `needs`, `sends`, `costs` or `converts` line. A program holds at most 64 KiB of text, does at most 6000 steps for each sample (a count made when it is compiled, about the WebAssembly instructions it runs, each pass of a loop counted; on a shared 4-core cloud machine, programs at that cap took a median of 0.03 to 0.09 ms for a block of 128 frames at 48 kHz, 1 to 3% of the block's 2.67 ms, and a test holds them under half of it), nests at most 200 deep (the height of each expression's tree, brackets, chains of `+` or `*` and unary minus together), holds at most 10 seconds of delay line in all, sized for 192 kHz, and keeps to the caps of [loops and tables](#loops-and-tables). Each refusal names its line and column: `kind.sig line 3, column 12: there is no 'cutof': it is not a port of kind.oj, nor bound above`. The module is cached, pinned, frozen and built for a page as a `kind.rs` module is, and runs in the same sandbox: it imports nothing, and its block reads and writes its ports and its state and nothing else.

#### Loops and tables

Beside `let` and the outputs, a program has these lines:

- `const N = 64`: a number known when the program is compiled, from numbers, other consts, `pi`, `tau`, `+ - * / %`, comparisons and `min max floor abs`. It is worked out as the same expression is at a sample (a `%` past its limit is 0 here too), and must come out as a finite number. It reads as its number anywhere, and it is what sizes a table and bounds a loop (and may give `delay` its `longest` and `noise` its seed).
- `var s = 0`: a name that is set again below its line with `s = ...`, or added to with `s += ...`, inside loops too. It starts again from its line at every sample: what lasts from one sample to the next goes in a table, or through `prev`.
- `let t = table(N)`: `N` numbers the node keeps, all 0 at first; `N` is a number or a const from 1, and the tables of a kind hold at most 262,144 numbers together (1 MiB). `t[i]` reads the place `i`, `t[i] = x` sets it and `t[i] += x` adds to it. The index is rounded down and wrapped into the table: `t[-1]` is the last place, `t[N]` the first again, an index that is not a number is the first place, and one below -2^31 is held at -2^31, one above 2^31 - 1 at 2^31 - 1, before it is wrapped, so no read or write ever leaves the table. A value that is not a number is kept as 0, as one nearer 0 than 1e-20 (of either sign).
- `for i in A..B { ... }`: runs the lines inside for `i` = A, A + 1, up to B - 1 (none when B is A). A and B are whole numbers known when the program is compiled (numbers or consts, as `0..N + 1`), B not below A. `i` is read, as a number, and never set. The `{` is on the line of the `for`; the lines inside are `let`, `var`, setting a var, setting a table's place and other loops, and what they bind is gone after the `}`.
- `once { ... }`: runs at the node's first sample only, where it stands in the program, to fill a table (a wavetable, a filter's taps); the same lines as a loop. It runs again each time an edit puts a program in place, the program it had before too, on the tables the node kept; never twice for one program in place.

Inside a loop or a `once` block there are no stateful calls (each keeps one state for the place it is written, so `sine` inside a loop is refused: keep what a loop remembers in a table) and no output is set (add up in a var and set the output after the loop). Tables, consts and `once` blocks stand at the top of the program; loops and `once` blocks nest at most 8 deep. `let`, `var`, `const`, `for`, `in`, `once`, `pi`, `tau` and `sr` are words of the language: no port of `kind.oj` and no name in the program is called one of them.

Every sample still takes a time known when the program is compiled. The 6000 steps of a sample count each pass of each loop: a loop costs its body's steps times its passes. The loops of a sample run at most 4096 passes together, a loop inside another running all its passes for each pass of the outer one: a check on the bounds alone, made at the `for` before its body is looked at, so that a loop far too long is refused with its count (a pass costs about ten steps of its own, so the steps end any program before 600 passes of an empty loop; 4096 is the bound a reader checks by hand: the outer loop's passes count too, so 64 passes of a loop of 63 are 4096, and 64 by 64 is 4160, refused). The `once` blocks take at most 500,000 steps and 65,536 passes together, run once. Measured on a shared 4-core cloud machine, programs at these caps (a convolution of 151 taps, 126 partials, a loop of `tanh` over a table) took a median of 0.04 to 0.16 ms for a block of 64 frames at 48 kHz over four runs, 3 to 12% of the block's 1.33 ms and at most 3% of the 5 ms one run of a written kind may take; the first block of a node whose `once` block is at its cap took 0.15 to 0.28 ms, at most 6% of the 5 ms (a test holds a block under half its time and a first block under half the 5 ms). Refusals name the line and column as any other: `kind.sig line 2, column 13: a loop's bound is known when the program is compiled, from numbers and consts, and 'n' is not`, `... the loops of a kind.sig run at most 4096 passes for a sample, ... and with this one they run 4224`, `... 'x' is not a table, so it has no places to read or set with [ ]: make one with let x = table(N)`.

Four programs that loops and tables make possible (each compiled, allowed and rendered by `oj/tests/written.rs`):

```
# kinds/made.partials/kind.sig (kind.oj: in freq value default=220 min=20 max=2000 unit=Hz, in level value default=0.5 min=0 max=1, out audio stream)
# a saw from 32 partials of one phase, none above 0.45 of the sample rate
const PARTIALS = 32
let p = phasor(freq)
var sum = 0
for k in 1..PARTIALS + 1 {
  sum += select(k * freq < 0.45 * sr, sin(tau * p * k) / k, 0)
}
audio = sum * level * 0.5
```

```
# kinds/made.taps/kind.sig (kind.oj: in audio stream, in spacing value default=0.1 min=0.001 max=0.25 unit=s, in decay value default=0.6 min=0 max=0.95, out audio stream fail=bypass)
# four echoes, spacing seconds apart, each decay times the one before;
# the ring holds the longest (4 x 0.25 s) at rates below 262144 Hz
const N = 262144
const TAPS = 4
let ring = table(N)
let w = (prev(w) + 1) % N
ring[w] = audio
var wet = 0
var gain = 1
for k in 1..TAPS + 1 {
  gain = gain * decay
  wet += ring[w - floor(k * spacing * sr)] * gain
}
audio = audio + wet
```

```
# kinds/made.wavetable/kind.sig (kind.oj: in freq value default=220 min=20 max=2000 unit=Hz, in level value default=0.5 min=0 max=1, out audio stream)
# one cycle of three partials, put in a table once and read at freq
const N = 512
let wave = table(N)
once {
  for i in 0..N {
    let t = tau * i / N
    wave[i] = sin(t) + 0.5 * sin(2 * t) + 0.25 * sin(3 * t)
  }
}
let at = phasor(freq) * N
let k = floor(at)
let a = wave[k]
audio = (a + (at - k) * (wave[k + 1] - a)) * level * 0.5
```

```
# kinds/made.fir/kind.sig (kind.oj: in audio stream, out audio stream fail=bypass)
# a 64-tap lowpass at 0.05 of the sample rate: a windowed sinc, made once
const TAPS = 64
const CUT = 0.05
let h = table(TAPS)
let x = table(TAPS)
once {
  for i in 0..TAPS {
    let n = i - (TAPS - 1) / 2
    let window = 0.5 - 0.5 * cos(tau * (i + 0.5) / TAPS)
    h[i] = window * sin(tau * CUT * n) / (pi * n)
  }
}
let w = (prev(w) + 1) % TAPS
x[w] = audio
var y = 0
for k in 0..TAPS {
  y += h[k] * x[w - k]
}
audio = y
```

### Ports: flow and type

A port line is `in|out <name> <flow> [<type>] [key=value ...]`.

| Flow | What moves | Types |
|---|---|---|
| `stream` | one sample per frame | `audio` (the default) |
| `value` | one thing per block; the latest wins | `number` (the default), `colour`, `text`, `picture`, `bytes`, or a name of your own with a dot in it |
| `event` | things that happen on an exact frame of the block | `note`, `trigger` (name one) |

A wire joins two ports of the same flow and the same type. Anything else needs a converter kind between them, and `oj check` says so.

An input may follow a node the patch has one of without a wire: `in click event trigger from=ctl.transport.click` reads the `click` output of the patch's one `ctl.transport` whenever the patch neither wires nor sets that input. The compiler puts the wire in; the patch file does not hold it. With no node of that kind the input is as an unwired one, and with two or more it must be wired to the one it follows, which `oj check` says. The nodes inside kinds made of a patch count among them, however deep they are, and the kind followed may itself be made of a patch, also at any depth: the wire then goes to the output inside that its port leads from. Inside a kind made of a patch, an input that the kind lets out (`in ... -> node.port`) is the patch around it to wire or set; which node it follows is asked only when that patch does neither. This is how every metronome and looper of a patch follows its transport (see [The transport](#the-transport)); the core knows nothing of what the node it follows is.

### Colour and text

A `colour` is four numbers: red, green, blue and alpha in linear light, where 1 is full. A kind reads one with `p.colour(port)` and writes one with `p.set_colour(port, [r, g, b, a])`. `colour.hsv`, `colour.mix` and `colour.split` are the shipped kinds.

A `text` can be any length. A kind reads one with `p.text(port)` and writes one with `p.set_text(port, text)` or `p.write(port, format_args!("{} dB", level))`. An output a kind does not write in a block keeps its text. Wiring a text hands on a pointer, never a copy, and the same text written again does not count as a change. `text.join` and `text.number` are the shipped kinds, and the host kind `ctl.print` shows a text each time it changes.

`examples/label.oj` shows a sweep as a colour and as a line of text.

### Pictures and bytes

A `picture` is one frame of pixels: 8-bit sRGB with straight alpha, four bytes a pixel, rows from the top. A video is a picture that changes. A kind reads one with `p.picture(port)`, which gives `width`, `height` and `pixels`, and makes one with `p.new_picture(port, width, height)`, which returns the pixels to fill. `srgb_byte(linear)` and `linear_light(byte)` convert between a pixel's bytes and the linear light a `colour` uses. The engine refuses a picture whose size does not match its pixels.

`picture.fill`, `picture.blend` and `picture.average` make, combine and read a frame. The host kind `picture.file` gives the picture a PNG or JPEG file holds: the file is a blob kept beside the patch, as a sample is, turned upright as its EXIF data says, and made smaller to fit 4096 a side when it is larger (`oj/host/picture.file/README.md`). `picture.average` is the bridge to everything else: its `brightness` and `colour` outputs let a picture drive a sound or a lamp with one wire. The host kind `picture.out` shows a picture, and `oj render --pictures DIR` writes the last one each such node read as `DIR/<node>.png`. `examples/wash.oj` fades between two pictures and lets a tone follow the brightness.

Two sandbox jobs help when working with references. [`picture.sheet`](kinds/picture.sheet/README.md) places up to four views in one row, keeping their proportions and never enlarging a photo. [`picture.same`](kinds/picture.same/README.md) compares decoded pixels. Check `valid` first, then `same` for an exact copy. Its separate `similarity` score is a hint for reviewing near copies. Neither job contacts a service.

[`picture.crop`](kinds/picture.crop/README.md) and [`picture.mask`](kinds/picture.mask/README.md) take the same rectangle in parts of the picture, measured from the top left. [`picture.resize`](kinds/picture.resize/README.md) takes a size in pixels. Leave one side at zero to keep the proportions. [`examples/sheet.oj`](examples/sheet.oj) puts two crops side by side and shows a soft mask for the first one.

`bytes` is anything else, read with `p.bytes(port)` and made with `p.new_bytes(port, len)`. A patch sets a `bytes` input to stored bytes with a `blob:` constant. A type name with a dot in it, such as `model.weights`, is a type of your own: the core hands it on untouched and a wire joins it only to a port of the same name. That is how a handle from another system passes through a patch.

A LoRA travels as `model.lora`. To use one you kept, give the safetensors file as a `blob:` to [`lora.read`](kinds/lora.read/README.md) and wire its `lora` output to a `model.lora` input. Its `said` tells you the base, rank, trigger and licence it found, or why it could not read the file.

`dataset.images` is one such type. Its bytes are an uncompressed POSIX ustar archive. The first pair is `0001.png` and `0001.txt`, the next is `0002.png` and `0002.txt`, and so on, all at the top level. Each picture is an 8-bit RGBA PNG. Its text file holds just its caption in UTF-8 and a newline. A set fits in one blob, at most 256 MiB including the headers and padding.

Text, pictures and bytes are **blobs**: they never change once made, a wire hands on a pointer, and the same bytes written again do not count as a change. A kind that makes a blob has value ports only, because blobs are made off the audio clock (see below). A kind with a stream or an event port may take blobs in: `audio.sample` reads a sample where it lies.

### Stored bytes: blob constants

Some things a patch needs are not a number, a colour or a text: a sample, a recorded loop, a plugin's saved state, a key map, a soundfont. A patch names such bytes by their SHA-256 and never holds them:

```
node kick audio.sample sample=blob:e64574dc2c2eb8c2c4ef6d42daae2751d37c9d46055a51ebb98cdf836b316d0c:kick.wav
```

- The constant is `blob:` and the 64 small hex digits of the hash, and after another colon a name for people, which may be left out. It fits a `bytes` input. Two constants with the same hash name the same bytes, whatever their names.
- The bytes lie beside the patch in `song.oj.blobs/`, one file each, named by its hash. A folder that many patches share is looked in after it: `OJ_BLOBS`, or `~/.local/share/openjammer/blobs` (an empty `OJ_BLOBS` means none). A stored file may be up to 1 GiB locally. Sending it over a link is limited to 256 MiB. A file is checked against its name each time it is read, so a damaged or swapped file is never given to a kind.
- Last come the sounds that ship with Openjammer (see [Shipped sounds](#shipped-sounds)).
- **A patch loads before its bytes.** When the bytes a constant names are not there, or are damaged, the input is empty, as an unwired one is, and the rest runs. `oj render` says so in a note, and a served patch says `missing blob:<hash>...` once to its clients. When the bytes come, the input holds them from the next run of its node on. A job made from such an input, directly or through the nodes before it, is not asked while the bytes are missing (it could cost, and would run from the rest alone): it waits, and runs once they come (see [Jobs](#jobs)).
- **Read beside the engine.** A served patch reads a file of more than 1 MiB that an edit names, and checks it against its hash, on a thread of its own, so a large sample or photo never holds up the sound: until it is read its inputs are empty, as for bytes that are not here, and no job made from it is asked. A smaller file is read at once, so a node put in has its bytes from its first run.
- A kind reads them with `p.bytes(port)`. They are copied into the kind's memory once and stay there while an input reads them, so two nodes that play two samples do not copy them again on every block. They count against the kind's memory limit (256 MiB unless `limit memory` says otherwise) once, however many of its nodes read them. A 50 MB sample fits five times; a kind that holds a large set of samples raises its `limit memory`. The copy is made on the clock of the node that reads them, the audio clock too, when the bytes first arrive.
- A worker is given them like any other input: `in <port> bytes <length>` and the bytes.
- A kind's manifest cannot name stored bytes as a default: a patch sets them.

```bash
oj blob add song.oj kick.wav kick.sample   # keep the file in song.oj.blobs and set kick.sample to it
oj blob add song.oj kick.wav               # keep it and print the constant, for an op of your own
oj blob add song.oj kick.wav --shared      # keep it in the shared folder instead
oj blob list song.oj                       # each blob the patch or an instrument in it names: size, where it lies, who reads it
oj blob check song.oj                      # missing or damaged ones (exit 1), shared ones, unnamed files
oj blob gc song.oj                         # remove the files beside the patch that nothing names
```

`oj blob gc` keeps what the patch or its merge log names, since a merge may bring that back. What the kinds frozen beside the patch name is kept too. Nothing else removes stored bytes. A sound file a served patch rendered (see [Rendering to a file](#rendering-to-a-file)) lies in the same folder and nothing names it, so `oj blob gc` removes it: copy it out first.

`audio.recorder` makes them: a served patch keeps each take in `song.oj.blobs` as it is made and says `recorded <node> blob:<hash>:<node>.wav <seconds>`, and `oj render --takes DIR` writes them out. A take is made off the audio clock, which is why that host kind may give bytes from a node with a stream port: its manifest says `host`, which only the kinds `oj` runs itself may say.

`audio.sample` is the shipped kind that reads them: it plays a WAV of 16-bit whole numbers or 32-bit floats, mono or stereo, from its `start` to its `end` (parts of its length; the whole by default) each time a trigger arrives. `examples/kick.oj` plays a kick drum kept in `examples/kick.oj.blobs`. `audio.convolution` reads an impulse response the same way (`examples/room.oj`).

### Shipped sounds

An instrument that ships with Openjammer is a kind made of a patch, and its sound is a stored file like any other: `patch.oj` names it by its hash (`sound=blob:<hash>:grand-piano.ojs`). The files lie in [`core/sounds`](sounds/README.md), beside `core/kinds`. They are found with no one doing anything, and a project that uses the instrument never holds a copy.

- **`oj` and the desktop app** look in the shipped folder last, after the patch's own and the shared one: the folder in `OJ_SOUNDS`, else `sounds` beside the shipped `kinds`. So a sound is there from the first note of a render and of a patch as it is served. The installers and the headless download carry it beside the kinds. An instrument put into a patch that plays gets its sound as any large file does, read beside the engine.
- `oj blob list` says `shipped` of such a file, and `oj blob check` counts it as here. `oj blob gc` never looks at the folder. `oj freeze` does copy the file beside the patch: a frozen instrument stays as it is, and a later Openjammer may ship another sound in place of the one it names. Nothing else copies it. A patch given to someone with an older Openjammer that lacks the sound says it is missing.
- **A page** (`src/core/web/shippedSounds.ts`) lists the files in its index and fetches one from its own origin when its engine says the patch lacks it, never at the start. It is checked, given to the engine, and kept in a cache of the browser's (`openjammer-sounds`), so another project, a reload and a page with no network have it from the first note. While it is on its way the instrument is silent and its card says `Loading`. When the fetch fails the card says `Not loaded`, and the page tries again once the browser is online, or after half a minute. `missing` does not name it, for there is no file for the person to look for. A render in the page waits for it. A page on a computer's own engine fetches nothing: that engine has its own.
- A file in the folder that no shipped kind names, one a kind names that is not there, and one whose bytes are not its name fail `bun run build:core-bundle` and `bun run build:core-web`.

### Events

An event port carries a list of events per block, in frame order. A `trigger` means "now" and carries one number. A `note` is a MIDI 2.0 channel voice message, so a note has 16-bit velocity.

```
kind note.steps
in  step  event trigger
in  s1    value default=60 min=-1 max=127
out notes event note
```

```rust
for trigger in p.events(IN_STEP) {
    let frame = trigger.frame as usize;
    p.emit(OUT_NOTES, Event::note_on(frame, 60, 0.8));
}
```

`p.events(port)` reads an input and `p.emit(port, event)` writes an output. `Event::trigger`, `Event::note_on` and `Event::note_off` build events, `event.value()` and `event.note()` read them, and `key_hz(key)` turns a MIDI key into a frequency. A kind that plays notes walks its frames and applies each event on its own frame (`kinds/audio.pluck/kind.rs` shows how), so timing does not depend on the block size.

One output holds at most 64 events per block; `emit` returns `false` for the ones that do not fit. An event whose frame is past the end of the block is moved to the block's last frame. An event list starts every block empty, so a kind that fails emits nothing.

### Formats: channels and converters

A type can come in more than one format. Audio has a channel count and a picture a pixel format. A port says what it takes or gives with `formats=`, most wanted first; without it a stream is mono and a picture is `rgba8`.

```text
kind audio.gain
in  audio  stream formats=1,2        # takes mono or stereo
in  gain   value default=1 min=0 max=4 unit=x
in  glide  value default=0 min=0 max=1 unit=s
out audio  stream formats=as:audio   # gives what it was given
```

- Channel counts run from 1 to 64; `mono` and `stereo` may be written for 1 and 2. `formats=as:<input>` on an output means it always has the format of that input, and `formats=as:<input>,<input>` that of the one with more channels.
- You never choose a format in a patch. The receiving side says what it takes and the sending side decides: an output gives the first format in its own list that every reader takes. `oj check <patch> --formats` shows what each wire carries.
- When two ends share no format, the compiler looks for a kind that says `converts <type> <from> -> <to>` and puts it on the wire: `audio.mono` (`converts audio 2 -> 1`) and `audio.widen` (`converts audio 1 -> 2`) are shipped. The converter is a node named after the input it leads to, such as `lp/~audio`. Where no kind converts, the wire is refused and the message names both sides.
- In `kind.rs`, `p.channels(IN_AUDIO)` is the count for this run, and `p.input_channel(IN_AUDIO, 0)` and `p.output_channel(OUT_AUDIO, 1)` are single channels. `p.input` and `p.output` are the first channel, so a mono kind needs none of this.
- `audio.out` takes one or two channels. A render is stereo as soon as one `audio.out` gets a stereo stream, and a mono output is then heard on both sides.
- `audio.out` also has a fader and a meter: `volume` (0 to 4) and `mute` move its level at a steady pace, silence to full in 10 ms, so they never click, and `peak_left`, `peak_right`, `rms_left` and `rms_right` say how loud it is after them, 30 times a second (`oj/host/audio.out/README.md`).

`audio.pan` places a mono sound in stereo at equal power and turns a stereo one towards a side, `audio.gain` works on either, `audio.mix` is stereo when one of its two sounds is, and `examples/wide.oj` is a stereo patch. The effects `audio.filter`, `audio.distortion`, `audio.delay` and `audio.looper` take mono or stereo and give what they got, and `audio.reverb` takes either and gives stereo. The other shipped audio kinds are mono; a stereo stream wired into one is mixed down by `audio.mono`.

### The shipped kinds

| Kinds | What they do |
|---|---|
| `audio.sine`, `audio.saw`, `audio.pluck`, `audio.poly` | make sound; `audio.pluck` plays notes, `audio.poly` holds up to eight voices while their keys are down (see [Playing live](#playing-live)) |
| `audio.sample` | plays a WAV kept as a blob, from `start` to `end` (a crop) on each trigger (see [Stored bytes](#stored-bytes-blob-constants)) |
| `audio.sampler` | plays notes on up to eight WAV blobs spread across the keyboard: pitch from a root note, loops, an envelope, sixteen voices (the old app's Sampler) |
| `audio.soundfont` | plays notes on a SoundFont 2 blob, a preset of a bank: zones, loops, envelopes, LFOs, filter (the old app's SoundFont node) |
| `instrument.piano`, `instrument.drums` and 26 more | recorded instruments with their sounds, ready to play: a grand piano, electric pianos, guitars, basses, strings, brass, winds, mallets and a drum kit ([where the recordings come from](sounds/SOURCES.md)) |
| `audio.multisample` | plays the recorded instrument it is given: strengths, turns, pedal, loops, what is heard as a key goes up ([its format](kinds/audio.multisample/README.md)) |
| `audio.voice` | drawn instrument voices in sixteen families, played across the keyboard with no sample file: today for a synth lead or a pad, and in older songs for the rest |
| `audio.drums` | a drum kit drawn from sines, squares and noise, played by the General MIDI drum keys (36 kick, 38 snare, 42 closed hat, ...), in older songs: `instrument.drums` is the recorded one |
| `audio.string` | a plucked string (Karplus-Strong) with sixteen voices, damping and a gate (the old app's Karplus String, its pluck and bass voices) |
| `audio.looper` | records a phrase and loops it, with layers laid over it, `undo` of the last one, `stop`, `play`, `pause` and `clear`, and a mute for each layer that fades; a `beat` keeps the loop a whole number of beats long, from the patch's `ctl.transport` with no wire (`kinds/audio.looper/README.md`, `examples/layers.oj`) |
| `audio.recorder` | records a stream into a WAV kept as a blob, between a `start` and a `stop` trigger or while `gate` is open, at most `seconds` long; a host kind (`oj/host/audio.recorder/README.md`) |
| `audio.lowpass`, `audio.filter` | filter: a gentle low-pass, and a resonant low-pass, high-pass, band-pass or notch |
| `audio.distortion`, `audio.delay`, `audio.reverb` | a soft clip, an echo with feedback, a room (Freeverb) |
| `audio.convolution` | plays a sound through an impulse response kept as a blob (a room, a cabinet): uniformly partitioned FFT convolution, 256 frames late (`kinds/audio.convolution/README.md`, `examples/room.oj`) |
| `audio.gain`, `audio.mix`, `audio.pan`, `audio.mono`, `audio.widen` | level, sum, place in stereo, convert channels |
| `audio.crossfade` | from one sound to another with one knob, at equal power, as between two decks |
| `audio.vocoder` | a synth that speaks what is said into it, the robot voice |
| `audio.width`, `audio.multiply`, `audio.subtract`, `audio.limiter` | stereo width by mid and side, one sound times or minus another, a soft ceiling (the old app's Width, Multiplier, Subtract and master limiter) |
| `audio.envelope`, `audio.level`, `audio.sweep` | follow a level as a value; a number between two ends by how loud a sound is, as an ear hears it; a filter swept by an LFO (a kind made of a patch) |
| `ctl.lfo`, `ctl.cycle`, `ctl.pulse`, `note.steps`, `note.range`, `note.arp`, `note.sing`, `note.mix` | a slow wave, a wave of so many beats in time with the song (from the patch's `ctl.transport` with no wire), a steady beat of triggers, a step sequence of notes, the notes between two keys (a split keyboard), a held chord played one key after the other in time with the song, the notes of a melody that is hummed, the notes of two sources together |
| `ctl.transport` | the patch's clock of beats: play, pause, stop, seek, tempo with glides, meter, loop, count-in and tempo maps; beats and bars as triggers on their exact frames (a host kind; see [The transport](#the-transport)) |
| `audio.click` | a metronome: a click on each beat of the transport, louder and higher on the first of a bar, with no wire needed |
| `note.trigger`, `ctl.trigger` | press a button: with each note that begins, or each time a number rises past a half, such as a pedal going down |
| `ctl.scale`, `ctl.add`, `ctl.subtract`, `ctl.multiply` | maths on values: 0..1 onto a range, `a + b`, `a - b`, `a * b` |
| `colour.hsv`, `colour.mix`, `colour.split`, `note.colour` | colours, described above; a colour for each chord |
| `note.number` | a number from the last key that went down: by how high it is, or counted along the white keys to choose with |
| `text.join`, `text.number` | texts, described above |
| `picture.fill`, `picture.plasma`, `picture.average`, `picture.blend` | pictures, described above |
| `picture.pick` | one of up to six pictures, chosen by a number or by the white keys, with a fade between them |
| `picture.shape` | a circle, or a shape of 3 to 12 sides, over a picture or a colour, with a size a sound can move |
| `text.lyrics` | the line of a song's words that is sung now, by bars or by the times of a `.lrc` file, from the patch's `ctl.transport` with no wire |
| `picture.text` | words over a picture or a colour, as large as they fit, with a neon glow a sound can move |
| `picture.sheet`, `picture.same` | put references side by side, check a picture for a pixel copy |
| `picture.crop`, `picture.resize`, `picture.mask` | keep a rectangle, change the size, draw a box or ellipse as a greyscale mask |
| `lora.read` | check a safetensors file, give its LoRA and say what it was trained for |
| `picture.file` | the picture a PNG or JPEG file kept beside the patch holds, upright, at most 4096 a side; a host kind (`oj/host/picture.file/README.md`) |
| `picture.codex`, `picture.banana`, `picture.comfyui`, `picture.openai` | make a picture from a text with a model (see [Making pictures with a model](#making-pictures-with-a-model)) |
| `caption.codex` | describe a picture for training or write its alt text (see [The describer contract](#the-describer-contract)) |
| `dataset.add`, `dataset.sheet` | add one picture and its caption to a training set, see all the pictures on one sheet |
| `video.in`, `video.out` | live video: a camera or another program's picture coming in, and a picture going out to other programs; host kinds ([Live video](#live-video)) |
| `audio.out`, `audio.in`, `ctl.probe`, `ctl.print`, `picture.out`, `picture.file`, `keys.in`, `midi.in`, `ctl.transport` | host kinds, run by `oj` itself: hear, take a sound card's input, read numbers, print a text, show a picture, read a picture file, take notes played live, keep time |
| `clap.<plugin id>`, `vst3.<maker>.<name>`, `au.<maker>.<name>` | the plugins found on this computer by `oj plugins scan` (see [Plugins](#plugins)) |

`oj kinds` lists them with their ports. `examples/space.oj` uses the effects and the maths together.

### The transport

`ctl.transport` is a patch's clock of beats, for a metronome and a looper on a bare canvas and for a timeline that drives it. It is a host kind whose code is the `oj-transport` crate, so a page runs it as `oj` does; `oj/host/ctl.transport/README.md` lists every port.

```
node clock ctl.transport bpm=96 per_bar=3
node click audio.click
node out   audio.out
wire click.audio -> out.audio
```

- **Beats.** A beat is a quarter note, as BPM counts. `beat` fires on each beat of the meter (quarters in 4/4, eighths in 6/8) with its number in the bar, `bar` on each first beat with the bar's number, and `click` on each beat while it plays and while it counts in. `playing`, `counting`, `position` (beats), `bpm`, `bar_number` and `beat_number` are values, and `phase` is a stream of how far through its beat each frame is.
- **On the exact frame.** A beat falls on the frame its tempo puts it, rounded to a whole frame and worked out from the tempo it is in, never added up block by block: at 133.33 BPM the 1,334 beats of ten minutes fall where exact arithmetic puts them, whatever the block size (`oj/tests/transport.rs`).
- **Playing.** `play` plays from where it stands, after `count_in` bars of clicks; `pause` stands still; `stop` goes back to where play started, and a second `stop` to beat 0; `seek` goes to a beat on the trigger's frame. They are event inputs and `transport` requests to a served patch. `autoplay` (on by default) plays from the first block, so `oj render` plays from frame 0, the same on every run.
- **Tempo and meter.** `bpm` changes the tempo from where the playhead is, with no jump, and `ramp` makes the change glide over that many beats. `per_bar` and `unit` change the meter from the bar the playhead is in. `loop` with `loop_from` and `loop_to` brings the playhead back on the very frame it reaches the end.
- **A tempo map.** `map` takes a list of tempos (which may glide) and meters at beats, `tempo 0 120; tempo 32 140 ->; tempo 48 160; meter 0 4/4; meter 64 7/8`, with frames that can be pinned. While it is given it sets the time, and the playhead keeps its beat when it changes; a map that cannot hold that beat, because a pin puts it on a later beat's frame, waits until the playhead is on a beat it can hold, and says so. This is how a timeline drives the transport: it sets or wires `map`, plays and seeks with the event inputs or `transport` requests, and reads `position` and `phase`.
- `examples/metronome.oj` is a metronome in 3/4.
- **One per patch.** `audio.click` and `audio.looper` follow the patch's transport with no wire (`from=` above): the looper's manifest says `in beat event trigger from=ctl.transport.beat`, and a `beat` wired by hand still wins. A kind of yours can say the same. A patch with two transports wires each follower to its own.
- **On the beat as heard.** Beats, clicks and `phase` are triggers and a stream, so the engine reads them as late as the sound they meet when a path is late (a plugin, `audio.convolution`): a click mixed with a sound that came through a convolution, and a looper behind one, keep to the beat as it is heard (`oj/tests/transport.rs`, `oj/tests/looper.rs`). An input gets at most 64 events a block, though: when a late path brings more due in one block (a pin that puts many beats on few frames), the rest come late, on the first frame of the blocks that follow, as many as fit. Values such as `position` and `bpm` are not delayed, as no value is: they say where the transport was on the first frame of the block it is in, not where the sound coming out is.
- **Across an edit.** The transport's state is kept by node outside the engine, so an op that rebuilds the engine leaves the playhead where it was, on the same frame grid.

### Clocks

A clock decides when a node runs. The compiler picks each node's clock; a patch never names one.

- A node with a stream or an event port runs on the **audio clock**, once per block.
- A kind whose manifest says `clock own` makes every node of it a clock of its own, ticked by the host at the rate on its first input. Lighting universes and displays will be kinds like this. Such a kind has value ports only.
- Any other node runs on the clock of the nodes that read it. If they are on different clocks, or nothing reads it, it runs on the audio clock.
- A node with a text, picture or bytes port and no stream or event port never runs on the audio clock, because making a blob makes new memory. When the rule above would put it there, it runs on the **main clock** instead, which the host ticks 60 times a second.

Only values cross between clocks, and the reader sees the latest one. So a slow clock can follow something on the audio clock with one wire and no converter. On a clock of its own a kind's `p.frames` is the number of audio frames until its next tick, as a block's is, which keeps `p.seconds()` right. Before time starts, every node on such a clock or on the main clock runs once with `p.frames` at 0, so its values exist before anything reads them.

### Jobs

A kind whose manifest says `clock job` is a job: work that may take long and that nothing should wait for, such as making a picture.

- A job runs when its inputs change, not on every tick. Until then its outputs keep what they had.
- A job is a function of its inputs. Its `State` is cleared before every run, and it may run for up to ten minutes where another kind has a tenth of a second (`limit time` in its manifest sets another length, and `OJ_JOB_SECONDS` overrides it for every job).
- Its result is kept under a hash of the kind's files, the inputs and the sample rate. A job starts from clean outputs each time, and a result that depends on anything else (a file, a service, the time) needs an input that changes with it, such as a seed or a version text. The same request again, in this run or a later one, is answered from the kept results without running; `oj render` prints how many jobs ran and how many were answered. Results are kept in `~/.cache/openjammer/results`, or the folder in `OJ_STORE`; an empty `OJ_STORE` keeps them for one run only. A run lets go of the oldest results first to stay within 256 MiB in memory. The latest result stays even when it alone is larger.
- Every job has two more outputs than its manifest lists: `busy` and `progress`. A render waits for each job, so there they read 0 and 1 once it has run. A served patch does not wait for a worker's job (see [Workers](#workers)): there `busy` is 1 from the moment the job is asked for until it is done, failed or stopped, and `progress` follows what the worker says.
- A job has value ports only and always runs on the main clock.
- **No job from bytes that are not here.** A job whose inputs come, directly or through the nodes before it, from a `blob:` constant whose bytes are not here yet (on another computer, before a photo's bytes arrive) is not asked: its outputs keep what they had and its `busy` stays as it was. A served patch says `job <node> waiting missing` once, `jobs` lists it as `waiting <node> missing`, and the job runs once the bytes come; when its inputs go back to those it last ran for, it says `job <node> stopped` instead. Nodes that do not lead to the missing bytes are not held. `oj make` refuses to start without the bytes, as before; `oj render` notes them as missing and runs no job made from them.
- **A worker's job waits for a press.** In a served patch, every job a worker runs (see [Workers](#workers)) runs only when a person confirms: `make <node>` at it or at a node above it, or the node is live on this computer (`live <node> on`). Every such kind is paid for in one way or another (a plan, a cloud's compute, a local machine's time), so saving and making are two things: every change is saved at once, and saving never runs a worker. A job of a kind that runs in the sandbox costs nothing and runs by itself when its inputs change, as before. When a worker's inputs change and a kept result answers them (the shared folder, or the node's earlier results beside the patch), it is answered at once, as any job is: `job <node> done kept`, free, so an undo, a redo and going back to a take cost nothing and need no press. When nothing kept answers them, no job starts: the node says `job <node> waiting press` once, `jobs` lists it as `waiting <node> press`, its outputs keep what they had, `busy` is 0 and `progress` 0. Its inputs going back to those it last ran for take the wait back (`job <node> stopped`, as for missing bytes). Missing bytes are said over it: a node made from bytes that are not here says `waiting missing`. A typed word, an undo, a redo, going back to a take, an edit from another computer, a patch loaded or a change upstream never runs such a job by itself. The `costs` line of a manifest is information for `oj make --plan` and for the person, and no longer decides this.
  - **The press flows downstream.** `make <node>` is a confirm at that node, any node of the patch. It presses every worker's job its wires reach, itself too if it is one, each for the inputs it has at its next run, after every request asked before the press (the engine hears no other request that could change them until those nodes have run, a quarter of a second at most from the first press that waits; presses made while one still waits hold nothing more; a `note` goes on meanwhile, so a key let go is let go in time). An input a picture file being read gives is taken once it is read; every other input is taken at once. If those inputs change before the job begins, the press is let go and the node waits for another. A press below a job the same press reached waits for it and runs once with what it made: the other inputs on the way (a text joined to that job's words) are held to what they were at the press, and a change of one lets the press go, as does a job above that failed, was stopped, let go, taken away or taken out of its worker's line (the wait below is said `job <node> stopped`). A job below that runs already for the inputs the press comes to runs on. One press makes at most one job per node: a press while a job runs for those very inputs, or while the node's outputs are made for them already, begins nothing; a client that wants another take changes `take` and presses. A press while bytes it is made from are missing waits for them and runs once they come, still pressed, as long as its numbers and texts stay as they were. A job that failed or was stopped is not run again by itself: another press runs it again.
  - **A chain runs in order, once each.** When the press reaches a job below another job it pressed (generator `a` feeds generator `b`), `b` says `job b waiting` (`busy` 1) and waits for `a`. It runs once, with what `a` made; it is not let go because the input that comes from `a` changed when `a` finished. Its other inputs are held to what they were at the press: an edit made after the press, by anyone, is never in it, and lets the press go. If `a` is answered from a kept result, or its outputs are already for its inputs, `b` goes on with them. If `a` fails, is cancelled, or its own press is let go, `b`'s press is let go too: it answers `making b waiting press`, and the node says `job b waiting press` when its own inputs changed. When `b`'s wait ends and its outputs are already for its inputs (`a` failed or was cancelled and kept what it had, or made what it made before), no job is asked and the wait is taken back: `job b stopped`, as for missing bytes.
  - **The latest press wins.** A press that reaches a node whose job runs for older inputs stops that job (`job <node> stopped`, nothing kept for it) and the job for the new inputs begins. A change that is not pressed never stops a job: a job a person pressed for runs to its end when the node's inputs change while it runs (a word typed upstream, an edit from another computer). It finishes, its result is kept under the inputs it was pressed for (the shared folder and the node's earlier results), and its outputs are put on the node, the last ones made, as a node waiting for a press shows older ones. The node is then answered for the inputs it has: `job <node> done ran <s>` for the job, then `job <node> done kept` if a kept result answers the new inputs, or `job <node> waiting press`. Otherwise only `cancel <node>`, the node taken away or no longer of its kind (its kind's files changed, which a person allows again), and the engine ending stop it.
  - **A live node makes itself.** `live <node> on` makes a worker's job live on this computer: when its inputs have changed and then stayed as they are for 0.6 s (longer than the gap between two keys of someone typing, short enough to follow the hand once it rests), the engine presses it, as `make <node>` would, and the latest change wins as above. Typing a word asks one job, at its end. `live <node> off` takes back what the engine pressed and did not begin yet (a person's press, and a job that began, stay). A kept result still answers at once, free; a failed job is not run again by itself; a job above it that is under way holds the pause until it is done. It is off by default and is the host's own choice: it is written down on this computer only (the file in `OJ_LIVE`, or `~/.config/openjammer/live`, one line per node with its patch's full path), never in the patch. A patch from someone else, a copy of one, or another person's edit never makes a node live, so opening a patch never spends on a computer that did not say so. A live node below a press simply runs as part of it. Only a worker's job can be live.
  - `oj render` and `oj make` are themselves the press: every job they need runs, and `oj make --plan` says which would run and which a kept result answers. Loading a patch in `oj serve` presses nothing but the nodes this computer made live.
- **Off the engine's thread.** In a served patch a job's key (a hash of every input, a picture of 64 MiB too) is made, and its kept result looked for, on a thread of its own: the job is asked a moment after its inputs change, never by holding up the sound. Results are written there too.

`examples/still.oj` runs the sandbox job `picture.plasma`. `examples/sheet.oj` chains several sandbox jobs together.

### Workers

A job that needs what a sandboxed kind cannot have (the network, a GPU, a large library, a model) is run by a **worker**: a separate program in any language. This is how image generation and other outside services join a patch. The kind's folder holds `kind.oj`, `README.md` and the program, and the manifest names it and what it needs:

```
kind image.generate
clock job
worker ./generate
needs net api.example.com
needs env EXAMPLE_API_KEY
in  prompt  value text
out picture value picture
```

- `worker ./file` is a file in the kind's folder; a bare name such as `python3 worker.py` is a program on the path.
- `needs net [host]` opens the network, `needs files read|write <folder>` opens a folder, or one file (from the root or from `~/`), `needs env <NAME>` passes one environment variable, and `needs program <name>` lets it start one program of yours (below). A worker gets nothing else: it starts with an almost empty environment, in its kind's folder.
- **Where its inputs go, and what a run costs.** `sends <service>` says that the kind sends its inputs to a named outside service (`sends openai`, `sends google`; small letters, digits, `.` and `-`, one a line). `costs attempt` says that each run is worth counting: it uses up a subscription's limit or costs money. Neither changes how the kind runs: in a served patch every worker's job runs only when a person presses, `costs` or not (see [Jobs](#jobs), "A worker's job waits for a press"). Both are said for the person and for whoever admits a run. `oj grant`, `oj kinds --json` (`"sends":[...]`, `"costs":"attempt"`) and `oj make --plan` show them. Only a kind with a `worker` line may say them: a kind in the sandbox reaches nothing outside.
- **A program of yours.** `needs program codex` is for a worker that starts a tool you installed and signed in to. Each time the worker starts, `codex` is looked up on your `PATH`, links followed. The worker may then read the folder the program was installed in: the outermost `node_modules` above it for a Node package (npm, pnpm, bun), else the folder above its `bin` folder when that is outside your home folder (`/usr/local`), else its own folder, and never `/`, your home folder or a folder that holds it (links followed, in `HOME` too): a program that lies right in one of those opens its one file. A program in `~/.cargo/bin` or `~/.local/bin` opens that `bin` folder alone, because the folders above hold a sign-in and your data. When the program is a script (`#!/usr/bin/env node`), the program that runs it is found and opened the same way. The worker's `PATH` is then a folder of its own holding only those programs, followed by the system's folders of your `PATH`, so another program of yours is not found there and could not be read if it were. The folder where the tool keeps its sign-in is a `needs files` line of its own (`needs files write ~/.codex`). A program that is not on your path is not an error here: the worker finds no such program and says how to install it. `oj grant` shows where each program is found now and what the worker may read for it. The yes is for the kind, not for the program: the program is yours and you update it. On Windows, where no worker is confined, the worker keeps your whole `PATH` instead, so the program is found as it is in a terminal.
- **You allow it first.** A worker is a program on your computer, so `oj render` refuses a kind with one until you run `oj grant <kind> [<patch>]`, which shows the program, its `needs` lines, what it `sends` and `costs`, whether it can `resume`, and the version, and records your yes in `~/.config/openjammer/grants` (or the file in `OJ_GRANTS`). The yes is for that exact version: when any file in the kind's folder changes, hidden files and the README too, it is asked again. The folder is looked at once more just before the program starts.
- **On Linux it is confined** to what it asked for: it reads its own folder, the system's programs and the folders it named, writes a scratch folder, its work folder when it has one and the folders it named (the scratch folder is new for each worker, under a name no one can guess and open to this user only: `oj-worker-<engine process>-<16 hex>`; an engine removes, once, this user's scratch folders of an engine that is gone, left more than an hour ago), and reaches the network only with `needs net`. Every program it starts is held to the same. Two things follow: a program it starts cannot read its own entries in `/proc` (the rule covers the worker's own process only), which most programs do not need and Bun does; and a program that sandboxes itself with namespaces, such as Codex with bubblewrap, cannot do so inside it, because Landlock forbids changing mounts. Without that line it can open no network socket at all, TCP or UDP. The host on a `needs net` line is for you to read; the system opens or closes the network as a whole. Elsewhere, and on Linux older than 6.2, a worker is not confined: `oj` prints a note, and `OJ_REQUIRE_SANDBOX=1` refuses to start it.
- Unless the kind says `resume`, the engine starts the program once and keeps it for every job of that kind, so a model is loaded once. A worker that fails, sends something that does not fit its ports, or runs past its time fails that job, and the next job gets a fresh program. The time is ten minutes unless the kind says `limit time` or the person sets `OJ_JOB_SECONDS`.
- **Resuming a job.** A kind with `worker` and `clock job` may say `resume` on a line of its own. `oj kinds --json` then shows `"resume":true`. The worker can save checkpoints in `work/<key>/` inside the results folder. The key is the same one its result will have, in hex. A link on the way to the results folder is followed, as it is yours; a link at `work` or at the job's folder is refused. One program at a time works in a job's folder: the engine holds a lock beside it until the program, and everything it started, has ended, so a worker that saves on its way out never writes over the next one. A press that comes while the last run of the same job is still ending fails with `an earlier run of this job is still ending, or another engine runs it: press again in a moment`, and so does a second engine that shares the results folder and runs the same job. The next press for the same inputs finds them there, even after a failure, a stop, the node going away or the engine ending. Each such job gets a fresh program. On Linux it can write its own work folder without gaining access to the others. The engine removes the folder once the result is kept. At startup it also removes work left untouched for more than 14 days, counting the folder and everything in it. With an empty `OJ_STORE` the work folder is in the worker's scratch folder and goes with it. A kept result needs no work folder.
- **A preview.** Any worker can show a picture of the work so far, up to 1024 pixels a side. The first goes through at once. If others come within a second and the job is still running when the second ends, only the latest goes through then. It leaves the outputs alone, `busy` and `progress` too. A preview is never kept as a result. A served patch holds the latest in memory until the node's next job starts or the node goes away. `oj render` reads previews and lets them go.
- **In a served patch a worker's job runs beside the engine.** The patch plays on while it runs; the node shows `busy` 1 and its `progress`, and its other outputs keep what they had until the job is done. A worker runs one job at a time, so a second node of the same kind waits its turn (its `busy` is 1 already, its `progress` 0), in the order the nodes run. Every worker's job waits for a press (see [Jobs](#jobs), "A worker's job waits for a press"): a job whose node's inputs change while it runs runs to its end, and only a newer press, `cancel`, or the node going stops it. A client can stop a job, or take one out of the line, with `cancel <node>`. `oj render` and `oj make` wait for every job, as before.
- **Ending a worker ends what it started.** On Linux and macOS a worker leads a process group of its own, which the programs it starts join. When its job is stopped, its node goes away, or the engine ends it, the group is told to stop (`SIGTERM`), the worker has 3 seconds to end the programs it put in groups of their own (as `picture.codex`, `caption.codex` and `picture.banana` do with Codex and agy), and then whatever is left of its group is killed. Those three start a keeper beside such a program, outside both groups: should the worker be killed before it has ended the program (a second Ctrl-C, or the worker killed outright), the keeper kills the program's group and removes the job's scratch folder. On Linux a confined worker is also told to stop when the engine itself ends, even when the engine is killed. A Ctrl-C in the terminal reaches the engine, not the worker: `oj serve` and `oj make` then end their workers this way before they end (a second Ctrl-C kills every worker's group and ends them at once).

The two talk over the program's standard input and output. The engine sends `run`. For a kind that says `resume` it sends `work <n>` next, followed by `n` bytes of the work folder's absolute path in UTF-8 and a new line. For each input it sends `in <port> <type> <bytes>` followed by that many bytes and a new line. Then it sends `end`. The worker answers with any number of `progress <0 to 1> [<word>]` lines. Between them it may send `preview picture <n>` followed by `n` bytes of a picture and a new line. A bad preview or one larger than 1024 pixels on either side fails the job. For each output the worker sends `out <port> <type> <bytes>` with its bytes and a new line, then `done` after the last. On failure it sends `fail <reason>` instead. A number travels as text (`0.5`), a colour as four numbers with commas, a text as UTF-8, bytes (stored ones too) as they are, and a picture as 16 bytes of header (width, height, the format word 1 and a spare word, each four bytes, low byte first) followed by four sRGB bytes a pixel. A worker must send every output its kind has, a line of at most 4096 bytes, and nothing when no job is running; otherwise the job fails. The results of a worker are kept like those of any job. The word beside a progress number says what the worker is doing (`asking`, `making`, `fetching`): letters only, at most 16 of them. A served patch tells it to its clients beside the number (`job <node> progress 0.500 making`), and `oj make` prints it. A worker that sends no word works as before; a progress line with anything else on it fails the job.

### Your ComfyUI workflows as nodes

Openjammer does not rebuild [ComfyUI](https://github.com/comfyanonymous/ComfyUI); it uses it. While the add-on `comfyui` is on, every workflow you save in ComfyUI is a kind, `comfy.<its name>`, found again within seconds of a save. No "Export (API)" is needed. The models, the node packs and the work stay in ComfyUI.

```bash
oj comfyui scan               # look now, and list the kinds
oj make comfy.snow-fox prompt="a fox in the snow" --out made
```

- **Its sockets.** A workflow with inputs and outputs chosen in ComfyUI's App Mode has exactly those. For another one they are read from the graph: its files, its prompts, what its author lifted onto a subgraph, a few numbers, and what it saves. Pictures are `picture`; sound (a WAV file), video and other files are `bytes`. `take` 1 uses the seeds the workflow was saved with; every other take has seeds of its own.
- **Blueprints.** The blueprints ComfyUI ships and the ones you made are kinds as well, once everything they need is installed.
- **Where ComfyUI is** is this computer's setting and never the patch's: `OJ_COMFYUI`, else the address in `~/.config/openjammer/comfyui`, else `127.0.0.1:8188` and `:8000`. `https` addresses are refused for now.
- **Going away and coming back.** The kinds lie in `~/.cache/openjammer/comfy` (`OJ_COMFY_KINDS`), so a patch opens while ComfyUI is closed. A workflow deleted in ComfyUI is no kind any more.
- **Only what matters makes a new result.** Moving nodes about in ComfyUI changes nothing here. A changed setting gives a new kind, and its node waits for a press.
- **A workflow file.** Drop one on the canvas (or `oj workflow add song.oj file.json`), saved the ordinary way or exported for the API, and it is a kind beside the patch, `kinds/comfy.<file name>/`. It is read with the nodes your ComfyUI has, so ComfyUI has to be open; nothing is saved there, and nothing runs before you press Make. A workflow you already have in ComfyUI is that one's node, not a second. Dropping it is the yes to run it on this computer.
- **A picture ComfyUI made.** Drop its PNG file on the canvas while ComfyUI is open, and it is the workflow that made it, with the picture made already: change a word and press Make to go on from there. With ComfyUI closed, or when that workflow makes more than the one picture, the file is a picture as any other.
- **What is missing.** A workflow that needs a node or a model your ComfyUI lacks still becomes a node, and says what it lacks. ComfyUI is asked again every half minute; once the node is installed, the kind gets the sockets it could not show before.
- **Allowing.** Workflows from your own ComfyUI run without `oj grant`: turning the add-on on is the yes. A patch keeps a copy of each workflow it uses in `kinds/comfy.<name>/`; on another computer that copy is allowed first, like any worker, and then runs on the ComfyUI there.
- **A run** shows ComfyUI's own progress and previews. Stopping it cancels that job on the server and no other. A workflow with nodes that call a paid service says `costs attempt`.
- **Going inside.** The canvas inside such a node is ComfyUI itself, its real page, on that workflow. Save there and the node follows. ComfyUI answers no page of another site, so the engine opens a gate on `127.0.0.1` with a secret word in its address (`oj/src/comfy/gate.rs`) that hands on what its page asks, and adds one script that opens the workflow and says whether it has changes. Nothing is installed in ComfyUI. A blueprint, and a workflow that came with somebody's patch, opens as a workflow that is not saved yet. A browser without `Cross-Origin-Embedder-Policy: credentialless` (Safari) does not show it in the web page.
- **The way back.** A picture ComfyUI saves carries the workflow with the values that made it, so dropping it on ComfyUI opens just that.

The worker is `oj` itself (`oj/src/comfy/`), and `oj-comfy/` reads the workflows.

### Making pictures with a model

Four shipped kinds make a picture from a text. All are jobs run by a worker written in Python 3 with the standard library only, so they need `python3` on the path and nothing else installed.

**The generator contract.** A kind that makes pictures has these ports, with these names and meanings, so that one card drives any of them and a node can change its generator and keep its wires. A kind may add its own ports after them.

| Port | Type | Meaning |
|---|---|---|
| `prompt` | text | What to make |
| `image` | picture, optional | A picture to start from or to follow. Wired: the generator edits or follows it. Not wired: text to picture |
| `image2`, `image3`, `image4` | picture, optional | More references, such as a face, a style or a product. A generator that takes fewer makes the picture with those it takes and says in `said` which it did not use; one that takes none fails with a line that says so |
| `shape` | text | `square`, `wide`, `tall` or two numbers such as `16:9`. The generator makes the nearest size it offers and says which |
| `take` | number | Changes nothing in the request, or is the seed where there is one. Another take is another picture of the same thing |
| `picture` (out) | picture | The result |
| `said` (out) | text | What the generator reported: the model, the size it made, and its own words when it changed or refused something |

- No secret and no sign-in is ever an input: a patch is text that people pass on. A generator uses the sign-in of the computer it runs on (`codex login`, the Antigravity CLI's Google sign-in, a key in an environment variable).
- A result is kept under its inputs, as for any job. The same node with the same words gives the kept picture at once; `take` asks again. A generator makes a picture in a served patch only when pressed (`make <node>` at it or above it, the card's Make, Enter in a field) or when it is live on this computer: new words wait for the press, and a kept picture answers at once without one.
- One node, one picture. Four variations are four nodes that differ in `take`.
- A failure is one line a person can act on: not signed in (with what to run), a limit reached (with when it resets, where the tool says), refused by the service (its own words).
- The model's name is an input with a default, never a hidden constant.

All four follow the contract, with the ports in this order and each kind's own after them. They say `sends openai`, `sends google`, `sends comfyui` and `sends openai`, and all four `costs attempt`. Their progress words are `starting`, `asking`, `making` and `fetching` (Codex and agy), and `sending`, `queued`, `making` and `fetching` (ComfyUI, with the sampler's steps done of its steps, and the images API). A generator with no words and no picture asks nothing and fails with `write what to make in 'prompt'`, which the Picture card does not show as a failure.

- `picture.codex` asks [Codex](https://github.com/openai/codex), OpenAI's command-line agent, to make the picture with its image tool, on the person's own ChatGPT plan: no key, no price per picture, about 30 seconds each. It starts `codex exec` in an empty scratch folder (`needs program codex`) and reads the PNG Codex saved in `~/.codex` (`needs files write ~/.codex`). The prompt goes to Codex as quoted data. Codex's shell tool, web search, browser, apps, plugins and MCP servers are switched off, it starts in an empty scratch folder, and on Linux it runs inside the worker's Landlock confinement. Its file-editing tool `apply_patch` cannot be switched off and stays, held by Codex's own rules to writing no file (`--sandbox read-only`). `OJ_CODEX` names another command to start in its place. Its README says what a hostile prompt can and cannot do.
- `picture.banana` asks the [Antigravity CLI](https://antigravity.google) (`agy`), Google's command-line agent, to make the picture with its built-in `image-generator` subagent, on the person's own Google AI plan: no key, no price per picture, about 30 to 45 seconds each. It starts `agy -p` in an empty scratch folder (`needs program agy`), with a home folder of its own there that holds a copy of the sign-in (`needs files read ~/.gemini/antigravity-cli/antigravity-oauth-token`) and nothing else, so it writes no file of the person's. The tool saves a JPEG, which the kind reads with its own decoder in plain Python (`jpeg.py`). The tool does not say which model made the picture: that is Google's choice, and `model` is the model of the agent that calls the tool. agy's settings for the run refuse every tool but the image subagent, and the worker stops a run whose events show any other tool (a newer agy may have tools the settings do not name). agy and what it starts end with the job, also on `cancel` and on new inputs, and the copy of the sign-in goes with the scratch folder. `OJ_AGY` names another command to start in its place. Its README says what a hostile prompt can and cannot do.

- `picture.comfyui` is what ComfyUI was used through before its workflows were kinds. It runs for the patches that have it, and the app offers it nowhere: for anything new, use [your ComfyUI workflows](#your-comfyui-workflows-as-nodes). It sends the job to a [ComfyUI](https://github.com/comfyanonymous/ComfyUI) server, `127.0.0.1:8188` unless its `server` input says otherwise: on the person's own hardware a picture costs only its time. Its own inputs are `negative`, `checkpoint`, `steps`, `cfg`, `strength`, `workflow`, `server`, `wait`, `size` (the short side the shape is made at), and `width`, `height` and `seed` as an older patch says them: an exact size that wins over `shape` while set, and the seed of take 1 (take *n* is seed + *n* - 1). Wire a picture into `image` and it changes that picture instead, by `strength`. A workflow of your own, exported from ComfyUI in its API format, goes in the kind's `workflows/` folder with `"$prompt"`, `"$seed"`, `"$image2"` and the other input names where the patch should fill in a value; `workflow` names it. A job that is stopped (`cancel`, the node going, a press for new inputs) or runs out of `wait` is asked to leave the server, by the id ComfyUI gave it: a ComfyUI from v0.26.0 on cancels that one job, waiting or running; an older one only takes it off its queue, and one it already runs runs on, as its `/interrupt` could stop another person's job. Its fail line says what came of it. It says `sends comfyui` because a manifest line cannot follow `server`, which may name another computer.
- `picture.openai` sends it to a service with an OpenAI-compatible images endpoint (`POST <url>/images/generations`, and `/images/edits` with pictures in), for a computer without a GPU. Its own inputs are `model`, `url`, `wait`, and `width` and `height` as an exact size. The key is never in the patch: `OPENAI_API_KEY` goes only to `https://api.openai.com/v1`, `OJ_IMAGES_KEY` goes only to the address the person names in `OJ_IMAGES_URL`, and any other `url` gets no key, so a patch cannot point either key at a host of its choosing. A request with a key follows no redirect. The default `model` is `gpt-image-2`.

```bash
codex login                                    # once, for picture.codex
oj grant picture.codex examples/imagine.oj
oj render examples/imagine.oj --seconds 1 --pictures .
agy                                            # once, for picture.banana: sign in with Google
```

The address of the server is an input and not a `needs` line, because the job's result is kept under its inputs: a picture from another server is another result. A secret such as a key is never an input, because a patch is text that people pass on. A failure says what to do about it in the line `oj render` prints: the server cannot be reached, the checkpoint is not on the server (with the list of those that are), ComfyUI's own error from a node, the key was refused, or the service took longer than `wait`. Each kind's README says more.

#### The describer contract

A describer takes a picture and gives back words. These are its ports, in order, so you can change describers and keep the wires. A kind may add ports of its own after them.

| Port | Type | Meaning |
|---|---|---|
| `image` | picture | The picture to describe. Without one the job fails before asking the model |
| `subject` | text | The class, such as `woman`, `horse` or `saddle`. Empty unless set |
| `trigger` | text | A word you make up for this one subject. Empty unless set |
| `style` | text | `training` (the default) for one caption line, `alt` for plain alt text |
| `take` | number | Starts at 1. Change it to ask again |
| `model` | text | The model to ask. Leave it empty for the describer to choose |
| `wait` | number | Seconds to wait, 300 unless set, from 1 to 590 |
| `caption` (out) | text | Plain words, at most 600 characters. A training caption starts with the trigger and the class when both are set |
| `said` (out) | text | The model when known, whether the caption was trimmed, and the model's own words if it refused |

[`caption.codex`](kinds/caption.codex/README.md) uses your ChatGPT plan. **The photo leaves your computer** and goes to OpenAI, along with the two labels for training. For photos of people who did not agree to that, use a local describer or write the words yourself. As with `picture.codex`, sign in with `codex login` and allow the worker with `oj grant caption.codex`. A refusal leaves the caption empty. Read `said` and check each caption before training.

#### Making a training set

Make the set before you play. Adding a full-size photo or drawing the sheet can keep the engine busy long enough for the sound to drop out. Use `oj make` or `oj render` while preparing the set.

Bring each photo in through `picture.file` (`oj blob add horse.oj field.jpg photo.file`). Wire its picture to the describer's `image` and to [`dataset.add`](kinds/dataset.add/README.md), and give the latter the `caption`. Name the pose, tack and light that can change between photos. Leave the horse's coat and markings out so the trigger can learn them. Wire each `dataset` to the next `dataset.add`, then the last to [`dataset.sheet`](kinds/dataset.sheet/README.md). [`examples/dataset.oj`](examples/dataset.oj) does it with three pictures and captions written by hand.

```sh
oj make dataset.add image=@field.jpg caption="nqzr horse trots past a gate in evening light." --out set
mkdir photos
tar -xf set/dataset.tar -C photos
```

That makes a set of one. For several, expose the last `dataset` from [a kind made of a patch](#a-kind-made-of-a-patch) and run `oj make` on that kind. In both cases `--out set` writes `set/dataset.tar`. Point AI Toolkit at the folder you unpacked it into. `oj make` does not yet read a dotted input from `@file`.

`ctl.probe` is a host kind with its own clock: it reads four numbers `rate` times a second, and `oj render --values FILE.csv` writes what it read. `ctl.print` is its twin for text: `oj render` prints a line each time the text it reads has changed. `oj check <patch> --clocks` lists the clock of every node. `examples/follow.oj` reads a level from the audio clock and a sweep that runs on the probe's clock.

One thread runs every clock today, in time order: ticks that are due at the same moment run with a clock that another reads from first. Clocks on their own threads arrive with live output.

Kinds are looked up in this order, and the first folder that has a kind wins, so a patch can override a shipped kind by copying its folder:

1. `kinds/` beside the patch
2. `--kinds DIR`
3. `$OJ_KINDS`
4. `~/.config/openjammer/kinds`
5. the plugins found by `oj plugins scan`, then the copies of their manifests a patch keeps in `song.oj.plugins`
6. the shipped `core/kinds`

### Limits and failure

Every kind is held to a time and a memory, and says what its outputs do when it fails.

- One run of a node may take a tenth of a second, one that makes or reads a picture a second where no sound waits for it (see [Pictures beside the sound](#pictures-beside-the-sound)), and a job ten minutes. `limit time <seconds>` in `kind.oj` sets another length. Write `90m` for 90 minutes or `6h` for six hours (`limit time 21600` says the same). Only time the run spent working counts: when its time is up and the computer had given the processor to something else, it goes on, and is stopped once it has worked for 20 ms more (on Windows it is stopped when its time is up).
- A kind may use 256 MiB for all its nodes together: their states, the texts and pictures they are given and the ones they make. `limit memory <mebibytes>` sets another size. A kind starts with about 1 MiB of its own. A worker program's memory is not limited yet, so a kind run by a worker cannot have this line.
- A kind that panics, runs out of time or asks for more memory than it may use has failed. That node is stopped, `oj render` names it with the reason and exits non-zero, and the rest of the patch keeps running.
- In a served patch a node that failed is started again by itself, since nobody repairs a patch in the middle of a set: after 20 ms with its state as it was (a looper keeps its loop), and if it fails again within a minute, from nothing after 0.5, 5 and 30 seconds. One that ran out of time is tried twice only, after 0.5 and 30 seconds, since each try holds up the sound. Then it stays stopped until the patch is edited. Everyone hears `failed node '<node>' is started again: <why>` each time, and `was silenced` when it is not tried again.
- Each output of a failed node then does what its port says. A value keeps what it last held (`fail=hold`), so a lamp stays lit and a fader stays where it was; write `fail=zero` on a value that must drop, such as a gate. A stream goes silent (`fail=zero`); write `fail=bypass` on an effect's output and it carries the stream input of the same name, or the kind's first stream input, so the sound passes untouched. `audio.lowpass` does. An event output sends nothing.
- A job that fails is not stopped for good. It is a function of its inputs, so its outputs do what their ports say, nothing is kept for those inputs, and it runs again when they change. In a served patch, a worker's job is not run again by itself, for those inputs or new ones: a press (`make <node>`) runs it again.
- A kind whose sound comes out late, such as a look-ahead limiter or `audio.convolution`, says by how many frames with `latency <frames>` (up to 192000). The engine delays the paths beside it to match, as for a plugin (see [Plugins](#plugins), Latency).

```text
kind my.reverb
limit memory 64
in  audio stream
out audio stream fail=bypass
out level value  fail=zero
```

### Making one thing: oj make

`oj make` runs one kind once with no patch written, and keeps what it gives as files: a picture for a script, an agent or a launcher such as Lycatra's.

```bash
oj make picture.codex prompt="a red paper boat on a misty pond" shape=wide --out boat/
oj make picture.codex prompt="the same boat, at night" image=@boat/picture.png --out night/ --json
oj make picture.codex prompt="the same person, in a red coat" image=@portrait.jpg --out coat/   # a photo as the reference
oj make picture.file file=@portrait.jpg --out upright/                                          # the photo alone, upright
oj make picture.codex prompt="a red paper boat" --takes 4 --out takes/   # takes/take-1/ ... take-4/
oj make my.workflow scene="beach at dawn" --plan --json                   # what would run, nothing runs
```

- **The kind** is any kind `oj` finds (`--kinds DIR` adds a folder), a kind made of a patch too: then its exposed ports are what is set and kept, and every job inside runs.
- **Inputs** are `port=value`: a number, a colour or a text as it is (`prompt=a red boat`, no quotes needed past the shell's). A number and a colour are read as a patch reads them and must be one of those, nothing more. `port=@file` reads a file: a PNG or JPEG for a picture, read as a `picture.file` node reads one (upright as its EXIF data says, at most 4096 a side, a PNG of 8 or 16 bits and not interlaced; colour profiles are not read), the bytes as they are for `bytes` (at most 1 GiB, as a stored file; the kind's memory decides whether it can read them), the text for a text, a number or a colour. A text that starts with `@` is written `@@`: `prompt=@@everyone` is the text `@everyone`. `port=blob:<hash>` names stored bytes in the shared folder. An input not set has its default.
- **Archives** have their own ending. When the bytes carry the `ustar` mark at byte 257, `oj make` writes `<port>.tar`. A `dataset.add` gives you `dataset.tar`.
- **Outputs** go into `--out`: a picture as `<port>.png`, a text, a number or a colour as `<port>.txt`, bytes that are a WAV or FLAC file as `.wav` or `.flac`, a safetensors file as `<port>.safetensors`, other bytes as `<port>.bin`. The job's own `busy` and `progress` are left out, and so is an empty picture (said in `problems`). What a node gave is written only when every job in it ran or was answered from kept results. Each file is written beside its name and then moved into place, so it is never found half written and a link left at its name is replaced, not written through. The files an earlier run wrote for these outputs (each port under the one ending it is written with) are removed first, so a run that writes nothing leaves nothing that looks like its result; any other file in the folder, a `busy.txt` too, is left as it is. A file that cannot be written makes the run `failed`.
- **Previews.** Each preview goes into `<out>/preview.png`, written beside it and moved into place like an output. An earlier run's preview is removed before the run. The file goes away when the job finishes with `done`. It stays when the job fails or is stopped. With `--takes` each take has its own preview.
- **Takes.** `--takes N` (1 to 64) makes N nodes that differ only in `take`, set from 1 to N, and writes each into `take-<n>/`. A kind with no number input `take` is refused, and so is `take=` given beside `--takes`.
- **Once.** The patch is evaluated once: each job in it runs at most once, waited for, and a kept result answers the same request again at no cost. A job after one that failed or was stopped does not run (its `status` is `not run`): its inputs would not be what was asked, and it may cost an attempt. A node that is not a job and fails (a trap, a run longer than its kind may take, more memory than it may use) fails the make: no job after it runs, nothing is written, and `problems` says `node '<node>' was silenced: <why>`. A worker that is not allowed yet is refused before anything runs.
- **`--json`** prints a JSON line as each job starts, says how far it is and ends, then one report. The events:

  ```json
  {"event":"started","node":"make","kind":"picture.codex"}
  {"event":"progress","node":"make","progress":0.200,"word":"making"}
  {"event":"preview","node":"make","file":"/abs/boat/preview.png","width":512,"height":320}
  {"event":"finished","node":"make","kind":"picture.codex","version":"<hash>","seconds":31.1,"kept":false}
  {"event":"failed","node":"make","kind":"picture.codex","seconds":2.0,"reason":"..."}
  {"event":"stopped","node":"make","kind":"picture.codex","seconds":10.9}
  ```

  `word` is left out when the worker sent none. A `preview` line comes once the whole file is in place. The report:

  ```json
  {"report":true,"kind":"picture.codex","version":"<hash>","status":"done","seconds":31.2,
   "jobs":[{"node":"make","kind":"picture.codex","version":"<hash>","worker":true,
            "needs":["net","program codex","files write ~/.codex","env OJ_CODEX"],
            "sends":["openai"],"costs":"attempt","status":"ran","seconds":31.1,"kept":false,
            "said":"Codex, with the model it chose\nsize 1536x1024 (wide)"}],
   "outputs":[{"port":"picture","type":"picture","file":"/abs/boat/picture.png","sha256":"<hash>","width":1536,"height":1024},
              {"port":"said","type":"text","file":"/abs/boat/said.txt","sha256":"<hash>"}],
   "problems":[]}
  ```

  A job's `status` is `ran`, `kept` (answered from kept results), `failed` (with `reason`), `stopped` or `not run`; `costs` is `null` for a kind that says none; `said` is left out when the kind has no `said` output or the job made nothing, and `reason` unless it failed. A job inside a kind made of a patch is named `make/<node>` (`take<n>/<node>` with takes), and with takes each output has `"take":<n>`; `width` and `height` are only on pictures. The report's `status` is `done`, `failed` or `stopped`, and the exit code 0, 1 or 130 says the same. A request refused before anything ran, a usage error with `--json` too, prints `{"report":true,"kind":"<kind>","status":"refused","problems":[...]}` (no `version`, `seconds`, `jobs` or `outputs`) and exits 1; so does a refused `--plan`.
- **`--plan`** runs no job. It prints one object:

  ```json
  {"plan":true,"kind":"my.workflow","version":"<hash>",
   "jobs":[{"node":"make/start","kind":"picture.plasma","version":"<hash>","worker":false,"needs":[],"sends":[],"costs":null,"allowed":true,"kept":false,"after":[]},
           {"node":"make/paint","kind":"picture.codex","version":"<hash>","worker":true,"needs":["..."],"sends":["openai"],"costs":"attempt","allowed":true,"kept":null,"after":["make/start"]}],
   "runs":2,"attempts":1,"problems":[]}
  ```

  A job whose kind says `resume` has `"resume":true`. When its inputs are known, no kept result answers them and its work folder is there, it also has `"resumes":true` and the plan for people says `resumes from earlier work`.

  It lists every job the patch holds, in the order they would run, with its kind, version, `worker`, `needs`, `sends`, `costs`, whether this computer allows it (`allowed`), and whether a kept result would answer it (`kept`). A job after one that would run cannot know that until its inputs are made: its `kept` is `null`, and `after` names the jobs it waits for. `runs` counts the jobs that may run and `attempts` those of them that `costs attempt`: an upper bound, since two jobs that turn out to ask the same are run once, and a kind not allowed yet is never counted as kept. Nothing runs that the plan does not list: a kind in the sandbox that is not a job may run, to make the inputs of the jobs, and costs nothing. When such a node fails, `problems` says so and which jobs would not run after it (they are not counted in `runs`), and the plan exits 1.
- **Ctrl-C** (or SIGTERM) stops it: the running worker's job is ended (its programs too), nothing more starts, and the report says `stopped`. A Ctrl-C that comes when every job is done stops nothing. A second Ctrl-C ends it at once, exit 130: every running worker's process group is killed first, and with `--json` a short report `{"report":true,"kind":...,"status":"stopped","problems":["stopped at once by a second Ctrl-C: ..."]}` is printed.
- **Trust.** The trust mode holds as for a patch at `<out>/make.oj`, with the pins in `<out>/make.oj.pins` when there are some: in the cautious mode a kind that is not shipped needs pins, and in the locked mode every kind does. `--pins FILE` reads the pins from FILE instead (lines `pin <kind> <hash>`, as `oj pin` writes them; the hash is the `version` that `--plan` and `oj grant --show --json` say). `oj make` never writes pins, and a FILE that is not there, or that lies inside `--out` (which the run writes), is refused.
- **Run by another program, locked.** A program that embeds `oj` (a launcher, a server) and decides itself what may run writes two files into a folder of its own, then runs `oj make` with:

  ```bash
  OJ_TRUST=locked OJ_GRANTS=run/grants OJ_STORE= \
    oj make picture.codex prompt="a red paper boat" --pins run/pins --out run/out --json
  ```

  `run/grants` holds `allow <kind> <hash>` for each worker it allows, `run/pins` holds `pin <kind> <hash>` for every kind the make uses (a kind made of a patch: each kind inside too; a kind the host gives, such as `picture.file`, needs none). An empty `OJ_STORE` keeps no result past the run. A kind not pinned, or pinned to another version, is refused before anything runs (a `refused` report, exit 1), and `oj grant` and `oj pin` are refused on such a computer. The same command with `--plan` says what would run.
- **On a server.** Each release carries `oj-<version>-x86_64-unknown-linux-musl.tar.xz` and its `.sha256` (`sha256sum -c` reads it): `oj` alone, linked statically so it runs on Alpine and on any glibc Linux, without sound cards, MIDI or the plugin host, in `oj-<version>/bin/oj` with `share/kinds`, `share/prebuilt` and `share/licenses` beside it. Unpacked anywhere, `bin/oj` finds its kinds there with no `OJ_HOME`. A worker kind needs what its manifest names on the computer (`python3` for every shipped generator, and its own program), and Linux 6.2 or later confines it. `bun run build:core-bundle --headless` builds it (on Linux, with `musl-tools`).

### A kind made of a patch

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

### Groups: making one from nodes

A served patch makes such a kind out of nodes it has, and back (see [The engine as a service](#the-engine-as-a-service)):

```bash
oj tell song.oj group group.1 voice osc lp     # osc and lp go inside the kind group.1; the node voice of it takes their place
oj tell song.oj inside group.1 set lp.cutoff 900
oj tell song.oj ungroup voice                  # osc and lp come out again
```

- **Where it lives.** The kind is a folder in `kinds/` beside the patch, as any kind of a project is, named after its id: `kinds/group.1/` with `kind.oj`, `patch.oj`, a `README.md` that says where it came from, and `patch.oj.layout`. The id is the client's to choose; it has a dot, and a kind of that id must not be there yet. The canvas of the app names them `group.1`, `group.2` and so on.
- **What goes inside.** The nodes named, their values, and the wires among them. Each wire that crossed the edge becomes a port: a wire into a node inside an input that leads to that input (`in cutoff value default=800 min=20 max=20000 unit=Hz -> lp.cutoff`), with the input's own value, or else its kind's default, as the port's default; a wire out of a node inside an output that comes from that output, one port for each output however many wires left it. A port is named after the port inside, or `<node>_<port>` when two would have the same name. The node of the new kind takes the crossing wires. No nodes named is an empty group: a kind with no ports and an empty patch, to put nodes into. A `timeline.track` is refused: it plays the song's track of its own name, which it would lose inside. The canvas leaves it outside, wired to the group.
- **Where things stand.** The places of the nodes go into the layout inside, as they were, and the new node is put where the member nearest the top left stood (the least `x + y`), so it does not land on a node outside that stood in the corner of the members' bounds.
- **One edit.** The patch's ops and the layout's are answered together, as the `undo` lines that put the nodes, their wires and their places back (the layout's as `undo layout <op>`). The kind's folder is left when the group is undone, so the same group asked for again, as a redo does, finds the kind as it was and takes it; a kind of that id that holds something else is refused.
- **Inside.** `inside <kind>` reads the patch a kind is made of and `inside <kind> layout` its places; `inside <kind> <op>` changes it, and `inside <kind> in|out <port line>` and `inside <kind> remove in|out <name>` change its ports. Only a kind of the project (in `kinds/` beside the patch, not frozen) is changed, and only when neither `kinds/` nor the kind's folder is a link to somewhere else; a shipped or shared kind can be read. A change is made when the patch inside still compiles on its own and the patch that runs compiles with it; it changes every node of that kind, and is answered with `undo inside <kind> ...` lines.
- **Ungrouping.** `ungroup <node>` puts the nodes inside back into the patch, each under its own name, or `<node>_<name>` when that is taken. An input's wire goes to every input inside it led to, and so does its value, or its default when it had none; a wire from an output comes from the output inside. The places inside are moved so that the node nearest the top left inside stands where the node stood, and the rest as they stood from it. The kind stays.
- **Pins.** A kind the engine wrote is pinned again by it as it writes it, when the patch pins that kind or the trust mode is cautious (see [Trust: pinning kinds](#trust-pinning-kinds)). A locked computer refuses to group or to change a kind inside.
- **Merging.** The patch's ops are stamped and merged like any edit, but the folder of the kind is not in the log: a copy that merges a group needs the kind's folder, as for any kind of a project.

`oj kinds` lists every kind with its ports, ranges and where it was found; `oj kinds --json` prints the same for programs. Name a patch (`oj kinds song.oj`) to include the kinds in the `kinds/` folder beside it.

## The engine as a service

`oj serve song.oj` keeps a patch running and listens on the socket `song.oj.sock` beside it. Everything that edits or shows a running patch is a client of that socket: `oj tell`, an agent, [the canvas](#the-canvas), and later controller surfaces.

```bash
oj serve song.oj &
oj tell song.oj set lp.cutoff 800        # an op: applied to what runs and to the file
oj tell song.oj watch lfo.value --listen 2   # what a port holds, as it changes
oj tell song.oj stop
```

A client says `hello oj 1` and then one request a line. `oj tell` does the greeting for you and prints the answer. A client may send many requests at once: while more than 2048 lines it was told wait to be written to it, its next requests wait, and are answered in order once it has read. A client 4096 messages behind, or with more than 4096 requests waiting, does not read, and is let go. A message is a line, or the lines said at once for one thing: the whole answer to a request, or what the others are told of one change (all the ops of a `song ops`). So a long answer, or a large batch, never has anyone let go on its own. At the WebSocket door every line is still a text message of its own.

| Request | Answer |
|---|---|
| an op (`node`, `del`, `wire`, `unwire`, `set`, `unset`) | `undo <op>` for each op that undoes it, then `ok`; or `why <reason>` lines, then `refused` |
| `watch <node.port>`, `unwatch <node.port>` | `value <node.port> <value>` now and whenever the output changes, at most 30 times a second. A number, colour or text is written as in a patch; a picture as `picture 64x64`. A stream is said as its peak and then 64 whole numbers from -99 to 99, about 21 ms of its wave as parts of that peak, from a place where the wave rises through zero, so that a steady sound stands still; `0` alone is silence. A `note` output is said as how many notes began since it was first watched, the keys held now, and the last eight that began with how hard each was struck, from 0 to 127, the newest at the end (`3 60 64 +67:80 +60:101 +64:101`), so that one shorter than the time between two looks is seen too; any other event output as how many events it gave. An output of a kind made of a patch is the output inside that it comes from |
| `tap <node.port>`, `tap <node.port> <frame>` | `tap <node.port> <frame> <rate> <channels> <base64>`: every sample of the first two channels a stream carried from that frame of the audio clock on (`time` says where it is), as 32-bit floats with the lowest byte first, or `-` for none yet. It is kept from the first request on, for two seconds: ask a few times a second, each time from where the last answer ended, and nothing is missed. A later one begins at the first frame still there. Every client may ask, so anyone on the engine can listen to a microphone that is open in the patch |
| `pixels <node.port>`, `pixels <node.port> <longest side>` | `pixels <node.port> <width>x<height> <base64>`: the picture the output holds now, four bytes a pixel (red, green, blue, alpha), rows from the top. A picture with a side longer than asked (256 when nothing is asked, at most 1024) is made smaller by leaving pixels out. A picture that was never made is `0x0` with no pixels |
| `patch` | the patch that runs, as `is <op>` lines |
| `group <kind> <node> [<member> ...]` | the members become the kind `kind`, kept in `kinds/<kind>/` beside the patch, and the node `node` of it takes their place, as one edit: `undo <op>` and `undo layout <op>` lines, then `ok` (see [Groups](#groups-making-one-from-nodes)) |
| `ungroup <node>` | the node of a kind made of a patch becomes the nodes inside it, as one edit, answered like `group` |
| `inside <kind>`, `inside <kind> layout` | the patch a kind is made of as `is <op>` lines, or its layout inside as `at <op>` lines |
| `inside <kind> <op>`, `inside <kind> layout <op>`, `inside <kind> in\|out <port line>`, `inside <kind> remove in\|out <name>` | the kind of the project changed: its patch, its layout inside, or a port added, put in place of the one of its name, or taken away. Answered with `undo inside <kind> ...` lines, then `ok`; refused when the patch inside or the patch that runs would not compile |
| `kinds` | one `kind <json>` line per kind; a port of a kind made of a patch has `"inside"`, where it leads; a plugin kind's has `"plugin":{"format","id","name","vendor","instrument","installed","features"}`, its format `clap`, `vst3` or `au`, and its features in CLAP's words (`audio-effect`, `reverb`, `synthesizer`, ...; a VST3's categories and an AU's type are put in them) for a browser to sort it by; a kind shipped with Openjammer has `"shipped":true`, and one the patch pins has `"pinned":true`; one that belongs to an [add-on](#add-ons) has `"addon":"<id>"`; a written kind has `"written":true`, `"allowed"` (whether this version may run here), `"texts"` (the SHA-256 of its `kind.oj`, a NUL and its `kind.sig` as the engine last read them, so that whoever wrote them can tell that version from another) and, while that version does not build, `"problem"` with the compiler's sentence (`kind.sig line 2, column 37: there is no 'lfoo': ...`), also for a client that came after the `problem` line was said |
| `comfyui` | `comfyui <address>`, or `comfyui away` when no ComfyUI answers or its add-on is off; every client hears the same line when that changes (see [Your ComfyUI workflows as nodes](#your-comfyui-workflows-as-nodes)). A kind made of a workflow has `"comfyui":{"title","file","missing","choices","sockets"}` in `kinds`: its name there, its file, the nodes and models it lacks, the words each choice has, and what its sockets hold (`{"words":"prompt","in":{"prompt":"text","seconds":"whole"},"out":{"video":"video"}}`) |
| `comfyui page` | `comfyui-page <address>`: where a page on this computer shows ComfyUI's own (see [Your ComfyUI workflows as nodes](#your-comfyui-workflows-as-nodes)). Refused while no ComfyUI answers. The address holds a secret word, so it is told to no one else and written nowhere |
| `workflow add <hash> [<name>]` | `workflow <kind>`: the ComfyUI workflow whose bytes a client kept beside the patch (`blob`) is a kind now, named after `<name>`, the rest of the line. Refused in one line when no ComfyUI answers or it is no workflow. Only for the person at this computer: a linked computer cannot send it |
| `addons` | `addon {"id","title","says","on","start","stays","desktop","kinds","plugins","surface","opens","needs"}` for each add-on, `core` first and then by title, then `always yes\|no` (see [Add-ons](#add-ons)). `desktop` says it cannot work in a page; `opens` lists `{"ending","into","like"}`; `needs` is what its kinds need |
| `addon add <id>`, `addon remove <id>`, `addon always on\|off` | `ok`, and every client hears `addons changed`, also when a terminal changed them; when it is so already, `ok` alone. Refused for an id there is not, for removing `core`, and in the locked trust mode. Not an edit: not in the patch, not stamped, no undo |
| `check` | `ok` when the patch file and the kinds on disk are what runs |
| `layout`, `layout <op>` | the layout file as `at <op>` lines; or an op on it, answered like an op |
| `sync` | every edit so far as a `stamped <line>`, and a `missing` line for each blob whose bytes are not here, then `ok`; from then on this client also hears `stamped <line>` for each edit made here |
| `merge <stamped op>` | `ok` once the edit is in the log; `op <op>` lines go to everyone for what it changed |
| `layout merge <stamped op>` | the same for the layout: a client that said `sync` hears `layout stamped <line>` for each edit of the layout, and gives one made elsewhere back with this |
| `here <fields>` | `ok`: what this client shows of itself to the others on the engine (a name, a colour, where its pointer is, what it has chosen; the React app's fields are `name="<text>" colour=#rrggbb at=<x>,<y>\|- view=<node>\|- chosen=<node>,...`), told to every other client as `here <client> <fields>`. Not an edit: it is not written to the patch, the layout or any file, not stamped and not kept for undo, and it goes with the client: when one that said `here` leaves or its connection breaks, the others hear `gone <client>`. At most 1024 bytes with no control characters, and at most 20 a second (20 at once): more is refused and nobody hears it, so a page cannot flood the others. The engine does not read the fields; a client that shows them treats them as said by a stranger |
| `who` | `you <client>`, this client's number, then `here <client> <fields>` for each other client that said `here`, in the order they came in |
| `audio` | `audio off sounding=no recording=<n> rolling=<n> first=<yes\|no>`, or the device the patch plays on and what it has played; then, when the patch hears a sound input, an `input ...` line for it (see [Live sound](#live-sound)); then a `route ...` line for each node routed to a device of its own (see [A node on a device of its own](#a-node-on-a-device-of-its-own)) |
| `audio mute`, `audio unmute` | what `audio` says: the card is given silence, or the patch again, and every client is told `audio muted` or `audio unmuted` (see [Live sound](#live-sound)) |
| `devices` | `output "<name>" default=yes\|no current=yes\|no channels=<n> rate=<own rate> rates=<rate>,<rate>,...` for each device a patch can play on, the null device first, then an `input ...` line of the same form for each sound input; `current=yes` marks the one in use. Devices of one name are told apart as `<name> (2)`, `<name> (3)` in the order the sound system lists them, skipping a number that is another device's own name, at most one is marked the default (by the sound system's id, else the first of its name), and only rates of sample formats the engine opens are offered. Asked off the engine's thread, so a slow sound system holds up no sound, and one listing at a time: a client that asks while one is under way shares it, so a sound system that hangs holds up one thread. What the client asks meanwhile is done at once and its answers follow the listing, which is refused after 3 seconds, once 1024 lines wait behind it, or when the service stops (see [Changing devices while it runs](#changing-devices-while-it-runs)) |
| `videos` | `video <name>` for each source of live video a `video.in` can take, or `videos away <why>` when nobody can look. The first ask begins to look, so its answer may be empty; every client hears `videos changed` whenever the answer is another ([Live video](#live-video)) |
| `audio route <node> <name>`, `audio route <node>` | the `audio` lines, once the `audio.out` node `node` plays on the output `devices` last listed under that name (whole, in quotes or not), or, with no name, on the main output again; every client is told `audio changed`. Refused when nothing is played, for a node that is not an `audio.out`, and for a name the engine did not list. Kept on this computer, never in the patch (see [A node on a device of its own](#a-node-on-a-device-of-its-own)) |
| `audio device <name>`, `audio input <name>`, `audio rate <hz>`, `audio latency <ms>` | what `audio` says, once the patch plays on that device (`default`, `null`, or a name `devices` lists, in quotes or not), hears that input (`default`, `null`, a name, or `off`), runs at that rate, or runs that far ahead; every client is told `audio changed`. Refused with the reason when it cannot be done, and the device that played plays on (see [Changing devices while it runs](#changing-devices-while-it-runs)) |
| `note <node> on <key> [<velocity>]`, `note <node> off <key>`, `note <node> off all`, `note <node> bend <amount>`, `note <node> cc <controller> <value>`, `note <node> midi <bytes>`, each with `channel=<1 to 16>` and `at=<frame>` if wanted, and a note with `row=<1 to 3>` for a `keys.in`'s row outputs | `ok`: the note is played on a `keys.in` or `midi.in` node (see [Playing live](#playing-live)); to any other node only `on` and `off`, with no `at=` or `row=`, from the next block: an instrument is played by hand, beside what is wired into it, and a `timeline.track` sounds the note on the instrument it plays and never records it |
| `fire <node.port> [<number>]` | `ok`: the event trigger input is given a trigger carrying the number (1 when none is said) on the first frame of the next block, beside whatever is wired into it or followed: a looper's `record`, a transport's `play`. An input of a kind made of a patch fires each input inside that it leads to. Firing is not editing: nothing is written, kept for undo or stamped, and other clients hear only what it changes |
| `time` | `time <frame heard now> <frames made> <sample rate>`: the frames of the patch, counted from its start |
| `transport [<node>] [<verb>]` | with no verb, a status line for each `ctl.transport` (or the one named): `transport <node> playing\|paused\|stopped\|counting position=<beats> bar=<n> beat=<n> bpm=<x> meter=<n>/<d> loop=<from>-<to>\|off count=<bars> map=given\|none frame=<frame>`, true at the start of that frame of the patch. `play` (or `continue`), `pause`, `stop`, `seek <beats>` and `seek <bar>:<beat>` act at the next block and are not edits; a seek to a bar and beat (both from 1) goes there in the meters the transport has then, live changes and a tempo map's included, and is refused when that bar has no such beat. `tempo <bpm> [<ramp beats>]`, `meter <n>/<d>`, `loop <from> <to>`, `loop on\|off` and `count <bars>` are ops on its inputs, answered like an op. The node may be left out when the patch has one transport; a transport named like a request is named before one (`transport play stop`). A seek is to a beat from 0 to 100000000. A transport keeps 64 requests for its next block, and refuses one more until that block has run |
| `notes` | `notes taken=<n> late=<n> most_late_ms=<ms> waiting=<n>`, then `midi <n> "<name>"` for each MIDI input that is open; asked before the patch has a `midi.in`, it opens them |
| `missing` | `missing blob:<hash>[:name] (read by <node.port>, ...)` for each blob the patch names whose bytes are not here |
| `blobs` | `stored <hash> <size> here\|shared\|shipped\|missing "<name>" <node.port>,...` (or `-` for no reader) for each blob the patch or its song names, wherever its bytes lie, and for each file in `song.oj.blobs`: the project's library, which a page lists. The shared folder's other files are not listed, since they are other projects' bytes, and a file the patch does not name is listed but not given by `fetch` |
| `keep <hash> <size>` | `keeping <hash>`: the `blob` lines this client sends for that hash next are taken although no input names them, kept in `song.oj.blobs` and told to everyone as `kept <hash>` (a sample added to the library); `kept <hash>` at once when the file is there already. At most 256 MiB, and bytes that are not the ones the hash names are let go |
| `song sound <hash>` | `sound <hash> frames=<n> rate=<n> channels=<n> peaks="<picture>"`: what the song's `audio` node says of a WAV file kept beside the patch (or in the shared folder), read from its bytes, for a page to bring it into the song (see [The timeline](#the-timeline-a-song-beside-the-patch)). Named by its hash only; refused for bytes that are not here or that the song cannot play |
| `hear on`, `hear off` | nothing: from now on this client is told `heard "<name>" <hex>` for each note, controller and pitch bend any MIDI input sends, whether a node hears it or not; the inputs are opened if they were not. It is how the canvas sees a control a person touches, lights it, and knows a device it has no picture of |
| `plugins` | `plugin <node> <kind> starting\|running\|stopped\|missing latency=<frames> blocks=<n> late=<n> pid=<host> editor=open\|closed confined=yes\|no "<name or why>"` for each node of a plugin kind (see [Plugins](#plugins)), then `latency <frames>`: how late the patch's sound is |
| `editor-open <node>`, `editor-close <node>` | `ok`: the plugin's own editor opens in a floating window, or closes; answered once it has, and the sound does not wait for it; everyone hears `editor <node> open\|closed` |
| `params <node>` | `param <node> <index> <name> port\|more` for each parameter of a plugin node, ports and those reached by name in `more` |
| `expose <node> <name or index>`, `hide <node> <port>` | `ok`: the parameter becomes a port of the plugin kind in this patch, or goes back to `more`; everyone hears `exposed <node>.<port>` or `hidden <node>.<port>` |
| `learn <node>` | `learning <node>`: the next control touched in the node's editor that has no port gets one; everyone hears `learned <node>.<port>` |
| `unlearn <node>` | `learning <node> off`: the node stops waiting, and the next control touched with no port goes into `more` again; everyone hears `unlearned <node>`. `learning <node> already off` when it was not waiting (nobody hears anything) |
| `scan`, `scan retry <file>`, `scan retry all` | `scanning`: the plugins on this computer of the formats whose add-on is on are looked for as `oj plugins scan` does, on a thread of the service (refused when none is on). When it is done everyone hears `left-out "<file>" "<why>"` for each file left out, then `scanned kinds=<n> probed=<n> known=<n> left-out=<n>` (or `scanned failed "<why>"`), and the patch runs on the kinds found. With `retry`, the file named (its path as `left-out` said it, the rest of the line) or every file left out is probed again though it did not change. Refused while a scan runs |
| `restart <node>` | `ok`: the node's plugin host is started anew, and its nodes are given their state and values again |
| `save <node>` | the plugin's state now is kept as a blob beside the patch and `state` is set to it: answered like the op `set <node>.state blob:...`. The engine keeps it by itself soon after a person changed it (see [Plugins](#plugins)), without holding up the sound; this keeps it at once, and the engine waits for the plugin |
| `fetch <hash>` | the bytes of a blob the patch names, of a file this engine rendered, or of a result of the patch (`results`), as `blob <hash> <size> <offset> <base64>` lines of at most 384 KiB of bytes each; `refused` when they are not here, or for a file larger than 256 MiB, which is copied from where it lies. The bytes are read, checked against their hash and written out on a thread of their own, so the engine plays on while a large file is fetched: the answer comes when it is made, after the answers to what the client asked before it, and what is said to the client meanwhile comes after it (refused, as a `devices` listing is, once 1024 lines wait behind it or when the service stops). Fetches are read in the order they are asked for, as many at once as fit in 256 MiB of bytes with the answers waiting to be said, and one at a time past that: the others wait their turn and are not refused (65,536 at most for one client). A fetch whose client left is not read. Lines said to every client before the engine heard the request may come first: a client reads the answer by its `blob` word |
| `render <seconds>\|song [tail=<seconds>\|auto] [rate=<hz>] [bits=16\|24\|32f] [format=wav\|flac] [name=<file name>]` | `rendering <n> <length> tail=... rate=... bits=... format=...`: the patch as it stands is rendered to a sound file on a thread of the service while it plays on, as `oj render` would with the same settings, and kept in `song.oj.blobs`; everyone hears how far it got and what came of it (see [Rendering to a file](#rendering-to-a-file)). Refused while another render runs |
| `render cancel` | `cancelling <n>`: the render under way stops, and everyone hears `render <n> cancelled`; refused once its file is being kept, and its `rendered` line comes |
| `blob <hash> <size> <offset> <base64>` | one piece of the bytes of a blob the patch lacks, in order from offset 0. Once all have come they are checked against the hash, kept in `song.oj.blobs` and given to the inputs that name them. Bytes the patch does not lack, a piece out of order, more than 256 MiB, or bytes that are not the ones the hash names are refused and let go |
| `cancel <node>` | `ok` once the job the node runs is stopped: its worker is ended, the node keeps the outputs it had, `busy` goes to 0, nothing is kept for it, and everyone hears `job <node> stopped`. A job that waits for its worker is taken out of the line the same way. Refused with why when there is nothing to stop: no such node, a node that is not a job, a worker's node with no job running, a kind not allowed yet, or a job of a kind in the sandbox, which runs within one step of the engine and is over before a request is heard. `cancel` with no node is refused too: it never ends the service |
| `make <node> [if-ok]` | A confirm at any node: it presses every worker's job the node's wires reach, itself too (see [Jobs](#jobs), "A worker's job waits for a press"). Answered once each of them came to something, one line each, nearest first: `making <job> <what>`, then `ok`. `<what>` is `started` (a job began), `waiting` (it waits for its worker, which runs another node's job; or for a job above it in a chain; also said of a press that came to nothing within three seconds: it stays pressed and runs once it can, and the client's later answers are not held behind it), `waiting missing` (bytes it is made from are not here: it runs once they come, still pressed), `kept` (a kept result answered: no job ran), `running` (a job for these very inputs runs already: none more began), `done` (the node's outputs are for these inputs already: nothing began; change `take` for another), `waiting press` (its inputs changed before a job began, or a job above it did not make: the press is let go), `failed` (the job could not begin: its `job <node> failed` line says why), `stopped` (a `cancel` came first) or `gone` (the node was taken away). A node with no worker's job below it is answered `ok` alone: nothing to make. Each press is answered within three seconds of its own asking, however often its jobs are pressed again meanwhile. `make <node> if-ok` is the press a client sends right behind its own edit, with no answer waited for between them (Enter in a field, the card's Make): it makes nothing, refused with `why the edit before it was refused: nothing was made`, when this client's last edit (an op, `group`, `ungroup` or `inside`) was refused, or taken back because the patch could not be saved; so the inputs from before that edit are never pressed. Refused with why for no such node, a job whose kind is not allowed yet, and a press whose every node was taken away before it ran. Never passed on from another computer: a link between two pages carries no request (see [Linking two pages across computers](#linking-two-pages-across-computers)) |
| `live <node> on\|off` | `live <node> on` or `off`, then `ok`, and every client hears the same line: whether the engine presses the node by itself once its inputs rest (see [Jobs](#jobs), "A live node makes itself"). Kept on this computer only, never in the patch: it holds at once, and is written down off the engine's thread, one change at a time; the answer comes once it is written. When it cannot be written (or the file there cannot be read, which is then left as it is), it still holds while the patch is served, a `problem` line says why, and the answer is `live <node> on|off unkept`: ask again to keep it past a restart. An edit that takes a live node away, once it is kept, takes it off this computer's list too, and everyone hears `live <node> off`; an edit that was refused or taken back keeps it. Refused with why for no such node, or a node that is not a worker's job. Never passed on from another computer |
| `jobs` | `running <node> <progress> [<word>]` for each job a worker runs now, followed by `preview <node> <width>x<height> <sha256>` when it has shown a preview, `waiting <node>` for each that waits for its worker, `waiting <node> missing` for each that waits for the bytes of a blob that are not here, and `waiting <node> press` for each worker's job that waits for a press, and `live <node>` for each node live on this computer, for a client that comes in while they run. A job below another in a chain that one press reached is `waiting <node>` until the one above it is done |
| `results <node> [<count>]` | the kept results the node made in this patch, newest first, 16 unless a count up to 64 is asked: `result <node> <key> at=<unix seconds> seconds=<s> kind=<kind> in.<port>=<value> ... out.<port>=<value> ... via.<port>=<node>.file:blob:<hash> ...`. A number and a colour are written as in a patch, a text quoted as in a patch, a picture as `picture:<hash>:<width>x<height>`, other bytes as `<type>:<hash>:<length>`, an empty picture as `picture:-`. `key` is what the result is kept under. A `via` word says that a picture input came from a `picture.file` node and which file it read. `pixels <hash>` shows such a picture, and a client goes back to a result by setting the node's inputs to what the line says, with ordinary ops (see [A node's earlier results](#a-nodes-earlier-results)) |
| `results keep <hash>` | `keeping <hash>`: a picture a result of this patch holds (or its other bytes) is kept in `song.oj.blobs` as a PNG file (the bytes as they are), made on a thread of its own; everyone hears `kept <blob> <hash>` once it lies there, and the client that asked hears `problem ...` when it could not be kept. A `picture.file` set to `blob:<blob>` then gives that very picture (for a picture of at most 4096 a side), also after the history has let the result go. The PNG file is written under a new name of its own and moved into place, never through a link. Refused for a hash no result names, and while another picture is being kept (one at a time) |
| `hash <node.port>` | `hash <node.port> <sha256>`: the hash of the bytes a picture, text or bytes output holds now, as a result's line names an input (`picture:<hash>:...`), or `hash <node.port> -` when it holds none; refused for a number or a colour. A client compares it with a take's input to know that going back to the take costs nothing. Bytes not hashed before are hashed on the thread that answers `fetch`, as they were when asked, and the answer comes in its turn, after the answers asked for before it; the last four hashes made are kept. The bytes that hashes not made yet hold are bounded (256 MiB, each output's bytes counted once): past that a `hash` is refused until they are answered |
| `pixels <hash>`, `pixels <hash> <longest side>` | `pixels <hash> <width>x<height> <base64>`: a picture a result of this patch holds (`results`) or a node's latest preview, made smaller as `pixels <node.port>` makes it. Refused for a hash neither names |
| `stop`, `bye` | end the service, or the conversation. `stop` takes nothing after it: `stop <node>` is refused, and the service goes on |

To every client the engine also says `op <op>` for each op it took from anyone, `failed <reason>` when a node fails, `print <node> <text>` for a `ctl.print`, `layout <op>` for each op on the layout, `inside <kind> <op>` (or `inside <kind> layout <op>`, a port line, or `remove ...`) for each change made inside a kind, `kinds changed <kind>` when the engine wrote a kind's files (a group, a port changed inside), so that a client reads `kinds` again, `missing blob:<hash>...` once for each blob whose bytes are not here, `live <node> on|off` when a node was made live or not on this computer, `audio muted` and `audio unmuted` when a client muted the sound or gave it back, `audio changed` when the device, input, rate or latency changed (asked for, or because an output or input was lost, stood in for or opened again), `reloaded` when it took over a patch file that something else changed, `problem <reason>` when a file on disk, the sound device or a MIDI input could not be used, `underrun <times> <milliseconds>` when the sound card was given silence because the engine was late, `stopped <node> "<why>"` when a plugin node stopped, `editor <node> open|closed` when a plugin's editor opened or closed, `edited <node> <op>` with the op that undoes what a person just did in a plugin's editor, `exposed <node>.<port>`, `hidden <node>.<port>` and `learned <node>.<port>` when a plugin kind's ports change, `unlearned <node>` when a client took a `learn` back, `left-out "<file>" "<why>"` and `scanned ...` when a scan a client asked for is done, `note <text>` for what a plugin node has to say once (a plugin that is missing, native code that runs), `played <node> <note>` when another client played a note or moved the sustain pedal (`played midi:<n> <note>` for a MIDI input), `transport <node> ...` (the status line above) when a transport's motion, place, loop or map changed, and at most 30 times a second when only its tempo or meter did, `midi opened <n> "<name>"` and `midi closed "<name>"` when a MIDI input comes or goes (`midi here <n> "<name>"` for one that was plugged in before the engine began to look), `kept <hash>` when bytes a client sent with `keep` are beside the patch, `render <n> progress ...`, `render <n> note ...`, `rendered <n> ...`, `render <n> failed "<why>"` and `render <n> cancelled` for a render a client asked for, `job <node> waiting` (once, when a job begins to wait for its kind's worker, busy with another node's job), `job <node> waiting missing` (once, when a job begins to wait for the bytes of a blob that are not here; see [Jobs](#jobs)), `job <node> waiting press` (once, when a job of a kind that costs a run begins to wait for a press: nothing kept answers its inputs), `job <node> started`, `job <node> progress <0 to 1> [<word>]` (at most ten times a second for each job, a new word at once), `job <node> preview <width>x<height> <sha256>` (at most once a second for each job, read with `pixels <sha256>`), `job <node> done ran|kept <seconds>`, `job <node> failed "<why>"` and `job <node> stopped` for each job a worker runs or a kept result answers (a failure is also said as `failed ...`, as before), `allowed <kind>` when the person allowed a worker kind while the patch runs, and `here <client> <fields>` and `gone <client>` for another client's presence (see `here`).

`kinds changed comfyui` says that the workflows of ComfyUI changed: a client reads `kinds` again.

### A node's earlier results

Every picture a job node makes in a served patch is kept for that node, with the inputs it came from, so that a client can show the takes and go back to one. Nothing has to be saved.

- **Where.** Beside the patch, in `song.oj.results/`: a file `index` with one line for each result (the line `results` gives), and the pictures and other bytes those lines name, one file each, named by the SHA-256 of their bytes. It belongs to the patch and outlives the engine: it is read again when the patch is served again. It is not the shared folder of kept results (`~/.cache/openjammer/results`), which may be cleared at any time, and not `song.oj.blobs`, whose files the patch names.
- **What.** A job that ran adds a line. A job answered from kept results adds one only when the node has none for that result yet: going back to an earlier take does not move it. A job that failed or was stopped adds nothing. Inputs that are pictures are kept too, so a reference can be shown; a text input is written into the line. A picture input that a `picture.file` node gave says so: `via.image=photo.file:blob:<hash>` names the node and the file it read.
- **Bounded.** At most 64 results a node: the node's oldest leaves when a new one comes. At most 512 MiB of pictures and bytes for the patch: the oldest results of any node leave until it fits, the newest always stays; a single result larger than that is not kept (clients hear `problem ...`). A file no line names any more is removed with the line, and nothing else in the folder is.
- **Off the engine's thread.** A result's files are hashed and written, and the index replaced, on a thread of the history's own, so a finished job does not hold up the sound; `results` lists it a moment later. The last `pixels <hash>` answers (up to 64, of a side up to 256) are kept in memory.
- **Careful with a folder from someone else.** A `song.oj.results` that is a link, or not a folder, is neither read nor written. Files are written under a fresh name made for them (never through a link) and moved into place, only regular files of a bounded size are read, and a hash is taken from a result's `<type>:<hash>:` values only, never from inside a quoted text.
- **Going back.** `results gen` says, say, `in.prompt="a red boat" in.take=2 via.image=photo.file:blob:<hash>`; the client sets `gen.prompt` and `gen.take` to those, and `photo.file` to `blob:<hash>`, with ordinary ops, one undo step, and the kept result answers at once: no job runs. An input that was wired is not set (a `via` word says which node to set instead); a `bytes` input is set back with `blob:<hash>` when its bytes are in `song.oj.blobs`. `oj blob gc` keeps the files `via` words name.
- **It travels with the patch.** When the shared folder of kept results does not hold a result (another computer, or a folder that was cleared), the history beside the patch answers for it: going back to a take costs nothing wherever the patch went. A history from someone else answers only for the inputs its lines were kept under, with files checked against their hashes.
- **Keeping a take.** `results keep <hash>` keeps a take's picture in `song.oj.blobs` as a PNG file, so it stays when the history lets the result go, and a `picture.file` node can start the next picture from it.
- Only a served patch keeps a history: `oj render` and `oj make` write none.

- An op that would not compile is refused and changes nothing. The patch that last compiled keeps running whatever arrives.
- The engine follows the files. Save the patch in an editor, or run `oj op` on it, and the engine takes the new file over; if it does not compile, the engine says why and keeps running the patch as it was. Edit a kind's `kind.rs` and the rebuilt kind takes the place of the old one between two blocks. Kinds are built on a thread of their own, so the patch does not wait for the compiler.
- A node that is still there after an edit keeps its state, what its outputs last held and the beat of its clock. A rebuilt kind's nodes keep their state when the new `State` has the same size; a module that exports `oj_kept(state)` is then called with each such state's address before its first run, to redo what it does once for a node (a `kind.sig` runs its `once` blocks again). A node that is deleted and added again starts new.
- The socket file is for its owner alone. `--tcp 127.0.0.1:0` listens on a TCP port of this computer instead, for systems without socket files: `song.oj.sock` is then a small file holding the address and a secret word that a client must say in its greeting, so a web page that posts to the port is turned away. The engine refuses to listen on any address that is not this computer's own.
- **A page in a browser** comes in over WebSocket: `oj serve song.oj --ws 127.0.0.1:0` opens a second door and writes its address and a secret word into `song.oj.ws`, a file for its owner alone. The page says the same lines, one text message each, and starts with `hello oj 1 <word>`; whoever opens the page gives it the address and the word, because a page cannot read the file. A page without the word is turned away, and so is one that reached the door under a name that is not this computer's.

  ```js
  const ws = new WebSocket("ws://127.0.0.1:41234");
  ws.onopen = () => { ws.send("hello oj 1 " + word); ws.send("watch lfo.value"); };
  ws.onmessage = (m) => console.log(m.data);   // "ok oj 1", "value lfo.value 0.42", "ok", ...
  ```
- A served patch is heard only with `--play` (see below). Without it, its sound is made and let go. Values, colours, texts, pictures and jobs are live either way. A job in the sandbox (`picture.plasma`) holds the engine while it runs; a worker's job runs beside it (see [Workers](#workers)).
- **A worker that is not allowed yet** does not keep the patch from being served, or a node of its kind from being added: the node is there, and each of its jobs fails with the line that says how to allow it (`... allow it with: oj grant <kind>`). The engine looks at the grants file as it looks at the pins: once the person allows the kind (`oj grant`, or the desktop app for them, see [Allowing a worker from an app](#allowing-a-worker-from-an-app)), every client hears `allowed <kind>` and the kind's nodes run, with no restart. `oj render` and `oj make` still refuse such a kind before anything runs.
- **Ctrl-C or SIGTERM** ends a served patch as `stop` does: its workers are ended and its socket file is taken away.

### Rendering to a file

A served patch renders itself to a sound file when a client asks, while it plays on: this is how the app exports a song.

```bash
oj tell song.oj render song tail=2 bits=24 format=flac name=First_light --listen 60
```

```
rendering 1 song tail=2 rate=48000 bits=24 format=flac
ok
render 1 progress 0.412 41.20
rendered 1 blob:6f0c...:First_light.flac "/home/me/music/song.oj.blobs/6f0c..." seconds=102.000000 main=100.000000 frames=4896000 rate=48000 channels=2 bits=24 format=flac bytes=19033472 peak=0.912345 peak_db=-0.80 clipped=0
```

- **What is rendered.** The patch as it stands when asked, and the song beside it (refused while a save of the song is being read: ask again), with the `kind.rs` of each kind it runs as the file was when asked, started afresh as `oj render` starts them: the render is not a recording of what the engine plays, and what the engine holds as it runs (its nodes' state, notes held, where its transport is) is not in it. The same request on the same patch gives the same bytes as `oj render` with the same options, every time (`oj/tests/render.rs` holds it to that).
- **The length.** A number of seconds, or `song`: until the transport the song's tracks follow (or the patch's one transport) plays the end of the song's last clip, muted ones too, on the frame it plays that beat on. The transport plays the song once: its loop, its count-in and its `click` (the metronome) are for practising and are left out, and it needs no `autoplay`. Only the patch's `timeline.track` nodes that are tracks of the song choose the transport. A song that cannot be read (said with what is wrong with it), a song with no clip, a patch with no transport, a transport that the patch stops or seeks back before the end is refused with why, as `render <n> failed`. Then the tail: so many seconds more (`tail=0` when not said), or `auto`, until the sound has stayed below -84 dB of full scale for a quarter of a second, and at most 30 seconds, ending on the block that finds it so (the old app's tail). A length shorter than a frame is refused, and so is a length and a tail of seconds longer together than a file holds, before anything runs. `oj render --seconds` reads its number as the request does, to the last digit.
- **The file.** `rate` is the patch's own when not said (it renders at any rate from 8000 to 384000 Hz; nothing is resampled, the patch runs at that rate). `bits=32f` (the default) writes the engine's 32-bit floats as they are, `24` and `16` whole numbers held to full scale; 16 bits get triangular dither of one step from a fixed seed, so they are the same each time. `format=wav` (the default) or `flac`, 16 or 24 bits, which `oj` writes itself: constant, fixed-predictor and verbatim subframes with Rice codes, about half a WAV's size, and the samples' MD5 in its header. A render is as many channels as the patch's `audio.out` nodes are (one or two). A WAV whose sound is an odd number of bytes (mono 24 bits) ends with the pad byte RIFF asks for. `oj render --rate` takes the same rates.
- **Where it goes.** Into `song.oj.blobs`, the folder beside the patch where its stored bytes and recorded takes lie, as a file named by its SHA-256, and nowhere else: a client cannot name a folder or a path (`name=` is a name for people, which the `blob:` constant carries: letters, digits, `.`, `_` and `-`, not starting with `.`, the patch's name in those letters when it is left out; `out=` and the like are refused). The `rendered` line gives the constant and where the file lies, said whole, for a program on this computer to copy it where the person wants it, and `fetch <hash>` gives its bytes to a page. `blobs` lists it with no reader.
- **What is said.** `render <n> progress <0 to 1> <seconds made>` at most five times a second (a song's share is a guess until its end is reached), `render <n> note "<text>"` for what the render has to say (bytes the patch names that are not here, a plugin that is missing, a node that failed, the latency left out, an `audio.in` that heard silence), then `rendered <n> blob:<hash>:<name> "<path>" seconds=<length> main=<seconds before the tail> frames=<n> rate=<hz> channels=<n> bits=<b> format=<f> bytes=<size> peak=<largest sample> peak_db=<dB of full scale, -200 for silence> clipped=<samples above full scale>`; or `render <n> failed "<why>"`. Every client hears them, so a second page sees an export under way.
- **Never on the audio thread.** The render builds its own engine from a snapshot of the patch, on a thread of its own, and holds nothing the engine or the card's callback waits for; the card hears no gap (`oj/tests/render.rs` counts underruns on the null device while two minutes render). It does take a processor core while it runs.
- **One at a time.** A second `render` is refused while one runs, from any client; `render cancel` stops it between two blocks, and a service that stops cancels it.
- **What a render does with live things**, as `oj render` does: an `audio.in` hears silence, and says so (the request takes no input file); a plugin runs in a host of its own beside the live one, and every block is waited for, however long; a worker's job runs, under the same grants, and is waited for; notes played live and MIDI devices are not heard. A take an `audio.recorder` makes in a render is let go.

### Live sound

```bash
oj devices                              # where a patch can play
oj serve song.oj --play                 # on the default sound card
oj serve song.oj --device "USB Audio" --latency 20
```

- **Sound is asked for.** `oj serve` alone plays nothing, as before: agents, tests and the canvas start engines that nobody should hear. `--play` plays on the default output, and `--device <name>` on the one `oj devices` lists under that name (a part of the name is enough). On Linux the list has one entry per thing that sounds, by a name a person would know (`Built-in speakers or headphones`, `M4 (USB)`, the name of the screen), instead of ALSA's many per card; ALSA's own names work too. A device that cannot be opened stops `oj serve` with the reason; it does not fall back to silence.
- **The engine runs ahead of the card.** It makes blocks of 64 frames and puts them on a ring that the card's callback reads. `--latency` says how far ahead, in milliseconds (40 when not said, 1 to 2000), but never less than a period of the card and one block: 128 frames, 2.7 ms at 48 kHz, for periods of 64. The card asks for about a quarter of it at a time. A thread that does nothing else makes the blocks, woken by the callback when there is room for one (`oj/src/stage.rs`). The callback only copies what is ready: it takes no lock, makes no memory and never waits for the engine.
- **Late is silence, not a stall.** When the ring is empty the card plays silence. The engine counts it and says `underrun <times> <milliseconds>` to every client, at most once a second. A request that holds the engine longer than the latency is heard as a gap: a job, or an op that adds a kind the patch did not use yet (its module is compiled then, about 10 ms in a release build). Setting values, wiring and adding nodes of kinds in use take a few milliseconds.
- **The rate is the card's.** A patch has no rate of its own: it runs at the rate it is served at. With `--play` that is the device's own rate, or `--rate` if you say one; a device that cannot play at that rate is refused with the rates it can. Nothing is resampled.
- **Channels.** The `audio.out` nodes are summed, as in a render. A mono patch is heard on the first two channels of the card, a stereo patch on left and right, and a card with one channel hears the mean of the two. Further channels are silent.
- **Levels.** Each `audio.out` node has `volume` and `mute` inputs and four meter outputs, `peak_left`, `peak_right`, `rms_left` and `rms_right`, measured over a thirtieth of a second after the fader: `oj tell song.oj watch out.peak_left` follows one. They are part of the patch, set and merged like any input, and a render honours them as a served patch does.
- **Nothing too loud reaches the card.** A sample that is not a number becomes silence. Up to 0.9 a sample is untouched; above it a soft curve bends it towards full scale, which it never reaches. A page does the same (`oj_heard`).
- **A device that goes away** is opened again, and so is the default output when it changes under a patch that plays on the default. The patch keeps running meanwhile. It is looked for on a thread of its own every second, and tried there on silence before the patch moves to it, so a sound system that is stuck, or was ended, holds up nothing: the patch, its clock and its notes go on on a stand-in. One that comes back at another rate takes the patch to that rate, once no take is recorded and no transport plays.
- **Muting is not stopping.** `audio mute` gives the card silence while the patch runs on, so values, notes and `time` go on, and `audio unmute` gives it the patch again; the change is a ramp over one block, so it does not click. Every client is told `audio muted` or `audio unmuted`, so two canvases show the same. `--muted` starts an engine muted: a canvas's Start button unmutes it. It is the performer's hold on the whole card and is not part of the patch, unlike the `volume` and `mute` inputs of an `audio.out`.
- `audio` answers `audio device="..." rate=48000 channels=2 period=256 ahead=1920 latency_ms=40.0 asked_ms=40.0 played=<frames> underruns=<times> silent=<frames> longest=<frames> held_ms=<ms> muted=<yes|no> sounding=<yes|no> recording=<n> rolling=<n> first=<yes|no>`: the frames played, the silences, the longest silence, the longest that the sound had to wait for a request, `latency_ms` the lead the ring gives and `asked_ms` the latency asked for (the card's period can make the lead longer), and whether the patch is in use: `sounding=yes` when sound above -80 dB reached the card in the last two seconds, counted from when the ring it was put on plays it out, also after a move to a card with a shorter ring (a muted card is quiet), `recording` the takes `audio.recorder` nodes are recording, `rolling` the transports that play or count in, and `first=yes` when the thread that makes the sound is run ahead of other programs. With no card the line is `audio off sounding=no recording=<n> rolling=<n> first=no`. The desktop app installs an update only when all three say no.
- **Sound comes first.** The threads that carry sound (the one that makes the blocks, the cards' and each plugin's) are run ahead of every ordinary program: `SCHED_RR` on Linux, given by RealtimeKit where the account may not ask for it itself, and the systems' own ways on Windows and macOS. One that runs 50 ms without a pause lets them all go on at ordinary priority for five seconds, since the kernel ends a process whose real-time thread never pauses (`oj-wire/src/first.rs`). `audio` says `first=no` when the computer gives no such priority.
- **No sound card here.** `--device null` takes sound at the rate a card would and plays nothing, and `--capture FILE.wav` writes what it took when the service ends (at most ten minutes). The tests use it: what the null device takes is, sample for sample, what `oj render` gives for the same patch, and a file heard with `--input-file` reaches the capture sample for sample.
- **Sound in.** `--input default` (or a name `oj devices` lists after `input`, or `null`) lets the patch's `audio.in` nodes hear a sound card's input, at the patch's rate; `--input-file FILE.wav` plays a file in time in its place, and `oj render --input-file FILE.wav` hears one offline, sample for sample. The engine takes a block of the input before each block it makes and keeps about one period of each device and a block in hand (14 ms at 48 kHz by default), so the round trip is that plus the output's latency. An input and an output on two devices run on two clocks: the engine keeps the input's ring at the level it found and follows the drift by reading up to half a percent faster or slower, interpolating, and reads frame for frame whenever the level is where it should be, so one clock passes every sample untouched; a file or the null input with the null device, or none, is on the computer's clock with the engine and is never read faster or slower. A held-up engine leaves out what piled up rather than keep the delay, and a device that goes away is stood in for and looked for again every second. `audio` answers a second line, `input device="..." rate=... channels=... period=... behind=<frames> latency_ms=... taken=... dropped=... short=... skipped=... drift_ppm=...`. See `oj/host/audio.in/README.md` and `examples/listen.oj`.
- `--or-default` lets a device, rate or input that cannot be opened or started at the start give way: the patch plays on the default device at its own rate, or hears no input (a service that only hears, with no `--device`, too), and each client is told why in a `problem` line as it comes in. The device that was asked for is looked for every two seconds, and the patch moves to it once it is there, unless a client chose another meanwhile. With no card at all the patch runs all the same: `audio` says `device="No sound card"`, each client hears `problem No sound card found. Plug one in and it plays.`, and it plays, and hears the input asked for, once there is one. With it the card is started before its ring is filled, so that one that opens and does not start is found while the patch's rate is still free. A `--capture` that cannot be written never gives way: the service does not start. Without the flag such a service does not start either.
- **Sound cards are a build option.** They come through `cpal` behind the `cpal` feature, which is off by default because on Linux it needs the ALSA headers: `sudo apt install libasound2-dev`, then `cargo build --release --features cpal`. Without it `oj devices` lists only `null`, and `--play` says how to build it.

### Changing devices while it runs

A running service lists the devices with `devices` and moves to another one with `audio device`, `audio input`, `audio rate` and `audio latency`, without stopping and without losing anything of the patch: its values, its nodes' state, the notes held, its clients and its undo all stay.

```bash
oj tell song.oj devices
oj tell song.oj audio device "USB Audio"     # a part of the name is enough
oj tell song.oj audio rate 96000
oj tell song.oj audio latency 10
oj tell song.oj audio input default          # or off
```

- **Opened first, let go after.** The new device is opened before the old one is let go, so a name that is not there, a rate it cannot play or a latency out of range is refused with the reason and nothing changes, not even for a moment. Then the old card's callback fades what it plays to silence over 5 ms, whatever the latency, and the card is halted once it has taken the faded sound and asked for more (the engine waits a quarter of a second at most); what its ring held past the fade is not played. It is halted, not let go: it is let go, and a `--capture` it keeps written, only once the new card plays. The new card is started, the patch moves to it (to its rate too) only once it has, the engine fills its ring, and the sound fades in over its first block. No block of the patch runs between the checks and the move, so a take or a transport start asked for just before is heard at the new rate. What is heard is a short silence with no click on either side. A `--capture` that cannot be written as the null device is let go is said to every client as a `problem`.
- **A device that opens and does not start** (one another program holds, say) gives way: the old card, which was halted and kept, starts again as it was, at the rate the patch runs at, a `--capture` going on in the same file; the request is refused with both reasons (`... it plays on null again`), and every client hears `audio changed`. The patch, its plugins and its input were not moved: they play on as they were. Should the old one not start again either, a stand-in keeps the patch's time at that rate and the old one is looked for every second, as for a device that was lost.
- **A device that stops asking.** A card that plays and has asked for no sound for a second (three once it was just started) is opened again as one that was lost is, and every client hears `problem the sound device <name> stopped asking for sound: it plays on <name> now`.
- **The period on Linux** is never below 64 frames at 48 kHz (128 at 96 kHz): PipeWire wakes a program for no fewer, and one that asked for less played once and then fell silent. So `--latency 3` keeps about 5 ms ready there. A card behind ALSA's mixer has one period only, often 1024 frames: it is opened with that one, and `audio` says the latency it comes to.
- **The rate.** Without `audio rate`, a new device plays at the rate the patch runs at, or at its own when it cannot; with it, at that rate or not at all. At a new rate every node keeps its state and is told the rate from its next block, so a kind that reads `sample_rate` as it runs follows at once; each clock's next tick stays as far away in seconds; plugins are started again at the new rate with the state and values the patch gives them, what they hold being kept first (see [Plugins](#plugins)); and a paused transport goes back to its start. Frames are still counted from the start of the patch, so `time` goes on. The rate does not change while a take is being recorded (a take is at one rate) or a transport plays or counts in: that is refused with the reason. A new device at the same rate, or another latency, is taken at any time, a take going on through it. A take still being made when the rate changes still comes out of its recorder's `take`, made by the same thread as every take of that recorder, so takes come out in the order they were recorded whatever their rates. Nodes that keep sound of the old rate start again from silence: a convolution's tail is not played on at the new one. The rate is 8000 to 384000 Hz.
- **The input** is opened at the patch's rate. At a new rate it is opened again, and started, before anything is let go; an input that cannot follow the new rate refuses the change. At the same rate it is kept, with what it has read, a file's place in it too, and learns the output's new period. `audio input off` hears no input any more (the `audio.in` nodes hear silence), and `audio input <name>` works on a service started without `--input` too.
- **What is chosen is the device.** The device, rate and latency chosen are what the engine opens again when that device is lost and comes back, and a choice of `default` follows the default as `--play` does. The engine does not remember a choice past its end: whoever starts it says it again with `--device`, `--input`, `--rate` and `--latency`. The desktop app does this (see [In the desktop app](#in-the-desktop-app)).
- **The null device** is a device like any other here: `audio device null` plays nothing at the rate the patch runs at, and a patch on it can move to a card. What `--capture` took is written when the null device it was named for is let go, and a device chosen later captures nothing.
- **Not allowed.** A service without `--play` or `--device` has no card to move, and says so. The card's callback is not changed by any of this: it still takes no lock, makes no memory and waits for nothing, and a new ring is made on the engine's thread before the new card starts.

### Live video

`video.in` is a camera, or the picture another program sends, and `video.out` a picture other programs can take ([`video.in`](oj/host/video.in/README.md), [`video.out`](oj/host/video.out/README.md)). Openjammer speaks the way of the system it runs on, so one node reaches every program that does:

| System | How | State |
|---|---|---|
| Linux | PipeWire: every camera, and a camera of our own that OBS and browsers take | works |
| macOS | every camera (AVFoundation), and Syphon: Resolume, TouchDesigner, OBS, MadMapper and most programs for visuals | works |
| Windows | every camera (Media Foundation), and Spout: Resolume, TouchDesigner, OBS with its Spout plugin and most programs for visuals | works on x86-64 |
| a page | the browser's cameras, once the person allows it | works; nothing goes out from a page to other programs |

- **A process a node.** `oj-video` (the crate of that name) speaks to the system; `oj` starts one for each node and hands frames over its standard input and output. A driver that hangs or crashes stops one picture, never the sound, and is started again. The engine takes the newest frame 60 times a second at most and waits for none. It is found through `OJ_VIDEO`, else beside `oj`. Safe Mode starts none.
- **A build option on Linux.** PipeWire is behind `oj-video`'s `pipewire` feature, off by default because it needs headers: `sudo apt install libpipewire-0.3-dev libclang-dev`, then `cargo build --release -p oj-video --features pipewire`. The installers have it, and `bun native` builds it. Without it the nodes say that there is no live video.
- **Built in on macOS and Windows.** Their sources are compiled into `oj-video`, so there is nothing to install: Syphon's lie in [`oj-video/vendor`](oj-video/vendor/README.md), Spout's come with the crate `spout2-rs`. Frames go through the processor's memory, not from one graphics card texture to the next, since they come from a pipe and go into one.
- **Tests.** `cargo test -p oj-video` on macOS and Windows sends a picture from one process to another through Syphon or Spout, and CI runs it there. CI has no camera, so the cameras of macOS and Windows are only built there.
- **In a page** the main thread holds the cameras (`src/core/web/webCameras.ts`), since a browser gives them to nobody else: one stream a camera, shut with its last node. Frames go to the worker that makes the pictures, the next one once the last was taken (`oj-web/src/camera.rs`).
- **`oj devices`** lists the sources too, each after `video`.
- **What it costs.** Passing frames on costs next to nothing. Kinds that work on every pixel run beside the sound (see [Pictures beside the sound](#pictures-beside-the-sound)): when they take longer than a frame lasts, fewer frames come, and no sound is lost. Measured on a shared 4-core cloud machine, one `picture.blend` takes 3 ms at 640x360 and 13 ms at 1280x720.

### A node on a device of its own

Each `audio.out` node can play on an output of its own: a click or a cue on the headphones while the mix plays on the speakers. A node with no route plays on the main output, the device the patch is served on, exactly as before.

```bash
oj tell song.oj devices                          # the names to route to
oj tell song.oj audio route click "Headphones"   # the name as listed, whole
oj tell song.oj audio route click                # back on the main output
```

- **Named as listed.** A route names an output as the last `devices` listing named it, whole: not a part of a name, not a path, not a name the engine has not listed. The device is opened by that whole name only, also when it is looked for again and when a route is taken up at the start: a card that answers to a part of it (`USB Headphones` for `Headphones`) is not played on. Nothing is played without `--play` or `--device`, and then a route is refused. A route to the device the main output plays on is heard on the main output, mixed with the rest; it plays on a device of its own again when the main output moves away from it.
- **This computer's, not the patch's.** Routes are kept in `~/.config/openjammer/routes` (`OJ_ROUTES`), one line each, the node, the device and the patch's full path, as live nodes are kept, and taken up again when the patch is served again, before its first block is made, so that a routed node is not heard on the main output at the start. A route is written down each time it is asked for, so one that could not be written is written when it is asked again; a service that stops waits a few seconds for what it was asked to write. A patch never says where its nodes play: a copy of it, someone who merges with it, or a page linked to it ([Linking two pages across computers](#linking-two-pages-across-computers)) never moves a node to a device, since a link carries only stamped edits. A route is not an edit and is not in undo.
- **Opened and let go off the engine's thread.** Each device a route needs has a thread of its own that opens it, starts it once the engine has filled its ring, asks four times a second whether it is still there, and, when it is let go, fades it out over 5 ms and stops it. Asking a sound system for a device can take longer than the main ring holds, so the engine never does: it only hears what the thread says, and never waits for it. The main card, its ring and its callback are not touched: a patch with no route makes no side device and runs exactly as it did, and opening or losing a side device is not heard on the main output (`oj/tests/sound.rs`).
- **Two clocks.** The engine makes blocks on the main card's clock, and the other card plays on its own, maybe at another rate; two clocks are never quite the same. So each routed node goes on a bus of its own, and the engine itself writes that bus to the other card's ring at the card's rate: it resamples each block by the ratio of the two rates (four-point Catmull-Rom), corrected by how fast the card's clock is found to run, by at most half a percent. It keeps the ring at a level: the latency asked for, a burst of the main card and a little to spare. The level is measured after each block, counting what the card has played of its last period since its callback took it, so that it is as smooth as the two clocks; a level off by more than two blocks is taken back in about half a second, and the drift is learnt in a second or two. At one rate on one clock nothing is corrected and every frame is passed as it was made. The other card's callback is the main card's: it copies what is ready, takes no lock, makes no memory and waits for nothing. Too little is silence, counted as `underruns`; a block that does not fit is left out whole, never half written, and counted as `dropped`; a ring far above its level after the engine was held up leaves blocks out until it is back (`skipped`) rather than keep the delay.
- **Unplugged.** The thread finds the device gone, stops it, and looks for it every second; every client hears `problem the sound device "<name>" was lost: what is routed to it is silent until it is back` and `audio changed`. Meanwhile the nodes routed there are silent, not moved to the main output: a click meant for headphones never reaches the speakers. When the device is back it is opened again, at whatever rate it has now, and plays (`problem the sound device "<name>" is back` once it plays, `audio changed`). A device that cannot be opened when it is routed, or opens and does not start, is treated the same way, each time: it is away, and its problem is said once while it stays away for one reason.
- **Latency.** `audio` says one line for each route, after the main one: `route <node> device="<name>" state=playing rate=<hz> channels=<n> period=<frames> latency_ms=<ms> played=<frames> underruns=<times> silent=<frames> dropped=<frames> skipped=<frames> drift_ppm=<ppm> sounding=yes|no`, or `state=opening`, `state=away` (not there, or it did not start), `state=main` (it is the main card) or `state=off` (nothing is played). `latency_ms` is the level the ring is kept at, measured: the latency asked for plus a burst of the main card and two blocks, about 5 ms more than the main output's lead at the default 40 ms. A cue heard there is that much later than the mix, plus whatever each card adds of its own. `drift_ppm` is how much faster the card's clock runs than the main one's. The `sounding` of the `audio` line counts the side cards too.
- **The rest follows the main output.** `audio mute` silences the side cards too, with the same ramp. At a new rate, a new latency, or a main card with another period, they are opened again, with rings sized for it. When the main output moves to another card, the routes follow it before the new card's ring is filled: a node routed to the old card, heard in its mix, is never heard on the new one.
- **A render** has no devices: `oj render` and a render a client asks for mix every `audio.out` node into the file, as they always did, routed or not. A `--capture` of the null device holds what the main output played, so a routed node is not in it.
- **Tests.** With `OJ_TEST_DEVICES` set the engine also lists `null-44100` (44.1 kHz), `null-96000-fast` (96 kHz, its clock 0.2% fast), `null-48000-slow` (0.2% slow), and `null-plug`, which is there while the file `OJ_TEST_PLUG` names is. With `OJ_TEST_CAPTURES` naming a folder, the first three write what they took there as `<name>.wav` when they are let go. `oj/src/side.rs` plays two clocks in simulated time; `oj/tests/sound.rs` serves a patch on them.

### Playing live

```bash
oj serve examples/keys.oj --play --ws 127.0.0.1:0 &
oj tell examples/keys.oj note keys on 64 0.9
oj tell examples/keys.oj note keys off 64
```

A person plays a served patch from a MIDI controller, from the keys of the computer in [the canvas](#the-canvas), or from an agent. Two host kinds are where notes come into a patch:

| Kind | Where the notes come from | Inputs | Outputs |
|---|---|---|---|
| `keys.in` | clients, with `note` requests | `channel`, `cc` | `notes`, `bend`, `wheel`, `sustain`, `control`, and `row1` to `row3`: the notes sent with `row=1` to `3`, one row of the computer's keyboard each |
| `midi.in` | MIDI inputs of the computer, and clients | `device`, `name`, `channel`, `cc`, `map` | `notes`, `bend`, `wheel`, `sustain`, `control` (no rows), and `k1` to `k8`, `f1` to `f4`, `p1` to `p8` as its `map` gives them |

- `notes` gives each note-on and note-off on its frame. `bend` is the pitch bend from -1 to 1, `wheel` the modulation wheel (controller 1), `sustain` the pedal (controller 64) as 0 or 1, and `control` the controller that the input `cc` names (74 when not set), each from 0 to 1. `channel` 0 takes every MIDI channel and 1 to 16 one only. `device` 0 takes every input, and 1 and up the input of that number in `oj devices`, which lists them by name: pull one out and those after it move up. `name` chooses one by its name instead and keeps it whatever its number (a part of the name is enough), and wins over `device`.
- `map` gives the outputs `k1` to `k16` (knobs), `f1` to `f8` (faders), `p1` to `p16` (pads) and `b1` to `b8` (buttons) a control each: `k1=74` a controller, `p1=n36` the velocity of a key while it is down. An entry can also say a channel, that the knob is endless, the range it gives and what it gives until it is first moved, so a knob drives a cutoff with one wire: `k1=74@2r1:200..8000x~440`. `oj/host/midi.in/README.md` has the whole grammar. The canvas writes the map as a person wires a control.
- `audio.poly` is the shipped kind to play with: up to eight voices that are held while their key is down, with `bend` and `sustain` inputs. `examples/keys.oj` wires one behind a `keys.in`.
- **Playing is not editing.** A `note` is not an op: it is not written to the patch file, not answered with an `undo`, not stamped and not merged, so a performance never fills the file or the undo history, and two people who merge a patch do not replay each other's playing. `oj link` does not pass notes either: each engine is played where it is heard, and a note sent on to another engine would arrive a network trip late, or twice in a ring. What is played is said to the other clients as `played <node> <note>`, so a second canvas or an agent sees it and can play it elsewhere on purpose.
- A note goes to one node by its id, as `wah/keys` inside a kind made of a patch. A page that is closed with keys down lets them go, and so does a MIDI input that is pulled out. Any other client may leave while its note sounds: `oj tell <patch> note keys on 60` holds the key until `note keys off 60` is told. `note <node> off all` and controllers 120 and 123 let every key go.
- **No edit leaves a note on, and none cuts one that is still played.** The engine counts the keys held on every wire of notes. Where a wire is pulled, or the node that plays it deleted, the instrument is given the note off on the first frame after the change, whether a keyboard, a track, an arpeggiator or a sequencer held it. Where a node is put into the middle of the wire instead, the key sounds on until the hand lets go.
- `note <kit> on 36 0.9` to an instrument, or to any node with one input that takes notes, plays it by hand: no keyboard has to be wired to it. Nothing is written to the patch, and what is wired there sounds beside it. A page that is closed lets its keys go.
- `note <track> on 60 0.4` to a `timeline.track` node sounds the key on the instrument its `notes` lead to, from the next block, as the piano roll does when a note is drawn: it is never recorded, armed or not, and is not told to the other clients. Send its `off`; a track taken away lets go of it.
- `note <node> midi 90 3c 64` gives one MIDI message, in hex, as a device would: it goes through the node's channel filter. It lets a page pass on a MIDI device of the browser, and a test stand in for a device.
- A render plays no notes. A served patch without `--play` takes them in time all the same, so values follow.

**When a note is heard.** A note that has no `at=` is heard one latency after it arrived: the engine notes when its line or its MIDI message came in, takes the frame the card was playing at that moment, adds what the ring holds (`ahead` in `audio`), and gives the note on that frame of the block that holds it. So every note is late by the same time, the latency asked for, and not by however full the ring happened to be. `at=<frame>` places a note on a frame of the patch itself; `time` says which frame is heard now. A note whose frame was already made is given on the first frame of the next block and counted as `late` in `notes`.

- MIDI messages are taken in before every block, so a note is in time for its block. The worst case that adds to the latency is one block (64 frames, 1.3 ms at 48 kHz), when the note's block is being made as it arrives. Requests are heard by the service, on another thread. The two take turns with what plays (`oj/src/hold.rs`), and the service has it only while it touches it: a patch is compiled, new kinds are read and compiled, files are written and clients are told while the sound goes on. Putting a new node in place takes about half a millisecond; `held_ms` says the longest it was.
- MIDI arrives on threads of its own. Each input has a ring with one writer and one reader: the device's thread puts each message on it with the time it came, takes no lock and makes no memory, and the engine takes them off.
- One output holds 64 events a block. A burst of more is spread over the next blocks in the order it came, never dropped: 1,000 notes at once are all played within about 21 ms.
- Measured on the null device with `--latency 40`: twelve notes sent over two seconds were each heard 40.6 ms after they were sent, all within 0.06 ms of each other (`oj/tests/notes.rs` measures it). The 0.6 ms is the time a line takes to reach the engine. A sound card adds its own output latency, which is not measured yet.

**MIDI devices are a build option.** They come through `midir` behind the `midir` feature, which is off by default because on Linux it needs the ALSA headers, as sound cards do: `cargo build --release --features midir`. Without it `oj devices` says so and a `midi.in` takes notes from clients only. The engine starts looking for inputs when the patch first has a `midi.in` node, or when a client asks `notes` or `hear on` before that. It looks twice a second: a controller plugged in later is opened, one pulled out is let go and the patch plays on. A computer with no MIDI system is looked at every ten seconds and said so once.

## Add-ons

Openjammer starts with little: keys, one voice, the sound in and out, a mixer and the timeline. The rest are add-ons a person adds and takes away. Each is one file, `addons/<id>/addon.oj`:

```
addon soundfonts
title SoundFonts
says  Play SoundFont instruments
kind  audio.soundfont
opens .sf2 audio.soundfont.font
```

`addon` comes first and is the folder's name; `title` and `says` are required. `kind <id>` names a kind it brings, `plugins clap|vst3|au` a plugin format, `surface <name>` a part of the app that is no node. `opens <ending> <kind>.<input> [like=<word>]` makes a dropped file a node with its bytes in that input (`like=` when the ending is not enough: `comfyui-workflow`, or `comfyui-picture`, which counts only while its add-on is on; `plugin` in place of the input for a plugin file, `workflow` for a ComfyUI workflow, which becomes a kind, `song` for notes, which become tracks). `start` is on from the first run, `stays` always on. `only desktop` is for one that does not work in a page; one with a plugin format or a worker kind is so by itself. Every shipped kind is in exactly one add-on, and a test says so when a new one is not.

```bash
oj addons [--json]            # each add-on, and whether it is on
oj addon add soundfonts       # or remove
oj addon always on            # add what a dropped file needs without asking
```

A patch runs with whatever it uses, whether its add-on is on or not. In the engine, being off changes one thing: a served patch's `scan` looks only for the plugin formats that are on (`oj plugins scan` looks for all). What is on is this computer's, never the patch's: `add <id>`, `remove <id>` and `always` lines in `OJ_ADDONS`, or `~/.config/openjammer/addons`. The locked trust mode changes none.

## Plugins

A plugin installed on the computer is a kind like any other, whether it is a CLAP, a VST3 or (on macOS) an Audio Unit: it is in `oj kinds`, a node of it is added with `node`, its sound is wired like a shipped effect's, and each of its parameters is a value input that can be set, wired, modulated and merged. It runs as native code in a host process beside the engine, never inside it, so a plugin that crashes or hangs stops its own node and nothing else.

```bash
oj plugins scan                        # find the plugins on this computer, once and after installing one
oj plugins install Verb.clap           # put one in your own plugin folder, once it loaded
oj plugins                             # what was found, as kinds
oj op song.oj node verb clap.com.acme.verb mix=0.3
oj render song.oj --seconds 4 --out song.wav
```

- **Beside the sound.** On Linux a scan, an export, a fetch, a compiler and every worker run at the lowest priority (`oj::background`): on a busy computer they wait, and the sound does not.
- **Scanning.** `oj plugins scan` looks in the folders of `CLAP_PATH` and `VST3_PATH` and the standard ones (`~/.clap`, `/usr/lib/clap`, `/usr/local/lib/clap` and the same with `vst3` on Linux; `~/Library/Audio/Plug-Ins/` and `/Library/Audio/Plug-Ins/` with `CLAP`, `VST3` and `Components` on macOS; `Common Files\CLAP` and `Common Files\VST3` on Windows), or only in those named with `--dir`, or only in those of `OJ_CLAP_DIRS` when it is set (a served patch's `scan` too), for the formats the host says it hosts (`oj-plughost formats`). A VST3 or an AU is a bundle, a folder: its size and time are those of everything in it. Each file is loaded by `oj-plughost probe` in a process of its own, so a file that crashes on loading is left out with a line that says so and the scan goes on. What it finds is kept in `~/.cache/openjammer/plugins` (or `OJ_PLUGINS`) with the size and time of each file: a file that did not change is not loaded again, and one that failed is not tried again until it changes. A scan forgets the plugins it no longer finds, unless a folder could not be read, which it says. A host that cannot be started stops the scan without leaving any file out, and the locked trust mode does not scan at all, since loading a plugin runs its code. A served patch scans with `scan` (see below), on a thread of its own so that it plays on, tells every client what it left out and what it found, and runs on the new kinds at once; `scan retry <file>` (or `scan retry all`) probes again a file that was left out though it did not change, for when what made it fail was fixed outside it.
- **Installing.** `oj plugins install <file>` puts a plugin file or bundle in your own folder of its format (the first of `OJ_CLAP_DIRS` when it is set), where every host finds it, and says the kinds it makes. It is copied beside the others and loaded once in a process of its own before it is moved to its place, so one that does not load is never installed, nor takes the place of one that does. Another version of that name is replaced only with `--replace`. One made for another system, or of a format the host does not host, is refused without loading it; `--show` says only that, where it would go and what is there (`none`, `same` or `other`), and `--json` says it for a program. The locked trust mode installs nothing. In the desktop app plugins dropped on the canvas are installed this way, after one yes in the system's own dialog for all of them. It also fetches free ones by name: `src-tauri/plugins/list.json` holds those of the [Open Audio Stack registry](https://github.com/open-audio-stack/open-audio-stack-registry) (CC0) that come as an archive from GitHub, with the SHA-256 of each; `bun scripts/build-plugin-list.ts` writes it anew. The field on the canvas finds them after what is here, and a picked one is asked about in the same dialog before anything is downloaded.
- **The kind.** A CLAP's kind is `clap.` and the plugin's own id, such as `clap.com.acme.verb`, whatever folder its file lies in. A VST3's is `vst3.<maker>.<name>` and an AU's `au.<maker>.<name>`, in small letters with dashes (`vst3.digital-suburban.dexed`): these formats' own ids are a hash and four-letter codes, which no one reads, and a maker and name are the same on every computer. A plugin in two formats is two kinds, and the app offers both, each with its format. Its ports are made from the plugin: the main audio input and output are `audio` streams with the plugin's channel count (a mono sound into a stereo plugin is widened on the wire, as for any kind), a plugin that takes notes has a `notes` event input, every plugin has a `state` input of `bytes`, and each parameter that is neither hidden nor read only is a value input named after it in small letters (`Cutoff Freq` is `cutoff_freq`), with the plugin's range and the value a new one starts with. A plugin plays as it starts: it is only told the values the patch gives. Every plugin kind also has `ramp` (see Ramps), and one with more than 128 such parameters has the first 128 as ports and the rest in `more` (see Many parameters). An effect's output lets the sound through when it fails (`fail=bypass`); an instrument's goes silent.
- **Parameters.** An unwired parameter holds its constant; a wired one follows the wire. A value that changes reaches the plugin as a parameter event on the first frame of the block in which it changed: the same frame on which a shipped kind would take it, so a parameter swept by `ctl.lfo` renders the same as `audio.gain` swept by it, sample for sample. Ramps inside a block are not sent yet.
- **Notes.** The `notes` of a `keys.in`, a `midi.in` or a `note.steps` reach a plugin's `notes` input on their own frames, as CLAP note events with their key, channel and velocity, or as MIDI 1.0 note messages (the velocity in seven bits) to a plugin whose note port takes only MIDI.
- **State.** A plugin's own settings, beyond its parameters (a preset, a loaded sample, a wavetable), are its state: bytes that only the plugin understands. The `state` input names them by hash as a `blob:` constant, kept in `song.oj.blobs` like any other stored bytes. A served patch keeps what a plugin holds by itself, once its editor was opened: a second after its last change, every ten seconds while it keeps changing, when the editor closes, before the sample rate changes and when the engine ends. The bytes are kept beside the patch and `state` is set to them with an op, inside the group's kind for a node in a group; one that is wired is left alone. The plugin's host is asked and not waited for, and the bytes are hashed and written on a thread of their own, so a state of many megabytes costs no block of sound. The states kept on the way that nothing names any more are deleted when the engine ends. `save <node>` keeps it at once, with an op that can be undone. A plugin is not given back the state it gave. When the node starts, and whenever `state` changes, the plugin is given the bytes first and then the values the patch gives its parameter ports, with a `set` or a wire, so the patch has the last word on those. A port the patch gives no value is as the state has it; without a state it has its default.
- **VST3 and AU.** They are hosted through JUCE 8, which `oj-plughost` builds in only with its `juce` feature (`cargo build --release -p oj -p oj-plughost --features oj-plughost/juce`; it needs CMake and a C++ compiler, and fetches the JUCE pinned in `oj-hosting/cpp/CMakeLists.txt` when it builds: 8.0.17, and never older than 8.0.12, whose bundled VST3 SDK is MIT licensed). The desktop installers build it in, VST3 on Windows, macOS and Linux and AU on macOS (`OPENJAMMER_CORE_JUCE=1` in `.github/workflows/release.yml` and `build-installers.yml`); the default build and the PR checks do not. Without it the host hosts CLAP alone and a scan does not look for the others. They are nodes like a CLAP, with these differences: a parameter's value is the plugin's normalised one, 0 to 1, without a unit (`params` and the editor show the plugin's own text); a value changes at the start of the block it is sent in, so `ramp=1` has no steps inside a block; notes reach the plugin as MIDI 1.0 (the velocity in seven bits); a port starts at the value the plugin has when it loads, which may differ from the default it declares; the controls JUCE makes up for MIDI controllers, and bypass, are no ports. The editor floats in a window of its own with the system's title bar. The host keeps what a plugin prints off its answers to the engine. AU is built on macOS only and has not been run yet.
- **The editor.** A served patch opens a plugin's own editor with `editor-open <node>` and closes it with `editor-close <node>`; `editor-open` on an editor that is open shows it again, which brings the window forward where the plugin and the window system let it (CLAP gives a host no say in where a floating window goes or whether it stays on top, so neither is offered); every client hears `editor <node> open` or `editor <node> closed`, and `plugins` says `editor=open` or `editor=closed`. The window belongs to the plugin's host process and floats on its own (CLAP's floating mode; a window inside the canvas comes later), titled with the node and the plugin. When the person closes it, clients hear `editor <node> closed` too. Neither the engine nor the thread that runs the plugin's blocks waits for a window, which a large plugin takes half a second to open. The host's main thread runs the timers and watches the descriptors that the editor asks for, so an editor that needs them to draw and to hear the mouse does.
- **What the editor changes is the patch's.** When a person turns a control in the editor, the plugin tells its host, and the engine makes the change an op on the node's input: `op set verb.mix 0.4`, like a change from any client, so it shows on the node, saves with the patch and merges. While a person holds a control, a value becomes an op at most every tenth of a second, the last one when they let go; then every client hears one line, `edited <node> <op>`, the op that undoes the whole gesture (`set verb.mix 0.3`, or `unset verb.mix` when the patch had left it at its default), for its undo list. A plugin that changes values without a person holding anything (a preset it loads) has them made into ops the same way, once its editor was opened, and told as one change once they have been still for half a second. What it says of itself before that, as some do while they start, is nobody's change. The patch does not send the plugin its old value back while the op is on its way: a value the editor gave holds for a second, or until the patch has the same. A parameter that is wired keeps its wire: the editor's change is not an op, and the plugin is back on the wire's value a second later.
- **When a plugin crashes.** Its host process ends, the engine sees it at the next block, and every node of that plugin file is **stopped**: an effect lets its sound through and an instrument is silent, and the rest of the patch plays on. A served patch says `stopped <node> "<why>"` to its clients and `plugins` lists it as stopped. It starts a host that ended or hung again by itself, with the plugin's state and values, after 0.1, 2 and 15 seconds; one that fails again within a minute each time stays stopped after that, and `restart <node>` starts it anew at any time. `oj render` names the node and exits non-zero, as for a kind that fails. A host that stops beating for two seconds is taken to hang, and is ended the same way; so is one whose plugin has not given back a block for ten seconds (or `OJ_PLUGIN_STALL_MS`), live or in a render, since a plugin stuck in its block does not stop its host's beat.
- **When a plugin is late.** Live, a block is waited for until a deadline (2 ms, or `OJ_PLUGIN_DEADLINE_MS`); a block that is late is let through (an effect) or silent (an instrument) and counted, never waited for, and the plugin is given the next block when it has caught up. `plugins` says how many blocks were late. A render waits for every block, so it is always the same.
- **A plugin that is missing.** A patch keeps a copy of the manifest of each plugin it uses beside it, in `song.oj.plugins/` (written by `oj op`, `oj render` and a served patch, or by `oj plugins keep`). On a computer without the plugin, the node is a stub made from that copy: the patch checks, its wires, values and state stay as they are and merge as usual, the effect lets its sound through or the instrument is silent, and `oj render` notes `Missing: Name (Vendor)`. Install the plugin and scan, and it plays. Keep `song.oj.plugins/` with the patch, as `song.oj.blobs/`.
- **Confined.** A plugin is native code, so no sandbox holds it the way it holds a kind; its host process is confined instead, as a worker is. On Linux 6.2 or newer the host (and the probe a scan starts) reads only the system, the plugin's own folder and the host program's, writes only a folder of its own (`/dev/shm/oj-plughost-<pid>-<n>`, which holds the nodes' regions and is its `TMPDIR`), and opens no socket but a local one: no TCP, no UDP. An editor still reaches an X11 display through its local socket and the `XAUTHORITY` cookie. `plugins` says `confined=yes` or `confined=no` for each node. A plugin that needs its files elsewhere (presets, a licence) cannot reach them; in the open trust mode `OJ_PLUGINS_UNCONFINED=1` runs its host unconfined. Where the system cannot confine it, the host runs unconfined in the open mode, with a note.
- **Trust.** In the open trust mode a plugin runs, and `oj render` notes once which file runs natively. In the cautious mode a plugin runs only when you allowed its very file: `oj grant <kind>` writes `allow-plugin <SHA-256 of the file> <kind>` into the grants file (`OJ_GRANTS`, or `~/.config/openjammer/grants`), and a file that changes is another one, refused until it is allowed again; its host must be confined, and `OJ_PLUGINS_UNCONFINED` is not heard. The locked mode runs no plugin. A plugin that is missing here runs no code, and its stub plays in every mode.
- **Ramps.** A parameter's value changes from one block to the next. With `ramp=1` on the node (it is 0 by default) a changed value is not a jump on the block's first frame but a straight line from the value before, reached on the block's last frame: the plugin is sent a change on every frame of the block, or, when many parameters move at once, as many even steps as fit the 256 events a block carries beside its notes. An automated filter sweep then has no steps 64 frames apart. A first value, and one with `ramp=0`, still jumps.
- **Many parameters.** A plugin with more than 128 parameters that could be ports has the first 128 as ports and a `more` text input for the rest: `name=value` pairs split by `;` or new lines, where the name is the parameter's as a port would have it (`level_150`), as the plugin gives it (`Level 150`) or its index. A name that is no parameter is said once in a note. A served patch lists them all with `params <node>` (`param <node> <index> <name> port|more`), makes one a port with `expose <node> <name or index>` and gives it back to `more` with `hide <node> <port>` (refused while the patch sets or wires that port). The choice is the patch's: it is kept beside it, in `song.oj.plugins/<kind>/ports`, with the plugin's list of parameters, so that it holds on a computer where the plugin is missing; every node of that kind in the patch has the same ports. When all 128 are taken, exposing one gives back the last port the patch does not use, and clients hear `hidden <node>.<port>`.
- **Learn.** `learn <node>`, then touch a control in the plugin's editor: the first one with no port gets one (`unlearn <node>` takes the wait back first), clients hear `exposed <node>.<port>` and `learned <node>.<port>`, and the change is an op on the new port like any other change made in the editor. The plugin plays on through it, its editor open. A control with no port touched without `learn` changes the node's `more` text instead (`op set m.more "level_150=0.75"`), undone the same way, unless `more` is wired.
- **Latency.** A plugin that says its sound comes out late (a look-ahead limiter, a linear-phase equaliser) has the paths beside it delayed to match, so the mix does not smear. Any kind can say it too, with a `latency <frames>` line in its manifest (not a kind made of a patch, which is as late as the nodes inside it); a plugin says so when it is opened, which the engine does for every plugin before the first block. Where paths meet again, each input that arrives earlier than the latest is read that much later: streams through a delay line, events (notes, triggers) on their frame plus the delay. Values are not delayed. Every node that ends a path, such as `audio.out`, is lined up with the latest of them, so two outputs and a meter stay together. A served patch lists each plugin's latency in `plugins` (`latency=<frames>`) and the patch's in a last line `latency <frames>`; a render runs that much longer and leaves it out at its start, so the file lines up with the patch's own time, and says so. A plugin that stops has no latency: the delays change at once, and a delay that changes starts again from silence.

**How it runs.** The engine starts one `oj-plughost serve` for each plugin file a patch uses; the plugins of one file share it, and its fate. Each node has a region of shared memory (`oj-wire`) holding one block: its frames, its events (parameter changes and notes, each on its frame) and its audio in and out. The engine writes a block, posts its number and waits; a thread of the host that waits on the region runs the plugin and posts the same number back. Each side wakes the other with a futex in the region on Linux (by looking every 50 µs elsewhere), so the hop takes no lock, makes no memory, and asks nothing of the system but the wake-up. Opening, closing and state go over the host's standard input and output, off the audio path. The unsafe code of this path, mapping the region and the futex, is in `oj-wire`; `oj` and `oj-core` have none, and the plugin itself is loaded by `oj-hosting`, which also takes a plugin's editor, timers and descriptors. The host's main thread waits on requests, on those timers and descriptors, and on what the plugins did; none of that holds the plugin, so its blocks run on while its editor opens or it says its state. Only giving it a state does. While a patch plays, the engine does not wait for a plugin that opens or takes a state either: that node is quiet until it is ready, and the rest plays on. At the start, at a new rate and in a render it waits.

Measured with `oj-plughost/examples/hop.rs`, a release build on a shared 4-core cloud machine, 20,000 blocks of 64 frames of stereo at 48 kHz through the test gain plugin, back to back (three runs): the round trip took 1.7 to 1.9 µs at the median, 15 to 18 µs at the 99th percentile, 27 to 36 µs at the 99.9th, and 72 to 276 µs at worst, against a block of 1,333 µs. It cost 2 to 3 µs of processor time per block on the engine's side and 1.5 µs on the host's, about 0.2% and 0.1% of a block. The test plugin does almost nothing, so this is the cost of the hop itself; a real plugin adds its own work on the host's side.

## The canvas

The canvas is a page that shows a served patch as it runs and edits it. It is a client of the engine like `oj tell`: every edit is an op the engine is asked for and may refuse.

```bash
oj serve song.oj --ws 127.0.0.1:0 &
oj canvas song.oj                     # prints the link: http://127.0.0.1:41234/#<word>
```

Open the link in a browser on the same computer. The engine hands out the page at its WebSocket door, so nothing else has to run and nothing is fetched from the internet.

- **Nodes and wires.** Each node is a card with its inputs on the left and its outputs on the right. A port's colour says what it carries: sound, a number, a text, a picture or a colour. An output that holds a value shows it as it changes.
- **Pictures.** A node that makes a picture shows it, and so does a `picture.out` for the picture it is given. The page asks the engine for them a few times a second, 160 pixels wide at most.
- **Notes and drawings.** The boxes, notes, arrows and ink of the layout (`draw.rect`, `draw.text`, `draw.arrow`, `draw.ink`) are drawn with the nodes. Press `T` for a note or `B` for a box where the pointer is, or use the `Note` and `Box` buttons. Drag a note to move it; a box is held by its edge or its label, so the paper inside it stays free, and the corner of a chosen box sizes it. Double-click a note, a box or an arrow, or press `Enter` on it, to write its text: `Enter` keeps it, `Shift+Enter` is a new line and `Esc` leaves it as it was. A note left empty goes. Press `A` for the arrow pen or `I` for the ink pen (or use the `Arrow` and `Ink` buttons), then drag; `Esc` puts the pen down. An arrow that starts or ends on a node, a note or a box follows it and stops at its edge. An arrow or a line of ink can be chosen, moved and removed; an arrow end that follows something stays with it. While a drawing is chosen, a row under the tools sets its colour from the page's palette, fills a box with its colour (`Fill`), and brings it to the front or sends it to the back (`Front` and `Back`, or `]` and `[`); these write `colour`, `fill` and `z` in the layout.
- **Edit.** Drag a card by its head. Drag from one port to another to wire them, or press a port and then the port it goes to. Drag a number to turn it, or click it to type one; an empty field goes back to the default. Double-click the paper, or press `N`, to add a node. `Delete` removes what is chosen. `Shift`+click chooses one thing more, `Shift`+drag on the paper draws a frame that chooses what it touches (a box when all of it is inside), and `Ctrl+A` chooses everything; what is chosen together is moved by dragging one of it or with the arrow keys, and removed with `Delete`, each as one step for undo. `Ctrl+D` makes what is chosen again beside it, and `Ctrl+C` then `Ctrl+V` makes it again where the pointer is: copied nodes keep their values and the wires into them, an arrow between two copies joins the copies, and the copies are chosen. `Ctrl+Z` undoes and `Ctrl+Shift+Z` redoes, with the ops the engine answered.
- **Playing.** While a `keys.in` node is chosen, or `Play` is pressed, the keys of the computer play it: `Z S X D C V ...` from C3 and `Q 2 W 3 E R ...` an octave up, as in a tracker; `-` and `=` move the octave. A bar shows the keys that are down, and the notes others play on the same node. The keys are found by where they lie, so the piano is the same on every keyboard layout. A key that is held repeats nothing, and every key is let go when the page loses the keyboard, is hidden or stops playing, so no note is left sounding. In this mode the piano keys and `-` and `=` play; everything else keeps its meaning (`Ctrl+Z`, `Delete`, the arrow keys, Tab), and `Esc` stops playing. Outside it the letters are the shortcuts below. Where the browser has Web MIDI, the `MIDI` button asks for its devices and passes what they play to the same node. The notes are not edits and are not in undo.
- **Keyboard.** Everything is reachable with Tab: `Enter` on a port picks a wire up and `Enter` on another puts it down, the arrow keys move the chosen node or drawing, and the arrow keys in a number step it. `Keys` on the page lists them all.
- **The transport.** When the patch has a `ctl.transport`, a bar beside the tools plays it and stops it (back to where play started), sets its tempo (an edit, which undo takes back), and shows the bar and beat it is at.
- **Several at once.** What `oj tell`, an agent, an editor or a second canvas changes shows on the page as it happens. A refusal is said in the line at the foot with the engine's reason, and `failed` and `print` lines are kept under `Told`.
- **Places.** A patch with no layout is laid out by the page in columns along the wires, and nothing is written. The first time you move a node, every place is written to `song.oj.layout`.
- **What it may do.** The link holds the word of the door after the `#`, where a browser keeps it to itself. The page may load its own files and talk to the door it came from, and nothing else. It is handed out to a browser on this computer only.

Turning a value or dragging a node asks for many `set` ops in a row. The engine keeps the last one of each input in the file, so a turn leaves one line; a line you wrote yourself with a comment is never replaced.

The page is three plain files in `canvas/` with no build step. Not built yet in it: the `z`, size and colour of a place, going inside a kind made of a patch (the React canvas does, see [In the desktop app](#in-the-desktop-app)), and a canvas for a patch held by the page's own module without an engine, and the rows of a `keys.in` (it plays a `keys.in` as a tracker whatever is wired; the React canvas plays it as rows, below).

### In the desktop app

The desktop app serves a patch itself.

```bash
bun native                         # builds oj, oj-plughost and oj-video in core/target first
openjammer --core ~/music/set      # a patch or folder of your choosing
```

- **What it serves.** The patch or folder named after `--core`; else the project it served last; else `Documents/OpenJammer/Untitled`, made when missing. A folder serves `<folder name>.oj`, or the one patch in it. In the File menu, Open Project Folder and New Project ask for a folder in the system's chooser, and Open Default Project goes back to the first.
- **Recent, Close and Export.** The app keeps the last ten projects that served in `core-recent-projects` beside `core-last-project` in its config folder; File ▸ Recent Projects lists those still there, and the app opens only a patch it listed. Close Project serves the default project again. Export Patch Folder copies the served project into a new folder inside one the person picks, named after the patch (`set`, else `set 2`, with its patch renamed to match): the patch and every file beside it that starts with its name (layout, logs, pins, `.blobs`, `.plugins`, `.frozen`) and the `kinds/` folder beside it, never the door file `<patch>.ws`. In a browser the page asks the engine for `patch`, `layout` and a `fetch` of each blob the patch names, and for each group the patch uses `inside <kind>` and `inside <kind> layout` (writing `kinds/<kind>/` with a manifest made from what `kinds` says of its ports), and writes them as `OpenJammer patch/OpenJammer patch.oj` and the rest into a folder the person picks; a browser without a folder chooser downloads the patch and layout only.
- **Playing on the React canvas.** The letters are shortcuts until a `keys.in` is switched on by its number (`2` to `9`, shown on its card, which takes a press too); `1` or `Esc` switches it off. A `midi.in` is never played by the letters. A `keys.in` inside a group has a number as well: the `key` its place keeps, unless one at the top has it, so a keyboard that is on stays on when it is grouped. A group nobody named is called after what makes sound in it.
- **Playing rows.** With rows chosen on its card (`rows` of its place) or a row output wired, the React canvas plays a `keys.in` as the old app's keyboard, not as a tracker: `Q` to `P`, `A` to `L` and `Z` to `/` are each a row of its own, sent with `row=1` to `3` (`oj/host/keys.in/README.md`). Only those rows sound, and all three where `notes` is read beside a wired row. Space is its sustain pedal while it is on.
- **Old projects.** The old app's last canvas (its autosave in the window's local storage) comes in once by itself, into the default project while it is empty; otherwise File ▸ Import Old Song brings it in when chosen. It is only read, never changed. File ▸ Import Workflow reads a workflow file (version 1.x) or a project folder's `project.openjammer` that the old app wrote, and adds it to the served patch, to the right of what is there and as one step of undo (`src/core/importOld.ts`). An old container becomes a group: the nodes in it come into the patch with the wires through its panels made whole, and `group` makes them a kind of the project, innermost first, where the container stood and with its name; a panel's port that a wire from outside went through becomes the port the group makes of that wire, and one nothing outside used is made by its label. A workflow file keeps no record of what was inside a container, so it comes as an empty group. What has no kind on the core, or no input for a setting, is not dropped silently: a report lists it.
- **Groups.** The canvas shows a group (a kind `group.<n>` made of a patch) as the old app's container card: its name is the `text` of its place, renamed by double-clicking it, and it counts what is inside. Its Open button or `E` goes inside; the breadcrumb, `Q` and `Escape` come out. Inside, the nodes are those of the kind's patch, under the store ids `<node>/<inner node>` that the engine also runs them as, so their values and triggers are watched and fired by those names; the Inputs and Outputs panels are the kind's ports. Every edit there is an `inside <kind> ...` request and one step of undo, like any edit: a cable from a panel's port to an input inside makes the port lead there too, a cable to a panel's empty slot makes a port named after what it joins, renaming a panel's port renames the kind's port and keeps the wires and values the nodes of the kind had on it, and deleting a node inside first lets go of the ports that led to it. Add Empty Node (in the Groups menu) makes an empty group where the pointer is, Group selection makes the chosen nodes at the top of the patch into one, and Ungroup takes one apart. A kind made of a patch that is not a group (a shipped one) keeps its face and can be gone into to look; the engine refuses an edit there. What is inside is the kind's, so two nodes of one group show the same inside and an edit in either changes both. Not built yet: grouping nodes that are inside a group already, moving a panel anywhere but on this screen, and a face's live readings that read the patch by node id (the voices' notes, a plugin's params) inside a group.
- **How it runs.** The app starts `oj serve <patch> --ws 127.0.0.1:0 --play` (`--device <name>` instead of `--play` with `OPENJAMMER_CORE_DEVICE`, `null` for none), waits for `serving`, reads `<patch>.ws` and opens its window on `?core=1&desktop=1`. The page asks the app for the address and word over IPC, so the word is never in an address.
- **When it crashes.** An engine that ran for 30 seconds is started again at once, at the latency it had, since a set may be on. One that fails sooner is started again after 0.5, 1, 2, 4 and 8 seconds, and the app gives up when the fifth of those restarts fails too. Each start makes a new word, so the app hands the page the new door and the page reconnects by itself. Once it gave up, the banner says why and offers to start it again. An app with no `oj` to start says the engine is missing, and starts nothing else.
- **When the app ends.** The engine is told `stop` and killed if it has not gone in three seconds. On Linux the kernel also kills it when the app dies (`PR_SET_PDEATHSIG`); on Windows it runs in a job that closes with the app; on macOS a killed app leaves it running until it is stopped.
- **Where it finds the core.** `OPENJAMMER_OJ` names an `oj`; else the one installed beside the app's own program as the sidecar `openjammer-oj` (with `openjammer-oj-plughost` and `openjammer-oj-video`), which a Linux package puts in `/usr/bin` under that name so that `oj` stays off the shell's path; else, in a development build, the newer of `core/target/release/oj` and `core/target/debug/oj`. `bun run build:core-bundle` stages the programs, the shipped kinds and their modules built ahead of time in `src-tauri/core-bundle/`, and `tauri build --config src-tauri/tauri.core.conf.json` adds the programs as sidecars and the rest to the resources as `core/kinds`, `core/prebuilt` and `core/sounds`. The shipped kinds are handed over as `OJ_HOME`; installed ones are first copied to the app's data folder, since `oj` keeps its builds in `kinds/.cache` beside them and the resources are read-only. The sounds are read where they are installed, through `OJ_SOUNDS`, and so are the prebuilt modules, through `OJ_PREBUILT`, so an installed app plays the shipped kinds with no compiler (see [Kinds built ahead of time](#kinds-built-ahead-of-time)). A kind the computer has to build (one of its own, an edited one, or a pinned one) still needs Rust with the `wasm32-unknown-unknown` target: the `rustc` on the path, or the one `OJ_RUSTC` names. `OJ_RUSTC` is the path of a `rustc` (a rustup proxy too: `RUSTUP_HOME` and `CARGO_HOME` still pass through), for an app that installed one in a folder of its own and puts nothing on the path; it is asked for its toolchain (`--print sysroot`), and confined as the one on the path is. A set `OJ_RUSTC` that is not there, or does not run, is said in the build's error (`OJ_RUSTC names <path>, which is not there`), and the `rustc` on the path is never taken in its place.
- **The sound it plays on.** The Settings Audio tab lists `devices` and moves the running patch with `audio device|input|rate|latency`. Each change the engine takes is remembered by the app in `core-audio.json` in its config folder, and every later start of the engine gets it again as `--device`, `--input`, `--rate` and `--latency`, always with `--or-default`, so a card unplugged since gives way to the default device until it is back, an input that cannot be opened to none, and no card at all to silence until one is plugged in, instead of the engine not starting. `OPENJAMMER_CORE_DEVICE` wins over what is remembered. Before it remembers a choice the app checks that each name has 1 to 256 bytes, no control characters and no leading `-`, a rate of 8000 to 384000 Hz and a latency of 1 to 2000 ms; a file that fails these is ignored.
- **Updates wait for quiet.** Before it installs an update when idle, the app asks the running engine `audio` over the meeting point beside the patch (`<patch>.sock`, as `oj tell` does; a TCP address in it must be on this computer) and installs only when `sounding=no recording=0 rolling=0`. An engine that does not answer, or is starting, counts as in use; one that gave up or stopped does not.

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

### Merging while both run

Two served copies of a patch merge as the edits are made:

```bash
oj serve song.oj &                    # yours
oj serve theirs/song.oj &             # a copy that left with its log
oj link song.oj theirs/song.oj        # until one of the engines ends
```

`oj link` is small: it says `sync` to both engines and hands each `stamped` line of one to the other as `merge`. Anything that carries lines can do the same, which is how an engine and a page merge live: the page's module answers its edits with the same `stamped` lines (see [In the browser](#in-the-browser)), and takes the engine's with `merge`.

- An engine that was asked to `sync` keeps `song.oj.log` itself from then on. It stamps every edit made there as it is made: an op from a client, and the file saved in an editor.
- An edit from elsewhere always goes into the log, so both sides end with the same patch. When the result does not compile, the engine says the problems, keeps running the patch as it last compiled, and takes any op that applies until it compiles again. `check` says so in the meantime.
- An engine passes an edit it merged on to its other clients that sync, so several engines and pages linked in a row or a ring end up the same.
- `oj link` reaches engines through their socket files, on this computer. To link with another computer, bring its socket here over a connection you trust (`ssh -L ./theirs/song.oj.sock:/path/there/song.oj.sock`, with a copy of the patch at `theirs/song.oj`). The engine has no door to the network of its own.
- Start from copies that share a log. Two copies that were each given a log apart count as different work, and their nodes are added to each other.
- **Stored bytes come along.** When an engine says `missing blob:<hash>`, in the answer to `sync` or after a merge, `oj link` asks the other engine to `fetch` it and hands the `blob` lines it answers to the one that lacks it. An engine takes only bytes its patch names and lacks, in pieces that fit a line, at most 256 MiB, and keeps them only when they are the bytes their hash names. This is the same in every trust mode: the hash pins the bytes as tightly as a pin pins a kind, and the kinds that read them are held to their pins as usual. A page at the WebSocket door may say `missing`, `fetch` and `blob` like any client, and gives what it fetched to its own module with `blob <hash>` (see [In the browser](#in-the-browser)).
- The layout beside the patch goes the same way: the engines say `layout stamped <line>` and take `layout merge <line>`, and `oj link` passes these too. A change made to the layout file by another program (`oj op`, `oj layout`, an editor) is passed on with the next layout edit made through the engine.

### Linking two pages across computers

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

## The timeline: a song beside the patch

The timeline is a first-party plugin kept out of `oj-core`: the crate `oj-timeline`, which `oj` uses from one module (`oj/src/timeline.rs`). A song is a third file beside the patch, `song.oj.song`, in the same six ops as a patch and a layout, with kinds of its own that the engine never runs:

```
node song    song     name="First light" ppq=960
node bass    track    name="Bass" order=0 colour=0.2,0.4,0.8,1
node m0      midi     name="Riff" len=3840
node m0.n0   note     of="m0" at=0 len=480 key=40 vel=100
node c0      clip     track="bass" source="m0" at=1920 len=3840 start=0
node l0      location type="loop" at=0 end=15360 name="Loop"
```

| Kind | What it is | Inputs |
|---|---|---|
| `song` | the song itself, at most one | `name`, `ppq` (ticks in a beat, 960 when it does not say) |
| `track` | one track | `name`, `colour`, `order` (tracks are shown from the lowest up), `mute`, `solo`, `gain` (0 to 4, 1 when it does not say) and `pan` (-1 left to 1 right, 0 when it does not say) |
| `midi` | notes a clip shows a window onto | `name`, `len` |
| `audio` | a sound a clip plays, recorded or brought in as a file, named by the hash of its bytes | `name`, `sound` (`blob:<hash>:<name>.wav`, kept in `song.oj.blobs/`), `frames`, `rate`, `channels`, `peaks` (a picture of it for a page: 256 bytes in hex, the loudest of each part) |
| `note` | one note of the `midi` node `of` names | `of`, `at`, `len`, `key` (0 to 127), `vel` (0 to 127) |
| `clip` | a window onto `source`, on `track` | `track`, `source`, `at`, `len`, `start` (where in the source the window starts: ticks for `midi`, frames of the sound for `audio`), `round` (ticks: it plays that much of its source again and again for its length; 0, as when it does not say, plays it once), `into` (ticks: how far into the first round it begins), `mute`, `name`, `layer` (where clips of a track overlap, the highest layer is heard), and for a clip of sound `gain` (0 to 4, 1 when it does not say), `fade_in` and `fade_out` (ticks, from its start and up to its end, 0 for none) and `fade_in_curve` and `fade_out_curve` (`linear`, `constantPower`, `fast`, `slow` or `symmetric`; `linear` when they do not say) |
| `location` | a mark or a range on the timeline | `type` (`mark`, `range`, `section`, `loop`, `punch`, `songRange`), `at`, `end` (-1 for a mark), `name` |
| `automation` | a lane: points that move one value as the playhead goes | `track`, `target` (`node.port`, a number value input of the patch, or `gain` or `pan` of its track), `state` (`Play` or `Off`; `Play` when it does not say), `interp` (`Discrete` or `Linear`; `Discrete` when it does not say), `points` (`"<tick>:<value> ..."`, such as `"0:200 1920:4000"`) |

- Positions and lengths are whole ticks, because a number of the core holds a whole number exactly only up to 2^24: about 17,000 beats at 960 ticks a beat.
- A track is played by the patch node of kind `timeline.track` with the track's id. Its `clock` input follows the transport's `beat` (`from=ctl.transport.beat`, or a wire when the patch has several transports), so it runs after the transport in every block, and its `notes` output goes to an instrument, as a `keys.in`'s does. The patch keeps the routing; the song keeps the music.
- A clip plays the notes of its source that sound inside its window: a note that began before the window starts at the clip's start, one that runs past its end is cut there. A clip with a `round` is as many such windows, each as long as the round and the first `into` it, up to 4,096 of them; its fades are the clip's, not each round's. A muted clip or track plays nothing, and when any track is soloed only soloed tracks play.
- The conductor puts each note on the exact frame the transport gives a beat trigger for the same beat, whatever the block size, across tempo changes, a tempo map's glides, seeks and loops. It learns where the playhead ran in each block from the transport itself (`oj_transport::Follower`), with the tempo map in use, so the two never disagree. A block allocates nothing.
- No note is left on: a note is let go at its end, where the playhead jumps (a seek, the end of a loop, a play from elsewhere), when the transport pauses or stops, when an edit of the song takes it away, mutes it or moves it, and when the patch is changed so that its `timeline.track` node, or the `notes` wire to its instrument, is gone, as for every wire of notes (see [Playing live](#playing-live)). A note whose end moved ends at its new end. A note that began before the place play starts from is not sounded (as before, in the old engine).
- `oj check song.oj` checks the song with the patch and notes a track no `timeline.track` node plays. `oj render` plays it, and `oj render --song` (or a `render song` request) plays it to its end. A `timeline.track` node whose id is no track of the song plays nothing and is no problem.
- Through the engine, `song` lists the song as `at <op>` lines, and `song <op>` changes it, all or nothing, answered like an op and said to every client as `song <op>`. A change made to the file by something else is taken and said as `song reloaded`. The patch's tracks play the song as it is from the next block.
- **Many ops at once.** `song ops <op>; <op>; ...` applies many ops of the song as one change: all or none, the song checked once (in the nodes the ops touch) and worked out again once (in the tracks they touch), written to the file once. Ops are separated by `;`, which an op never holds outside a text in quotes. A request takes no comment: a `#` outside quotes is refused (in quotes it is text). The answer is the `undo` lines of them all, last first; every client is told each op as `song <op>`, as one by one. A refusal changes nothing and says which op, by its place: `why op 3 of 40 ('del gone'): no node named 'gone'`, or `why op 2 of 40 ('set n.at 0.5') leaves the song wrong: ...`. One request holds at most 4,096 ops in 512 KiB of ops, the space after `ops` not counted (`oj_timeline::host::MOST_OPS` and `MOST_BYTES`); more is refused whole, and a client sends more as several requests (a page does, `songOpGroups` in `src/core/protocol.ts`). A song of 43,402 ops is a dozen requests.
- **Undoing a request.** The undo lines, sent back as one `song ops` request in their order, undo the request all or none (on the song as the request left it), when they fit in one: at most 4,096 ops in 512 KiB. They may not, because an undo can be larger than what it undoes: the undo of a `del` is the node with all its values and the wires it had, so deleting two tracks with long names, or a node with many values, can give undo lines of more than 512 KiB from a short request, and they are refused whole as any request that large. A client then sends them as several requests, in their order, each within the bounds (as `songOpGroups` splits them). Such an undo is not all or none: each request is, but when a later one is refused the earlier ones stay done, and the song is part way back. The engine keeps no undo of its own to replay instead.
- **Gain and fades.** A clip of sound is played at its `gain`, and through its fades: a fade in rises from silence on the clip's first frame to its gain where `fade_in` ends, and a fade out is the same curve played backwards, silent on the clip's last frame. Curves: `linear` (x), `constantPower` (a quarter of a sine), `fast` (1 - (1 - x)²), `slow` (x²) and `symmetric` (half a cosine). A fade lasts at most as long as its clip, its ticks are put on frames by the transport's tempo map as the clip's are, and it runs over the whole clip whatever a higher layer hides of it. Where both fades overlap, both apply. A gain changed while its clip plays moves to the new value by 1/256 a frame, so it does not click. A clip of notes keeps a gain and fades and plays its notes as they are.
- **A cut does not click.** Where a sound is cut in the middle, by the end of its clip, a stop, a seek, a loop, a punch or an edit, what was heard dies away to a third in 1.5 ms, on top of what plays next, instead of jumping. A sound that goes on over a cut, as a clip split in two does, is played as it is, to the sample. So is a sound from its own first frame: a drum keeps its attack.
- **Audio files.** Any WAV file of 16-bit whole numbers or 32-bit floats kept beside the patch (a page keeps it with `keep`, as the library does, converting what it cannot send as it is) can be played by the song. `song sound <hash>` reads it, by its hash and never by a file name, and answers `sound <hash> frames=<n> rate=<n> channels=<n> peaks="<picture>"`, what the song's `audio` node says of it; it changes nothing. A client then makes the `audio` node and a clip of it with `song <op>`, as for any other edit.
- **The mix.** A track's `gain`, `pan`, `mute` and `solo` are the song's, and its `timeline.track` node gives them on value outputs: `gain`, `pan`, `muted`, which is 1 while the track is not to be heard (muted, or another track is soloed and it is not; a track both muted and soloed is muted, and with several soloed all of them are heard), and `level`, the gain while it is heard and 0 while it is not. The patch applies them where the track's sound goes, so its whole sound follows them, a tail and what is played in live too, and the sound path stays on the canvas: a page wires a track's instrument through an `audio.pan` into an `audio.out`, with `gain` into the output's `volume`, `muted` into its `mute` and `pan` into the pan's `pan`. The output's fader moves at a steady pace (silence to full in 10 ms) and so does the pan, so a change while the song plays does not click, and the output's `peak_left` and `peak_right` are the track's meter (30 times a second, after the fader). Where the output is a bus that other sounds reach too (tracks into an `audio.mix`, an oscillator beside them), the strip goes on the track's own sound before it joins them instead: an `audio.pan` and an `audio.gain` with `level` wired into its `gain` and `glide=0.01`, so it moves at the fader's pace too, and the bus's output is left as it is. Such a track has no output of its own to meter. A mono sound is panned at equal power, 0.71 on each side in the middle, the old app's law; a stereo one keeps both sides whole in the middle. A render plays the same patch, so it hears the mix. A track node whose id is no track of the song gives gain 1, pan 0 and not muted.
- **Automation.** An `automation` node is a lane of points that moves one number value input of the patch (`target="lp.cutoff"`), or its track's `gain` or `pan` (`target="gain"`), as the playhead goes: the old app's lanes. `Discrete` holds each point's value until the next point, which takes over on its beat; `Linear` goes in a straight line, in ticks, from one point to the next. Before the first point the lane has the first point's value, after the last the last one's; two points on one tick are a jump. A lane of a track's gain is in decibels, as the old app's were: -60 dB and below is silence, +12 dB the most; the track node's `gain` and `level` outputs follow it, so a strip on a bus follows it too. A value input holds one number a block (64 frames, 1.3 ms at 48 kHz), so a lane gives each block the value it has on that block's first frame, as the transport's own `position` does: the beat that frame plays at, through the tempo map in use, so a ramp lands on the frames its ticks fall on across tempo changes, and a step falls on the first block that begins on or after its frame. The lane follows the transport its track's node follows (or the patch's one transport when its track has no node), playing or not: a playhead that stands still, or is put somewhere by a seek, the end of a loop or a play from elsewhere, gives the value where it is, from the block it lands in. A node that runs before its transport in a block gets the value where the playhead went on to at the end of the block before, which is the same unless the playhead was put somewhere on that block's first frame. Who wins: while a lane is `Play`, it does, over the input's constant, so a hand (a knob, a `set`) moves the constant and the lane puts it back on the next block, as Read does in other studios; `Off` gives the input back to its constant, as does taking the lane away. A wire wins over a lane: an input something is wired to is not moved, and `oj check` says so, as it says of a lane whose target is no number value input, or an input of a kind made of a patch (a group), which plays as the nodes inside it and which a lane cannot move yet. A tick written `-0` is the tick 0. Where two lanes move one input, the first by id does. Nothing is allocated while a block runs; a render plays the lanes as a served patch does.
- **Recording.** What is wired into a track node's `input` (a `keys.in`, a `midi.in`) is played through to its instrument with the track's own notes. `record on [punch=<from>-<to>]` makes the timeline record: every track node whose `arm` is 1 puts down what it hears while its transport plays (after any count-in), inside the punch when one is given, each note on the beat of its own frame, from the very tempo map and frames the transport played that block with. Where it records, the track does not play its own notes: a take replaces what was there. A pass ends when recording stops (`record off`), when the transport stops or pauses (which also stops the recording), at the end of the punch, and where the playhead jumps, so loop recording makes a pass each time round. Each pass with a note in it goes into the song as a `midi` source of its notes and a clip of it, `Take <n>`, from where it began to where it ended, on the layer above the clips of the track it lies over: the newest take is the one heard, and those under it are kept. Every client is told its `song <op>` lines, then `took <track> <clip> <source>`; `record on|off ...` when recording starts and stops. The track node's `recording` output is 1 while it records a pass.
- **Live sound.** What is wired into a track node's `sound` (an `audio.in`: a voice, a guitar) comes out of its `audio` with the track's own clips, in the same block, as the notes from its `input` come out with the track's. So both go through one mix and the same effects. With `monitor` at 0 only the clips are heard: for a microphone that hears the speakers.
- **Recording sound.** A track node also has `start` and `stop` trigger outputs, which fire on the frames each pass begins and ends, and an `audio` output (stereo) that plays the track's audio clips. Wire `start` and `stop` to an `audio.recorder` (with `audio.in` into it) and each pass is recorded as sound too: when the recorder's take is made, it goes into the song as an `audio` source (whose id, `src_3aaudio_3a<hash>`, reads as `src:audio:<hash>` on a page: the same bytes are one source) and a clip of it, `<pass>.sound`, from where the pass began to where it ended, on the layer above what it lies over; then `took <track> <clip> <source>`. An audio clip plays its sound as it was recorded, at the sound's own rate and speed whatever the tempo, on the frames the transport plays its beats at, and is not heard where a clip of a higher layer lies, or where its track records over it. Sounds are read and decoded off the engine's thread, and a sound being read is silent until it is ready. The recorder's input is not moved for the device's latency yet. `oj blob gc` keeps the sounds the song names.
- **A take survives a crash.** What is recorded is written as it comes, by a thread of its own, to a journal beside the song (`song.oj.song.take`) and flushed to the disk, with how far each pass has got a few times a second. It is removed once every pass is in the song. An engine that serves a patch and finds a journal puts what it holds into the song first, each pass ended where it had got to, and says so as a `problem` line; a pass in the song already is not put in twice. A take being recorded when the service is stopped goes into the song. The sound a recorder holds for a pass is kept too, a few times a second, beside the journal (`song.oj.song.take.<pass>.f32`, 32-bit floats), so a killed engine's next start makes it a WAV file beside the patch and puts it in the song as the take's sound, as long as what was kept. When any of that cannot be put in the song, the journal and its sound stay for the next start, and the engine says why; what did go into the song meanwhile is marked in the journal as there (`kept <pass> notes`, `kept <pass> sound`), so a take that was then undone does not come back. Once a recorder's whole take of a pass is a WAV file beside the patch, the journal names it (`wav <pass> <hash> <name>`), so a take whose sound was waiting for the song when the engine was killed comes back whole, not only as far as was kept beside the journal. A line cut short by a kill is cut away before the journal is added to again. Only one engine serves a patch at a time: it holds the lock of `song.oj.serving` beside the patch (a file left there), so a second one started for it, from any folder, by any link to the folder or with another `HOME`, refuses before it reads the journal; in a folder where that file can be neither made nor opened, the patch is not served. A take that ends while someone else holds the song (an `oj op`, an `oj blob gc`) or while an editor's save of it is half written waits for the next block, and the engine does not wait for it; its WAV file is written again in the song's turn when a `blob gc` took it away before the song named it.
- Not yet: merging and logging the song (`oj merge` and `oj link` leave it out), the tempo in the song (it is the transport's, in the patch), a gain envelope drawn inside a clip, an audio clip that follows a change of tempo inside it (it plays on from where the new tempo puts its start), automation that is written by moving a control as the song plays (Write, Touch, Latch) and curves between points other than a straight line, sends and buses, recording from a pad (record is a request, not an input of a node yet), chasing a note that began before the playhead, and a page that runs the module without an engine (it has no `timeline.track`).

## In the browser

`oj-web` is the core as one WebAssembly module of about 1.4 MB (510 KB compressed) with no imports: a page loads it, holds a patch in it and runs it without any server.

```bash
cargo build --release -p oj-web --target wasm32-unknown-unknown   # target/wasm32-unknown-unknown/release/oj_web.wasm
```

A page talks to it in the lines of the socket, so a canvas speaks one language whether the patch is held by an engine on the computer or by the module in the page. It writes a request, calls `oj_say` and reads the answer:

```js
const { instance } = await WebAssembly.instantiateStreaming(fetch("oj_web.wasm"), {});
const wasm = instance.exports;
function say(text) {
  const request = new TextEncoder().encode(text);
  // Ask for the place first: the memory may grow, and then its buffer is a new one.
  const at = wasm.oj_request(request.length);
  new Uint8Array(wasm.memory.buffer, at, request.length).set(request);
  const length = wasm.oj_say(Date.now());
  return new TextDecoder().decode(new Uint8Array(wasm.memory.buffer, wasm.oj_answer(), length));
}
say("kind\n" + manifestText);        // once for each kind: the text of its kind.oj
say("load\n" + patchText);           // "ok", or "why ..." lines and "refused"
say("set lp.cutoff 800");            // "undo unset lp.cutoff\nok"
say("layout tidy");                  // a place for every node
```

| Request | Answer |
|---|---|
| `kind`, with a manifest after the first line | the kind is known from now on |
| `load`, with a patch after the first line | the patch is this one |
| an op | `undo <op>` lines, and with a peer name a `stamped <line>` (`layout stamped <line>` for an op of the layout, as `oj serve` says it) |
| `patch`, `check` | the patch as `is <op>` lines; `ok` when it compiles |
| `kinds` | a `kind <json>` line for each kind known, as `oj serve` says them, without where it lies, whether it was shipped or its add-on, nor what `oj serve` says of a written kind (`"written"`, `"allowed"`, `"texts"`, `"problem"`): a page runs only the modules built for it |
| `peer <name>` | ops are stamped from now on, and what is loaded is stamped now |
| `merge`, with stamped ops after the first line (each may start with `stamped ` or `layout stamped `) | `op <op>` for each change, and `problem <reason>` lines if the patch does not compile now |
| `log` | every stamped op as a `stamped <line>` |
| `layout` before `load`, an op, `patch`, `check`, `merge`, `log` or `tidy` | the same for the layout, which lists as `at <op>` lines |
| `group`, `ungroup`, `inside <kind>` and a change inside, as `oj serve` takes them | what `oj serve` answers; also, since no one else tells or writes it, what it would tell every client (`op`, `layout`, `inside`, `kinds changed`, `problem`), and what to keep (`stamped`, `layout stamped`, `own`) |
| `own` | the kinds of the project (its groups), as `own <kind>` and `own <kind> <change>` lines that make them from nothing |
| `own load`, with those lines after the first line (without `own `) | the kinds they name are these, the others stay; `own` lines for those that changed, and a `problem` for a line that cannot be taken |
| `own only`, with those lines after the first line | as `own load`, and the kinds they do not name go |

- **Two pages merge live.** Each says `peer <name>` and sends the other the `stamped` lines it is answered with, over any connection; the other says `merge` with them. Both then hold the same patch, by the rules of [merging](#merging-two-copies). A page that kept a log says `peer`, then `merge` with the log, and does not `load`.
- A merge may leave a patch that does not compile. It is still taken, the answer says the problems, and such a patch takes any op that applies until it compiles again.
### Running kinds in a page

A kind is a WebAssembly module of its own, and the core imports nothing, so it cannot call one. The page does. `oj build song.oj --out web/kinds` fills a folder with what the page needs: `kinds.txt` with the id of every kind on a line, for every kind its `<kind>.oj`, for a built kind its `<kind>.wasm` (a `kind.sig` kind's too, compiled by `oj`; a written kind's only once it is allowed on the computer that builds), and for a kind made of a patch its `<kind>.patch.oj`. It refuses a folder where one of these would be the patch itself.

```js
const kinds = [];                    // the exports of each kind's module, by the number the core gives it
const text = async (file) => { const got = await fetch(`kinds/${file}`); return got.ok ? got.text() : null; };
async function kind(id) {
  say("kind\n" + await text(`${id}.oj`));
  const inside = await text(`${id}.patch.oj`);                 // a kind made of a patch
  if (inside !== null) return say(`inside ${id}\n${inside}`);
  const file = await fetch(`kinds/${id}.wasm`);
  if (!file.ok) return;                                         // a host kind such as audio.out
  const { instance } = await WebAssembly.instantiateStreaming(file, {});
  const { memory, oj_state_bytes } = instance.exports;
  const answer = say(`module ${id} ${memory.buffer.byteLength} ${oj_state_bytes()}`);   // "module 3\nok"
  kinds[Number(answer.split(/\s/)[1])] = instance.exports;
}

for (const id of (await text("kinds.txt")).split("\n").filter(Boolean)) await kind(id);
say("load\n" + patchText);
say("run 48000");                    // the loaded patch runs from now on, at this sample rate

// One block of sound, at most 128 frames, and every tick of another clock that falls inside it.
// `input` is what a microphone took meanwhile, frame by frame (leave it out for silence).
function block(frames, input, channels) {
  if (input) new Float32Array(wasm.memory.buffer, wasm.oj_input(channels), frames * channels).set(input);
  wasm.oj_run(frames);
  for (let at; (at = wasm.oj_next()); ) {
    const [what, k, a, b, len] = new Uint32Array(wasm.memory.buffer, at, 5);
    const rate = new Float32Array(wasm.memory.buffer, at + 20, 1)[0];
    const { memory, oj_process } = kinds[k];
    try {
      if (what === 2) { oj_process(a, b, len, rate); continue; }           // run a node
      const short = a + len - memory.buffer.byteLength;
      if (short > 0 && what === 3) { wasm.oj_failed(3); continue; }        // bytes that are not there
      if (short > 0) memory.grow(Math.ceil(short / 65536));
      const theirs = new Uint8Array(memory.buffer, a, len);
      if (what === 4) { theirs.fill(0); continue; }                        // a clean state
      const mine = new Uint8Array(wasm.memory.buffer, b, len);
      if (what === 1) theirs.set(mine);                                    // into the kind
      else mine.set(theirs);                                               // out of the kind
    } catch {
      wasm.oj_failed(what === 2 ? 1 : 2);                                  // the kind failed, or no memory
    }
  }
  return new Float32Array(wasm.memory.buffer, wasm.oj_heard(), wasm.oj_heard_len()).slice();
}
```

`block` returns what the `audio.out` nodes were given, held under full scale as for a card: for each frame one sample per channel. What `oj_input` was given is heard by every `audio.in` in the block that follows, and in no other. Everything else is decided in the core, by the code the `oj` host runs: where a node's inputs and outputs lie in its kind's memory, how what a kind wrote is checked, and when each clock ticks. But for that ceiling a page plays the shipped examples to exactly the samples `oj render` gives; a test holds it to that.

| Request | Answer |
|---|---|
| `inside <kind>`, with a patch after the first line | the kind made of a patch holds this patch |
| `module <kind> <bytes of its memory> <bytes of a node's state>` | `module <number>`: the page keeps the instance under it |
| `run <sample rate>` | the patch runs from now on; an edit is taken in at the next block |
| `run <sample rate> sound\|pictures` | the same for one of two engines that share a patch, see [pictures beside the sound](#pictures-beside-the-sound) |
| `told` | what happened since it was last asked: `print <node> <text>` and `failed <reason>` lines, the newest 1,000 |
| `watch <node>.<port>` | `value <port> <what the output holds or carries now>`, written as [a served patch says it](#the-engine-as-a-service). A stream or an event output is followed from the first `watch` on, and let go when it is not asked for in two seconds of sound |
| `tap <node>.<port>`, `tap <node>.<port> <frame>` | every sample of a stream from that frame on, as [a served patch gives it](#the-engine-as-a-service) |
| `pixels <node>` or `pixels <node>.<port>` | `pixels <what> <width>x<height>`, and the pixels are at `oj_pixels()`: the picture a `picture.out` node last read, or the one an output holds now; `pixels <what> elsewhere` when the other engine makes it |
| `pixels <what> since <number>` | the same with a number after the size that tells this picture from others, or `pixels <what> same` while it is still the one of that number |
| `photo` | a file a `picture.file` reads that is not decoded yet, at `oj_bytes()`; no bytes when there is none |
| `photo <width> <height> <words>`, with the pixels after the first line, or `photo unreadable`, with why | the picture of the file asked for last; the words are what the node's `said` gives |
| `blob <hash>`, with the bytes after the first line | the bytes a `blob:` constant names. They are checked against the hash and answered `ok`, or `refused` when they are not those bytes. `blob <hash> checked` says the page has checked them itself and they are taken as they are: hashing 16 MB in the module takes over a tenth of a second, so a page does it off its audio thread |
| `missing` | `missing blob:<hash>[:name]` for each blob the patch names whose bytes the page has not given |

- An edit that leaves a patch that does not compile is not run: the patch as it was keeps running, as with a served engine.
- A node whose kind has no module in the page, or is run by a worker program, does what its kind does on failure, and `told` says so once. Load the module and it runs.
- A kind that fails is silenced and the rest runs on. Its node stays silent through later edits, until the page loads the kind's module anew or says `run` again. A job runs when its inputs change; the page keeps no results between sessions.
- A module is used for the `kind.oj` it was loaded with. Say another `kind.oj` for it and its nodes are silent, and said so, until the module is loaded again. Loading a module, like `oj_run`, lets go of a block that is under way.
- A page cannot stop a kind that runs on, and a kind may grow its own memory as far as the browser lets it. `limit memory` holds for what the core asks of a kind's memory, and `limit time` does not hold. Run the core and the kinds in a worker thread of the page, which the page can end, when the kinds are not yours.
- A `picture.out` keeps the last picture it read, at its own rate, as the host does. `pixels <node>` holds it for the page: `oj_pixels()` is where its pixels are and `oj_pixels_len()` how many bytes, four a pixel as a canvas takes them, until the next `pixels` request. A picture that was never made is `0x0`. Draw it:

  ```js
  function show(node, canvas) {
    const [, , size] = say(`pixels ${node}`).split("\n")[0].split(" ");   // "pixels show 160x90"
    const [width, height] = size.split("x").map(Number);
    if (!width || !height) return;
    const pixels = new Uint8ClampedArray(wasm.memory.buffer, wasm.oj_pixels(), wasm.oj_pixels_len());
    Object.assign(canvas, { width, height });
    canvas.getContext("2d").putImageData(new ImageData(pixels.slice(), width, height), 0, 0);
  }
  ```

- `ctl.probe` says nothing by itself in a page: `watch` what is wired into it.
- A page gives the bytes of a blob itself, from wherever it got them (`oj blob` files, a fetch from an engine, a file the person dropped). The body of `blob <hash>` is bytes, not text, so it is written into the request as it is. Until the page gives them, the input is empty and `told` says `missing blob:<hash>` once.

  ```js
  function give(hash, bytes) {                       // bytes: a Uint8Array
    const head = new TextEncoder().encode(`blob ${hash}\n`);
    const at = wasm.oj_request(head.length + bytes.length);
    const room = new Uint8Array(wasm.memory.buffer, at, head.length + bytes.length);
    room.set(head);
    room.set(bytes, head.length);
    const length = wasm.oj_say(Date.now());          // "ok", or "why ..." and "refused"
    return new TextDecoder().decode(new Uint8Array(wasm.memory.buffer, wasm.oj_answer(), length));
  }
  ```

### Pictures beside the sound

A picture takes longer to make than a block of sound lasts, so neither `oj serve` nor a page makes one where the sound is made.

`oj serve` runs the nodes of the main clock, and of clocks of their own, whose kinds make or read a picture on a thread of their own (`oj/src/beside.rs`). The thread is asked at each tick for what is due, with the numbers, colours, texts and pictures those nodes read, and the engine takes what they gave between two blocks, so a picture is seen a tick later. A node that hangs is silenced after a second, and no block waits for it. A node that leads to a job stays with the engine, since a job is asked with inputs that belong together: a slow picture before a job still holds the sound. A render waits for every picture.

A page runs two engines that hold the same patch and take the same edits. One is started with `run <sample rate> sound` and runs every clock whose nodes carry no picture; the other, in a worker, with `run <sample rate> pictures`, and runs the rest (`oj-web/src/split.rs`; the page's side is `src/core/web/pictureLink.ts`). When any clock carries a picture, the main clock goes to the worker too. A patch without pictures needs no second engine: `parts` answers `ok` once it does. `run <sample rate>` alone runs everything in one engine, as a render does.

| Export | What it does |
|---|---|
| `oj_asks()` | in the engine that sounds, after a block: the ticks due in the other one, with the numbers and colours read there. `oj_message_len()` bytes, 0 when none is due |
| `oj_tick()` | in the other one, with those bytes written at `oj_request(len)`: starts these ticks, then ask `oj_next()` as for a block. 0 when the two do not hold the same patch: say it the whole patch again |
| `oj_gives()` | what the ticks gave: numbers, colours, texts, and of a picture its size, `oj_message_len()` bytes. The picture itself goes along only when a node that sounds reads it |
| `oj_take()` | in the engine that sounds, with those bytes written at `oj_request(len)`: takes them |

Send one message at a time. While its answer is on the way the frames add up, so pictures that take long come less often, and the sound never waits. `leave <hash>` tells the engine that sounds that the bytes of a blob went to the other one: `ok` when only pictures are made of it.

## Trust: pinning kinds

A kind is code, and a kind folder can change after you looked at it. `oj pin song.oj` writes `song.oj.pins`: every kind the patch uses that is made of files, each with the hash of everything in its folder. It includes the kinds inside a kind made of a patch and the converters the compiler puts on wires. From then on a pinned kind that is no longer that version does not run: `oj check`, `oj render` and a served patch all refuse, and name the kind. Look at what changed, then run `oj pin` again. Keep the pins file with the patch when you give it to someone. A pinned kind is built from the source that was checked, and a built module in `kinds/.cache` is used for it only if this computer built it from that source (it keeps a list in `~/.cache/openjammer/built`, and builds in a folder of its own beside it); any other is built again.

The trust mode says what has to be pinned. It is the word in `OJ_TRUST`, or in `~/.config/openjammer/trust`:

| Mode | A kind runs when | Unconfined builds and workers |
|---|---|---|
| `open` (the default) | it is there; pins are kept when the patch has them | allowed, with a note |
| `cautious` | it is a shipped kind, or it is pinned; a plugin when its file is allowed with `oj grant` | refused |
| `locked` | it is pinned; never a plugin | refused |

A locked computer runs other people's patches and decides nothing itself: `oj pin` and `oj grant` are refused there, so pins and the list of allowed workers come from someone who looked. A kind that a served patch writes itself, a group or a change made inside one, is pinned by the engine as it writes it when the patch pins that kind or the mode is cautious, and refused in locked mode. The engine changes and pins such a kind only when its files are still the version pinned (and, in cautious mode, only when it is pinned at all): a kind changed from outside since it was pinned is refused until someone looks at it and runs `oj pin` (see [Groups](#groups-making-one-from-nodes)). A word that is not a mode stops `oj` instead of falling back to open.

Pins say a kind is the one that was looked at. They do not say who made it: signed kinds are not built yet.

### Written kinds

A kind whose id starts with `made.` and whose folder holds `kind.sig` (see [A kind written in kind.sig](#a-kind-written-in-kindsig)) or `kind.rs` is code someone wrote, often an assistant, so it runs only once the person allowed this exact version of it, in the grants file a worker's grant goes in: `oj grant made.wobble song.oj`. Until then `oj render` refuses the patch with how to allow it, and a served patch plays on with the node quiet, or its sound passing through untouched for an output with `fail=bypass`, and says `failed node '<node>' waits: ...`. An edit is a new version, which waits for a grant of its own; a program that does not build says why before it asks. A written kind runs only what `oj` compiled from the version allowed: a module in `kinds/.cache` is taken for it only when this computer's list of builds says it built that module from that version (otherwise its source is compiled again and the cached file replaced), and a module built ahead of time is never taken. Frozen, the kind is a version of its own, its source together with the `kind.wasm` beside it, allowed again; what runs is still compiled from that source, never the `kind.wasm`. `oj build --out` writes the module of a written kind only once it is allowed here, since a page has no grants to ask, and takes away the module an earlier build left in that folder when it is not, or when the source does not compile; each source is read once, so the version allowed is the one written. One run of a written kind's node may take 5 ms, not 0.1 s, where the sound waits for it: that deadline, not the language, is what stops a slow one, since a `kind.rs` may loop for ever. The locked mode refuses the grant, as for a worker. A written `kind.rs` gets all of this, and the build limits every `kind.rs` has (see [What the engine guarantees](#what-the-engine-guarantees)); it needs a Rust compiler, and has no crates: it is one file with the prelude, built with `rustc` alone. A written kind has one source: a folder with both `kind.sig` and `kind.rs` is refused.

`oj grant --revoke <kind>` takes back every grant of a kind, whatever its version, in every trust mode: in a turn of its own and replaced in one step, as a grant is written. A served patch notices within a look at the files (150 ms) and the node stops at the next block, whatever else keeps the patch from being built again: an edit of this kind or of another that does not build, a pin that refuses an edit, a patch file that does not read, a kind of the patch that is gone. The revoke is applied to the plan that plays, not only to a new one. With `--json` it says `{"kind":...,"revoked":<lines taken out>,"grants":...}`.

### Allowing a worker from an app

`oj grant` is the one place a yes for a worker is recorded. An app that has no terminal (the desktop app) asks the person in a window of its own and runs `oj grant` for them; a page never allows anything for itself, since it can neither run `oj` nor write the grants file.

```bash
oj grant picture.codex song.oj --show --json            # the facts to show, nothing allowed
oj grant picture.codex song.oj --version <hash> --json  # allow exactly the version that was shown
```

`--show` says what `oj grant` would allow and allows nothing (for a plugin kind `--show`, `--json` and `--version` are refused, and nothing is allowed; a kind in the sandbox answers `{"kind":"<kind>","worker":false,"written":false,"allowed":true}`); with `--json` it is one object: `kind`, `worker` and `written` (whether it is a worker or a written kind), `version` (the hash the yes is tied to), `dir`, `program` (the worker's command), `needs` (each line with `line`, `what` and `detail`, and for `needs program` where it is found now: `found`, `file`, `reads`, and `runner` for a script, or `"found":null`), `sends`, `costs`, `resume` when the kind says it, `allowed` and `grants` (the file the yes goes in). `--version <hash>` allows the kind only when it is still that version, and writes exactly that version, so that a kind changed after the window showed it is refused (`no longer the version that was shown`) and shown again. The grants file is changed in a turn of its own and replaced in one step, so two `oj grant` at once both keep their line and a served patch that watches it never reads half of it. A served patch notices the new grant without a restart (see [The engine as a service](#the-engine-as-a-service)).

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

## Kinds built ahead of time

An installed app carries the shipped kinds built, so that it plays with no compiler on the computer:

```sh
oj prebuilt build prebuilt    # a <kind>.wasm for every shipped kind built from source, and an index
oj prebuilt check prebuilt    # which shipped kinds the folder lacks or holds stale modules of
```

- **Where.** `oj` reads the folder in `OJ_PREBUILT`, else `prebuilt` beside the shipped `kinds` (in `OJ_HOME`; else in `share/` beside the folder `oj` is in, as an unpacked `oj-<version>/bin/oj` has them; else `core/prebuilt` in a checkout, which git ignores). The desktop installers build it (`bun run build:core-bundle`); it is not kept in git.
- **What is in it.** `index` starts `oj prebuilt 1` and `interface <n>`, then a line `kind <id> <key> <sha-256 of the module>` for each kind. The key is the hash of everything the module is made from: the interface, the prelude, the manifest, the source and the wrapper `oj` puts around it.
- **When it is used.** For a shipped kind (one found in the shipped `kinds` folder, not a kind of the same name anywhere else), `oj` takes the module when the key of the source it would build now is the one in the index and the module's hash is the one listed, before its cache and before the compiler. Otherwise it builds the kind as before: a developer's edit is built and heard. With neither a matching module nor a compiler, the kind is refused at once and the message says why (no module, edited, not a shipped kind, pinned, or a module that is not the one listed).
- **Compiled before it is asked for.** `oj serve` turns the modules of this folder into machine code beside the engine as soon as the patch plays, one after another. So the first node of a kind put into a patch that plays holds the engine for a few milliseconds, not the 40 to 95 that compiling it takes, which the card does not wait for. A kind that is not in the folder is compiled when a node asks for it.
- **Pinned kinds.** A kind a patch pins (or that the trust mode holds) never runs from this folder: as with the cache, it runs only from a module this computer built from the version that was looked at, or from a frozen patch. On a computer with no compiler, freeze such a patch where there is one.
- **The check.** `oj prebuilt check` compares keys and hashes, not the bytes the compiler would make, so it needs no compiler and does not depend on two builds being identical. It fails when a kind has no module, when its source changed since it was built ahead, when a module is not the one listed, or when the folder lists a kind that is not shipped.
- **Trust.** A prebuilt module is as trusted as the `oj` beside it: both come from the installer. It is checked against its index, but the index is not signed. It runs in the same sandbox as any other kind.

## What the engine guarantees

- A patch that does not compile never runs. `oj check` prints every problem at once, each naming the node and port.
- The work order is fixed at compile time and is the same on every machine: a patch renders to the same samples each time.
- Running a block allocates nothing.
- A running kind cannot reach outside its own memory. It has no imports: no files, no network, no clock. The one exception is a kind run by a worker, which you allow by name and version and which is confined on Linux to what its manifest asks for.
- Building a kind is confined on Linux. `oj` compiles `kind.rs` with the host's `rustc`, and on Linux 6.2 or newer that compiler runs under Landlock: it can read its own toolchain and the system's libraries, write only inside one build folder, and open no network socket, TCP or UDP (a seccomp filter closes them, since Landlock covers TCP alone). The compiler gets none of the caller's environment. `oj` also refuses source that names the macros that read files or the environment (`include_bytes!`, `env!` and their relatives), inline assembly or `mod`.
- Building a kind has limits. The compiler of a `kind.rs` may take 30 s; then it is stopped with every process it started (its process group, on Unix) and the build says `kind '<kind>' did not compile in 30 s`. On Linux the confined compiler, with the linker it starts, has 4096 MiB of address space (`RLIMIT_AS`, set by `oj __compile`); the largest shipped kind builds in 512 MiB. Elsewhere only the time limit holds: macOS does not enforce an address-space limit, and on Windows a limit of memory, and a stop that reaches the processes the compiler started, need a job object, which `oj` does not make yet (a stopped build there ends the helper, and the compiler it started may run on to its end).
- On macOS, Windows and Linux kernels older than 6.2 the compiler does not count as confined and you should rely only on that refusal. Linux 5.13 to 6.1 still applies the limits it has, but they cannot stop the compiler from emptying a file. `oj` prints a note when this happens. Build kinds from people you do not trust in a container there, or set `OJ_REQUIRE_SANDBOX=1` to make such a build fail. A program that uses the `oj` library directly must call `kinds::confine_builds_with` to get the confined compiler.
- A kind that panics, runs past its time limit or asks for more memory than it may use is stopped, and each of its outputs does what its port says: hold, zero or bypass. The rest of the patch keeps running and `oj render` reports the fault.
- A value input is clamped to the range in `kind.oj` before the kind sees it. An output that is not a finite number becomes 0, in a colour and in a trigger too. A text that is not valid UTF-8 is repaired before anything reads it, and a kind that publishes a picture whose size does not match its pixels is silenced.

## Speed

`oj bench 1000` runs 1,000 nodes with every kind in its own sandboxed module. On a shared 2.3 GHz cloud Xeon a block of 64 frames at 48 kHz takes a median of about 130 µs, which is 10% of the 1,333 µs the block allows (130 ns per node). The slowest block in a run varies on that shared machine and has not been measured on real audio hardware.

A kind's Rust is compiled with WebAssembly's vector instructions, so a plain loop over whole slices works on four samples at a time: `for (out, x) in output.iter_mut().zip(input)`. Indexing (`input[i]`) checks a bound for each sample and keeps the compiler from doing that. So does carrying a value from one sample to the next; a kind whose value is at rest can take a plain loop for that block, as `audio.gain` does.

An instrument asks first whether it has anything to do: with no events in the block and no voice sounding, it fills its output with silence and returns, before it reads its other inputs. In a large set most instruments wait most of the time. On a shared 4-core cloud machine, 100 `audio.sampler` nodes that hold samples and play nothing took about half of one core without that, and take about 3% with it.

## Layout

| Path | What |
|---|---|
| `oj-core/` | patch, ops, kind manifests, compiler, executor, clock timing, where a run lies in a kind's memory, merge rules, layout rules. `no_std`, no dependencies, no `unsafe` |
| `oj/` | the `oj` command: kind discovery and build, the WebAssembly sandbox, the service, its socket and its WebSocket door, live sound, notes played live and MIDI devices, the merge log, the layout file, stored bytes, pins and the trust mode, WAV, FLAC and PNG output, and renders a served patch asks for |
| `oj/host/` | the manifests and READMEs of host kinds that have them (`keys.in`, `midi.in`), and the README of `ctl.transport` |
| `kinds/` | the shipped kinds |
| `addons/` | the add-ons they belong to (see [Add-ons](#add-ons)) |
| `examples/` | patches that the tests render |
| `oj-comfy/` | ComfyUI workflows: read as they are saved, their sockets found, and the prompt for a run made |
| `oj-transport/` | the transport, `ctl.transport`: tempo maps and the playhead, run by `oj` and by `oj-web`. Its manifest is `oj-transport/kind.oj` |
| `oj-group/` | groups: nodes made a kind made of a patch, taken apart, and changed inside, used by `oj` and by `oj-web` |
| `oj-notes/` | notes played live, `keys.in` and `midi.in`: notes and controllers due on their frames and a `midi.in`'s map, run by `oj` and by `oj-web` |
| `oj-wire/` | the shared memory between the engine and a plugin host, and the only unsafe code of the plugin path |
| `oj-plughost/` | `oj-plughost`, the process plugins run in: it scans one plugin file, or hosts plugins for an engine, through `oj-hosting` |
| `oj-video/` | `oj-video`, the process a node of live video runs in: it takes frames from a camera or another program, or gives them to other programs (PipeWire on Linux) |
| `oj-hosting/` | the plugin host itself: scanning, loading and running CLAP plugins (`clap-host`), and VST3 and AU through the bundled JUCE host (`juce`, which `oj-plughost`'s `juce` feature turns on). |
| `oj-hosting-probes/` | deliberately unusual CLAP plugins that `oj-hosting`'s conformance and robustness tests host |
| `oj-plugtest/` | the CLAP plugins the tests host: a gain, a tone, one that crashes and one that is slow |
| `oj-web/` | the core for the browser: one WebAssembly module that edits, checks, lays out, merges and runs a patch |
| `canvas/` | the canvas: a page of plain files that the engine hands out, and its fonts with their licences |
| `SKILL.md` | the same guide written for coding agents |
| `skills/` | guides for coding agents on one subject each: `comfyui` for working with the person's ComfyUI, `picture-codex` and `picture-banana` for making them with Codex and with the Antigravity CLI, `picture-openai` for an images API |

`core/` is its own Cargo workspace, apart from the desktop app's.

## Not built yet

- Clocks on their own threads, and jobs in the sandbox that run beside the patch instead of holding it up (a worker's job does, in a served patch). A served patch reads an earlier result's picture back on the engine's thread for the first `pixels <hash>` of it, and a finished worker job's outputs are checked and put in the shared results there: a few milliseconds for a picture of six megapixels, not measured against a sound card yet. `oj make` writes PNG files without compression, as `oj render` does.
- In playing: MIDI output, MIDI 2.0 devices with their own 16-bit velocities, per-note expression (MPE), aftertouch, and a bend for each channel (`bend` is the last bend of any channel the node takes). Notes in a page that runs the module without an engine. MIDI devices have been tested with virtual devices only, not yet with a controller.
- Stereo versions of the older shipped filters, and more than two channels at `audio.out`. Picture formats other than 8-bit sRGB, colour profiles, picture files other than PNG and JPEG (and PNG files of fewer than 8 bits or interlaced), and reading video files. PNG files a render writes are not compressed (a result kept with `results keep` is). A picture is copied into a kind's memory when it changes and out again when one is made; that copy is the sandbox's cost per megapixel and has not been measured yet.
- On the canvas: what is listed under "The canvas". In live sound: a choice of channels on the output card, more than one sound input at once (every `audio.in` hears the one input the service opened), resampling (an input runs at the patch's rate or is refused), and compiling a new kind's module off the engine thread, so that adding a kind cannot be heard. A served patch with live sound, in and out, and a node on a device of its own, has been tested on the null devices and files only, not yet on a sound card.
- Confining a worker on macOS and Windows, and limiting a worker's network to the host it names. `picture.comfyui` and `picture.openai` are tested against fakes only. Your ComfyUI workflows as nodes were tried on a real ComfyUI 0.50 on Linux with pictures; sound and video outputs, `https` addresses and a ComfyUI on macOS or Windows were not.
- Signed kinds. Kinds built to native code: measured and left out, see "Freezing a patch".
- In plugins: an editor embedded in the canvas rather than floating, and remembering a window's place per node, presets as a list, VST3 and AU in the default developer build (the installers have them; see VST3 and AU), a plugin's own preset change reported back as values where the plugin does not tell its host (Dexed's program does not, so a restored state's sound is covered by the patch's port values), ramps of parameters a plugin has no port for (`more` values jump), sidechains and more than one audio port a side, a search over a plugin's parameters by more than name, the plugin picker of the canvas, a host per instance rather than per file, pinning a plugin with the patch (a grant is this computer's), and confining the host on macOS and Windows. A served patch that saves a plugin's state, or opens a plugin it did not use yet, holds the engine while it does (a few milliseconds for the test plugins). CLAP plugins have been tested with the test plugins in `oj-plugtest` only; VST3 with Dexed 0.9.8, Surge XT 1.3.4 (and its Effects) and ChowKick 1.2.0 on Linux; AU not at all.
- Hardware drivers.
- In rendering: a stretch of the song between two locations, normalising, metadata (a title, an ISRC) in the file, linear prediction and stereo decorrelation in FLAC (it is about half a WAV, where a full encoder gets a little more), and a lower priority for the render's thread than the engine's.
- In the transport: punch in and out, a declick on stop and on a jump (the old engine's), a transport that follows another (MIDI clock, Ableton Link), swing, and `transport` requests to a page that runs the module (a page runs the transport, but has no requests for it yet). A tempo map's glides are straight in beats per frame against beats, as in the old engine; other curves are not built.
- Changing a kind's `State` layout resets that kind's nodes; there is no migration.
- Stored bytes: a kind reads a whole blob from its own memory, so a large one counts in full against the kind's limit. A read-only view handed over in pieces, so that a 1 GB soundfont needs only the part that plays, would need an import and is not built. A page fetches bytes for itself; the module does not ask for them.

## The name

This command keeps the name `oj` (decided 29 November 2026). The repo's developer tool is also called `oj` today (`bun run oj`, in `scripts/oj`) and gets a new name before this command is installed on a shell path. Until then the two never meet: one runs through `bun run`, the other from `core/target`.

## Tests

```bash
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
```

`just core` runs all three from the repo root, and CI runs it when anything under `core/` changes.
