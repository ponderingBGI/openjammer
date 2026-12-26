# Kinds

## A kind

A kind is a folder named after its id with three files. All three are required, except that a written kind (`made.*`, see [Written kinds](trust.md#written-kinds)) may leave out `README.md`. A kind may be written in `kind.sig` in place of `kind.rs` (see [A kind written in kind.sig](#a-kind-written-in-kindsig)).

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

A source that names `stretch::` also has the files that `audio.player` is stretched with, as they are: `stretch::Reader` reads a sound at another tempo in its own key, through a `Wave` the kind writes for it, and `attacks` finds the attacks that stay whole. `audio.looper` shows how. There is one such code, so a loop, a song and a clip are stretched alike.

## A kind written in kind.sig

In place of `kind.rs`, a folder may hold `kind.sig`: a program in a small signal language that `oj` compiles itself, in its own process, straight to the kind's module (`oj/src/sig.rs`). It needs no Rust compiler, so it builds on any computer that has `oj`. A folder with both is refused. Its `README.md` is welcome but not needed: the desktop app writes a written kind as `kind.oj` and `kind.sig` alone. Its id starts with `made.` (`kinds/made.wobble/`), so that a kind someone wrote never takes the place of a shipped one, and it is a **written kind**: it runs only once this version of it is allowed (see [Written kinds](trust.md#written-kinds)). A `kind.rs` whose id starts with `made.` is a written kind too.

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

### Loops and tables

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

## Ports: flow and type

A port line is `in|out <name> <flow> [<type>] [key=value ...]`.

| Flow | What moves | Types |
|---|---|---|
| `stream` | one sample per frame | `audio` (the default) |
| `value` | one thing per block; the latest wins | `number` (the default), `colour`, `text`, `picture`, `bytes`, or a name of your own with a dot in it |
| `event` | things that happen on an exact frame of the block | `note`, `trigger` (name one) |

A wire joins two ports of the same flow and the same type. Anything else needs a converter kind between them, and `oj check` says so.

**What a number is.** Two more words on a port line tell a person, and an agent, what its values are. They change nothing in how the kind runs:

- `choices=up,down,up_and_down` is for a value that chooses. Of a number the value is the place in the list, from 0, and the line says that range too: three choices need `min=0 max=2`. Of a text the word itself is the value (`in fit value text default="contain" choices=contain,cover`); the kind still says what it does with any other. `choices=off,on` is a switch. A word is letters, digits, `-`, `.` and `_`, which is shown as a space. An output can have them too, to be read out as a word.
- `step=1` is for a number that counts: a dial on it goes by ones.
- `as=offset` on a number output says that it gives no value but a movement: a part of the whole way of the input it goes to, from -1 to 1. The input keeps the value it is set to, which a hand, a lane of the song or a knob goes on turning, and the engine adds the two where the kind reads it, within the input's own `min` and `max`. An input whose `max` is a hundred times its `min` or more, both above 0, is moved by equal ratios. `ctl.sway` does this.
- `as=own` on a number input of such a kind is for what turns that input by a wire: a knob of a device, a fader. The movement goes around what is wired there, in place of the value the input is set to, and with nothing wired it goes around that. The kind itself has no use for it.

`kinds` gives both as `"choices"` and `"step"`. They are left out of the hash a kind is pinned and allowed by, so a kind that gains them is the version it was.

**A node that plays on after a crash.** A kind with an event trigger input `resume` and a value output `resume` is asked where it is and told where to go on. The output says how many seconds along what it plays is, and less than 0 while it plays nothing. The engine writes that down once a second, and when a node begins or ends to play. When an engine ends without a word, the next one gives each such node one trigger on `resume`, in its first block, with what was written and the seconds gone by since added up. `data[1]` of the trigger holds the seconds gone by alone, for a node that does not move on by a second in each second, such as a song played faster. `audio.looper` and `audio.player` have the two. A transport goes on in the same way (see [live.md](live.md)).

An input may follow a node the patch has one of without a wire: `in click event trigger from=ctl.transport.click` reads the `click` output of the patch's one `ctl.transport` whenever the patch neither wires nor sets that input. The compiler puts the wire in; the patch file does not hold it. With `unless=<input>` beside it, it follows nothing while that other input of the kind is wired: `note.steps` keeps time with the song unless something is wired into its `step`. With no node of that kind the input is as an unwired one, and with two or more it must be wired to the one it follows, which `oj check` says. Where the name after the kind is no output of it but an input, what is followed is what goes into that input: `in audio stream from=audio.out.audio` of `audio.recorder` hears what the patch's one speaker does, also what is wired there later; with two speakers, or where the recorder's own take is played by the speaker, it hears nothing until it is wired. The nodes inside kinds made of a patch count among them, however deep they are, and the kind followed may itself be made of a patch, also at any depth: the wire then goes to the output inside that its port leads from. Inside a kind made of a patch, an input that the kind lets out (`in ... -> node.port`) is the patch around it to wire or set; which node it follows is asked only when that patch does neither. This is how every metronome and looper of a patch follows its transport (see [The transport](#the-transport)); the core knows nothing of what the node it follows is.

## Colour and text

A `colour` is four numbers: red, green, blue and alpha in linear light, where 1 is full. A kind reads one with `p.colour(port)` and writes one with `p.set_colour(port, [r, g, b, a])`. `colour.hsv`, `colour.mix` and `colour.split` are the shipped kinds.

A `text` can be any length. A kind reads one with `p.text(port)` and writes one with `p.set_text(port, text)` or `p.write(port, format_args!("{} dB", level))`. An output a kind does not write in a block keeps its text. Wiring a text hands on a pointer, never a copy, and the same text written again does not count as a change. `text.join` and `text.number` are the shipped kinds, and the host kind `ctl.print` shows a text each time it changes.

`examples/label.oj` shows a sweep as a colour and as a line of text.

## Pictures and bytes

A `picture` is one frame of pixels: 8-bit sRGB with straight alpha, four bytes a pixel, rows from the top. A video is a picture that changes. A kind reads one with `p.picture(port)`, which gives `width`, `height` and `pixels`, and makes one with `p.new_picture(port, width, height)`, which returns the pixels to fill. `srgb_byte(linear)` and `linear_light(byte)` convert between a pixel's bytes and the linear light a `colour` uses. The engine refuses a picture whose size does not match its pixels.

`picture.fill`, `picture.blend` and `picture.average` make, combine and read a frame. The host kind `picture.file` gives the picture a PNG or JPEG file holds: the file is a blob kept beside the patch, as a sample is, turned upright as its EXIF data says, and made smaller to fit 4096 a side when it is larger (`oj/host/picture.file/README.md`). `picture.average` is the bridge to everything else: its `brightness` and `colour` outputs let a picture drive a sound or a lamp with one wire. The host kind `picture.out` shows a picture, and `oj render --pictures DIR` writes the last one each such node read as `DIR/<node>.png`. `examples/wash.oj` fades between two pictures and lets a tone follow the brightness.

Two sandbox jobs help when working with references. [`picture.sheet`](../kinds/picture.sheet/README.md) places up to four views in one row, keeping their proportions and never enlarging a photo. [`picture.same`](../kinds/picture.same/README.md) compares decoded pixels. Check `valid` first, then `same` for an exact copy. Its separate `similarity` score is a hint for reviewing near copies. Neither job contacts a service.

[`picture.crop`](../kinds/picture.crop/README.md) and [`picture.mask`](../kinds/picture.mask/README.md) take the same rectangle in parts of the picture, measured from the top left. [`picture.resize`](../kinds/picture.resize/README.md) takes a size in pixels. Leave one side at zero to keep the proportions. [`examples/sheet.oj`](../examples/sheet.oj) puts two crops side by side and shows a soft mask for the first one.

`bytes` is anything else, read with `p.bytes(port)` and made with `p.new_bytes(port, len)`. A patch sets a `bytes` input to stored bytes with a `blob:` constant. A type name with a dot in it, such as `model.weights`, is a type of your own: the core hands it on untouched and a wire joins it only to a port of the same name. That is how a handle from another system passes through a patch.

A LoRA travels as `model.lora`. To use one you kept, give the safetensors file as a `blob:` to [`lora.read`](../kinds/lora.read/README.md) and wire its `lora` output to a `model.lora` input. Its `said` tells you the base, rank, trigger and licence it found, or why it could not read the file.

`dataset.images` is one such type. Its bytes are an uncompressed POSIX ustar archive. The first pair is `0001.png` and `0001.txt`, the next is `0002.png` and `0002.txt`, and so on, all at the top level. Each picture is an 8-bit RGBA PNG. Its text file holds just its caption in UTF-8 and a newline. A set fits in one blob, at most 256 MiB including the headers and padding.

Text, pictures and bytes are **blobs**: they never change once made, a wire hands on a pointer, and the same bytes written again do not count as a change. A kind that makes a blob has value ports only, because blobs are made off the audio clock (see below). A kind with a stream or an event port may take blobs in: `audio.sample` reads a sample where it lies.

## Stored bytes: blob constants

Some things a patch needs are not a number, a colour or a text: a sample, a recorded loop, a plugin's saved state, a key map, a soundfont. A patch names such bytes by their SHA-256 and never holds them:

```
node kick audio.sample sample=blob:e64574dc2c2eb8c2c4ef6d42daae2751d37c9d46055a51ebb98cdf836b316d0c:kick.wav
```

- The constant is `blob:` and the 64 small hex digits of the hash, and after another colon a name for people, which may be left out. It fits a `bytes` input. Two constants with the same hash name the same bytes, whatever their names.
- The bytes lie beside the patch in `song.oj.blobs/`, one file each, named by its hash. A folder that many patches share is looked in after it: `OJ_BLOBS`, or `~/.local/share/openjammer/blobs` (an empty `OJ_BLOBS` means none). A stored file may be up to 1 GiB locally. Sending it over a link is limited to 256 MiB. A file is checked against its name each time it is read, so a damaged or swapped file is never given to a kind.
- Last come the sounds that ship with Openjammer (see [Shipped sounds](#shipped-sounds)).
- **A patch loads before its bytes.** When the bytes a constant names are not there, or are damaged, the input is empty, as an unwired one is, and the rest runs. `oj render` says so in a note, and a served patch says `missing blob:<hash>...` once to its clients. When the bytes come, the input holds them from the next run of its node on. A job made from such an input, directly or through the nodes before it, is not asked while the bytes are missing (it could cost, and would run from the rest alone): it waits, and runs once they come (see [Jobs](jobs.md#jobs)).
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

`oj blob gc` keeps what the patch or its merge log names, since a merge may bring that back. What the kinds frozen beside the patch name is kept too. Nothing else removes stored bytes. A sound file a served patch rendered (see [Rendering to a file](service.md#rendering-to-a-file)) lies in the same folder and nothing names it, so `oj blob gc` removes it: copy it out first.

`audio.recorder` makes them: a served patch keeps each take in `song.oj.blobs` as it is made and says `recorded <node> blob:<hash>:<node>.wav <seconds>`, and `oj render --takes DIR` writes them out. A take is made off the audio clock, which is why that host kind may give bytes from a node with a stream port: its manifest says `host`, which only the kinds `oj` runs itself may say.

`audio.sample` is the shipped kind that reads them: it plays a WAV of 16-bit whole numbers or 32-bit floats, mono or stereo, from its `start` to its `end` (parts of its length; the whole by default) each time a trigger arrives. `examples/kick.oj` plays a kick drum kept in `examples/kick.oj.blobs`. `audio.convolution` reads an impulse response the same way (`examples/room.oj`). `audio.player` plays the file as a person has it, MP3 or FLAC too, a whole song long.

## Shipped sounds

An instrument that ships with Openjammer is a kind made of a patch, and its sound is a stored file like any other: `patch.oj` names it by its hash (`sound=blob:<hash>:grand-piano.ojs`). The files lie in [`core/sounds`](../sounds/README.md), beside `core/kinds`. They are found with no one doing anything, and a project that uses the instrument never holds a copy.

- **`oj` and the desktop app** look in the shipped folder last, after the patch's own and the shared one: the folder in `OJ_SOUNDS`, else `sounds` beside the shipped `kinds`. So a sound is there from the first note of a render and of a patch as it is served. The installers and the headless download carry it beside the kinds. An instrument put into a patch that plays gets its sound as any large file does, read beside the engine.
- `oj blob list` says `shipped` of such a file, and `oj blob check` counts it as here. `oj blob gc` never looks at the folder. `oj freeze` does copy the file beside the patch: a frozen instrument stays as it is, and a later Openjammer may ship another sound in place of the one it names. Nothing else copies it. A patch given to someone with an older Openjammer that lacks the sound says it is missing.
- **A page** (`src/core/web/shippedSounds.ts`) lists the files in its index and fetches one from its own origin when its engine says the patch lacks it, never at the start. It is checked, given to the engine, and kept in a cache of the browser's (`openjammer-sounds`), so another project, a reload and a page with no network have it from the first note. While it is on its way the instrument is silent and its card says `Loading`. When the fetch fails the card says `Not loaded`, and the page tries again once the browser is online, or after half a minute. `missing` does not name it, for there is no file for the person to look for. A render in the page waits for it. A page on a computer's own engine fetches nothing: that engine has its own.
- A file in the folder that no shipped kind names, one a kind names that is not there, and one whose bytes are not its name fail `bun run build:core-bundle` and `bun run build:core-web`.

## Events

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

## Formats: channels and converters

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

`audio.pan` makes a mono sound stereo and turns a sound towards a side, as loud in the middle as without it, `audio.gain` works on either, `audio.mix` is stereo when one of its two sounds is, and `examples/wide.oj` is a stereo patch. The effects `audio.filter`, `audio.distortion`, `audio.delay` and `audio.looper` take mono or stereo and give what they got, and `audio.reverb` takes either and gives stereo. The other shipped audio kinds are mono; a stereo stream wired into one is mixed down by `audio.mono`.

## The shipped kinds

| Kinds | What they do |
|---|---|
| `audio.sine`, `audio.saw`, `audio.noise`, `audio.pluck`, `audio.poly` | make sound; `audio.noise` is white, pink or brown; `audio.pluck` plays notes, `audio.poly` holds up to eight voices while their keys are down (see [Playing live](live.md#playing-live)) |
| `audio.sample` | plays a WAV kept as a blob, from `start` to `end` (a crop) on each trigger (see [Stored bytes](#stored-bytes-blob-constants)) |
| `audio.sampler` | plays notes on up to eight WAV blobs spread across the keyboard: pitch from a root note, loops, an envelope, sixteen voices (the old app's Sampler) |
| `audio.slicer` | chops a sample into pieces, one per key or pad: at its strongest `hits`, or all of the same length |
| `audio.soundfont` | plays notes on a SoundFont 2 blob, a preset of a bank: zones, loops, envelopes, LFOs, filter (the old app's SoundFont node) |
| `instrument.piano`, `instrument.drums` and 28 more | recorded instruments with their sounds, ready to play: a grand piano, electric pianos, guitars, basses, strings, brass, winds, mallets, and a drum kit played with sticks or with brushes ([where the recordings come from](../sounds/SOURCES.md)) |
| `audio.multisample` | plays the recorded instrument it is given: strengths, turns, pedal, loops, what is heard as a key goes up ([its format](../kinds/audio.multisample/README.md)) |
| `audio.synth`, `instrument.synth` and 6 more | a synthesizer: two oscillators with unison, a sub and noise into a ladder filter, sixteen voices, or one with glide; and finished sounds made of it: a warm poly, a bass, a lead, a pad, a pluck, brass and strings |
| `audio.organ`, `instrument.organ` | a tonewheel organ: nine drawbars, percussion, chorus, a tube and a rotary speaker; and that in a room |
| `audio.drummachine`, `instrument.drum-machine` | two analogue drum machines, a deep one and a punchy one, on the General MIDI drum keys; and those in a room |
| `audio.voice` | drawn instrument voices in sixteen families, played across the keyboard with no sample file, in older songs: the `instrument.*` kinds took their place |
| `audio.drums` | a drum kit drawn from sines, squares and noise, played by the General MIDI drum keys (36 kick, 38 snare, 42 closed hat, ...), in older songs: `instrument.drums` is the recorded one |
| `audio.string` | a plucked string (Karplus-Strong) with sixteen voices, damping and a gate (the old app's Karplus String, its pluck and bass voices) |
| `audio.player` | plays a whole song or a loop from an MP3, FLAC, WAV, AIFF, M4A, Ogg Vorbis or Opus file, in time with the patch's `ctl.transport` with no wire, in its own key at another tempo; a host kind whose code is the `oj-player` crate (`oj/host/audio.player/README.md`, `examples/deck.oj`) |
| `audio.looper` | records a phrase and loops it, round after round, each a layer over the others, until `press` comes again; `drop` and `back` take one layer away and bring it back, beside `undo`, `stop`, `play`, `pause`, `clear` and a mute for each layer that fades; `layer1` to `layer8` hold layers as files, so a loop is kept with the patch and a file is laid over one; a `beat` keeps the loop a whole number of beats long, from the patch's `ctl.transport` with no wire (`kinds/audio.looper/README.md`, `examples/layers.oj`) |
| `audio.cue` | what only the headphones hear: plays on an output of its own by `audio route`, and is silent without one, in every render and in a page; a host kind (`oj/host/audio.cue/README.md`) |
| `audio.recorder` | records a stream into a WAV kept as a blob, between a `start` and a `stop` trigger or while `gate` is open, at most `seconds` long; a host kind (`oj/host/audio.recorder/README.md`) |
| `audio.lowpass`, `audio.filter` | filter: a gentle low-pass, and a resonant low-pass, high-pass, band-pass or notch |
| `audio.eq` | an equalizer of three bands, low, middle and high, each with its place |
| `audio.pitch` | the sound higher or lower as it is played: an octave under a guitar, or two voices out of one |
| `audio.distortion`, `audio.delay`, `audio.reverb` | a soft clip, an echo with feedback, a room |
| `audio.crush` | a bitcrusher: fewer samples a second, on coarser steps |
| `audio.repeat`, `audio.brake` | held down, the last piece of the sound goes round in time with the song; held down, the sound slows to a stop as a tape does |
| `audio.convolution` | plays a sound through an impulse response kept as a blob (a room, a cabinet): uniformly partitioned FFT convolution, 256 frames late (`kinds/audio.convolution/README.md`, `examples/room.oj`) |
| `audio.gain`, `audio.mix`, `audio.pan`, `audio.mono`, `audio.widen` | level, sum, place in stereo, convert channels |
| `audio.send` | lets a part of a sound go somewhere else too: how much of a track goes into a reverb that several share ([The song](timeline.md)) |
| `audio.chorus`, `audio.flanger`, `audio.phaser` | one sound made into several, a jet, a swirl; the flanger is a kind made of a patch, around a chorus |
| `audio.tremolo` | louder and softer, smooth or chopped, both sides together or from side to side |
| `audio.compressor`, `audio.duck` | evens a sound out; makes one sound step back while another is heard, as a pad under a kick |
| `audio.tuner` | the key a sound is nearest to and how many cents off, to tune a string or a voice by |
| `audio.switch` | sends a sound one way or the other without a click; the engine puts one before an effect that is taken out ([below](#taking-an-effect-out)) |
| `audio.crossfade` | from one sound to another with one knob, at equal power, as between two decks |
| `audio.decks` | up to eight sounds, one in front; `go` brings another in on the transport's next phrase, over so many bars: it rises without its lows, the basses change hands half way, the old one falls away (`kinds/audio.decks/README.md`, `examples/decks.oj`) |
| `audio.isolator` | a DJ mixer's three knobs, low, mid and high, each from gone to twice as loud |
| `audio.tune` | puts a voice in tune while it is sung, a few milliseconds late: natural, or hard from key to key |
| `audio.vocoder` | a synth that speaks what is said into it, the robot voice |
| `audio.width`, `audio.multiply`, `audio.subtract`, `audio.limiter` | stereo width by mid and side, one sound times or minus another, a soft ceiling (the old app's Width, Multiplier, Subtract and master limiter) |
| `audio.master` | the last thing a song goes through: turns all of it up without letting it past a ceiling, says how loud it is in LUFS, and plays a finished song beside it, as loud, to compare with |
| `audio.envelope`, `audio.level`, `audio.sweep` | follow a level as a value; a number between two ends by how loud a sound is, as an ear hears it; a filter swept by an LFO (a kind made of a patch) |
| `ctl.lfo`, `ctl.cycle`, `ctl.pulse`, `note.steps`, `note.range`, `note.arp`, `note.chord`, `note.sing`, `note.mix` | a slow wave, a wave of so many beats in time with the song (from the patch's `ctl.transport` with no wire), a steady beat of triggers, a step sequence of notes in time with the song or by triggers, the notes between two keys (a split keyboard), a held chord played one key after the other in time with the song, a chord of the song's key for each key, the notes of a melody that is hummed, the notes of two sources together |
| `ctl.transport` | the patch's clock of beats: play, pause, stop, seek, tempo with glides, meter, loop, count-in and tempo maps; beats and bars as triggers on their exact frames (a host kind; see [The transport](#the-transport)) |
| `audio.click` | a metronome: a click on each beat of the transport, louder and higher on the first of a bar, with no wire needed |
| `note.trigger`, `ctl.trigger` | press a button: with each note that begins, or each time a number rises past a half, such as a pedal going down |
| `ctl.scale`, `ctl.add`, `ctl.subtract`, `ctl.multiply` | maths on values: 0..1 onto a range, `a + b`, `a - b`, `a * b` |
| `ctl.morph` | one fader that turns up to sixteen inputs from one mood of the patch to another |
| `ctl.sway` | moves an input around what it is set to: by a slow wave, an envelope or how loud a sound is |
| `ctl.vibrato` | a keyboard's two wheels as one: the pitch wheel as it is, and a vibrato as far as the modulation wheel is up; in every shipped instrument with a pitch |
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
| `picture.codex`, `picture.banana`, `picture.comfyui`, `picture.openai` | make a picture from a text with a model (see [Making pictures with a model](pictures.md#making-pictures-with-a-model)) |
| `caption.codex` | describe a picture for training or write its alt text (see [The describer contract](pictures.md#the-describer-contract)) |
| `dataset.add`, `dataset.sheet` | add one picture and its caption to a training set, see all the pictures on one sheet |
| `light.out` | a picture sent to lamps over the network, each pixel across a lamp: sACN or Art-Net; a host kind ([Light](live.md#light)) |
| `light.show` | light that moves with the song: a pixel for each lamp, in one of six looks, following the patch's `ctl.transport` with no wire |
| `video.in`, `video.out` | live video: a camera or another program's picture coming in, and a picture going out to other programs; host kinds ([Live video](live.md#live-video)) |
| `audio.out`, `audio.in`, `ctl.probe`, `ctl.print`, `picture.out`, `picture.file`, `keys.in`, `midi.in`, `midi.out`, `ctl.transport`, `audio.player` | host kinds, run by `oj` itself: hear, take a sound card's input, read numbers, print a text, show a picture, read a picture file, take notes played live, keep time, play a song |
| `clap.<plugin id>`, `vst3.<maker>.<name>`, `au.<maker>.<name>` | the plugins found on this computer by `oj plugins scan` (see [Plugins](plugins.md)) |

`oj kinds` lists them with their ports. `examples/space.oj` uses the effects and the maths together.

## Taking an effect out

Every effect has an input `on` (1, or 0 to take it out) that its manifest does not have: every kind with one `audio` output that says `fail=bypass`, a hosted plugin too, and every kind made of a patch with one sound in and one out, which goes as a whole. It is a value like any other, so `set verb.on 0`, a wire, a pad or a line in the song can turn it.

- The sound goes past the effect while it is off, over 10 ms, and what still rings in it rings out.
- Past an effect that is late the sound is as late, so taking it out moves nothing, and there is no gap.
- The effect keeps running while it is off, on silence.
- A kind that has an input `on` of its own and a host kind get none. `kind.rs` and `kind.sig` never see it. `oj kinds --json` says `"switched":true`.
- What makes a sound out of none has it too: every kind with one stream out, called `audio`, and no stream in, an instrument, a player, a hosted instrument, a group of them. At 0 it is silent, over the same 10 ms, and it plays on unheard, so it comes back where it would have been. A second one called `ears`, for headphones, may be beside it, and is heard at 0 too.
- A patch that neither sets nor wires it runs as if there were no such thing: the engine puts `audio.switch` and `audio.mix` around an effect, and `audio.switch` behind a sound, only when it is asked for (`oj-core/src/switch.rs`).

## The transport

`ctl.transport` is a patch's clock of beats, for a metronome and a looper on a bare canvas and for a timeline that drives it. It is a host kind whose code is the `oj-transport` crate, so a page runs it as `oj` does; `oj/host/ctl.transport/README.md` lists every port.

```
node clock ctl.transport bpm=96 per_bar=3
node click audio.click
node out   audio.out
wire click.audio -> out.audio
```

- **Beats.** A beat is a quarter note, as BPM counts. `beat` fires on each beat of the meter (quarters in 4/4, eighths in 6/8) with its number in the bar, `bar` on each first beat with the bar's number, and `click` on each beat while it plays and while it counts in. `playing`, `counting`, `position` (beats), `bpm`, `bar_number`, `beat_number`, `bar_start` (beats) and the meter there, `per_bar` and `unit`, are values, and `phase` is a stream of how far through its beat each frame is.
- **On the exact frame.** A beat falls on the frame its tempo puts it, rounded to a whole frame and worked out from the tempo it is in, never added up block by block: at 133.33 BPM the 1,334 beats of ten minutes fall where exact arithmetic puts them, whatever the block size (`oj/tests/transport.rs`).
- **Playing.** `play` plays from where it stands, after `count_in` bars of clicks; `pause` stands still; `stop` goes back to where play started, and a second `stop` to beat 0; `seek` goes to a beat on the trigger's frame. They are event inputs and `transport` requests to a served patch. `autoplay` (on by default) plays from the first block, so `oj render` plays from frame 0, the same on every run.
- **Tempo and meter.** `bpm` changes the tempo from where the playhead is, with no jump, and `ramp` makes the change glide over that many beats. `per_bar` and `unit` change the meter from the bar the playhead is in. `loop` with `loop_from` and `loop_to` brings the playhead back on the very frame it reaches the end.
- **A tempo map.** `map` takes a list of tempos (which may glide) and meters at beats, `tempo 0 120; tempo 32 140 ->; tempo 48 160; meter 0 4/4; meter 64 7/8`, with frames that can be pinned. While it is given it sets the time, and the playhead keeps its beat when it changes; a map that cannot hold that beat, because a pin puts it on a later beat's frame, waits until the playhead is on a beat it can hold, and says so. This is how a timeline drives the transport: it sets or wires `map`, plays and seeks with the event inputs or `transport` requests, and reads `position` and `phase`.
- `examples/metronome.oj` is a metronome in 3/4.
- **One per patch.** `audio.click` and `audio.looper` follow the patch's transport with no wire (`from=` above): the looper's manifest says `in beat event trigger from=ctl.transport.beat`, and a `beat` wired by hand still wins. A kind of yours can say the same. A patch with two transports wires each follower to its own.
- **On the beat as heard.** Beats, clicks and `phase` are triggers and a stream, so the engine reads them as late as the sound they meet when a path is late (a plugin, `audio.convolution`): a click mixed with a sound that came through a convolution, and a looper behind one, keep to the beat as it is heard (`oj/tests/transport.rs`, `oj/tests/looper.rs`). An input gets at most 64 events a block, though: when a late path brings more due in one block (a pin that puts many beats on few frames), the rest come late, on the first frame of the blocks that follow, as many as fit. Values such as `position` and `bpm` are not delayed, as no value is: they say where the transport was on the first frame of the block it is in, not where the sound coming out is.
- **Across an edit.** The transport's state is kept by node outside the engine, so an op that rebuilds the engine leaves the playhead where it was, on the same frame grid.

## Clocks

A clock decides when a node runs. The compiler picks each node's clock; a patch never names one.

- A node with a stream or an event port runs on the **audio clock**, once per block.
- A kind whose manifest says `clock own` makes every node of it a clock of its own, ticked by the host at the rate on its first input. Lighting universes and displays will be kinds like this. Such a kind has value ports only.
- Any other node runs on the clock of the nodes that read it. If they are on different clocks, or nothing reads it, it runs on the audio clock.
- A node with a text, picture or bytes port and no stream or event port never runs on the audio clock, because making a blob makes new memory. When the rule above would put it there, it runs on the **main clock** instead, which the host ticks 60 times a second.

Only values cross between clocks, and the reader sees the latest one. So a slow clock can follow something on the audio clock with one wire and no converter. On a clock of its own a kind's `p.frames` is the number of audio frames until its next tick, as a block's is, which keeps `p.seconds()` right. Before time starts, every node on such a clock or on the main clock runs once with `p.frames` at 0, so its values exist before anything reads them.

## Limits and failure

Every kind is held to a time and a memory, and says what its outputs do when it fails.

- One run of a node may take a tenth of a second, one that makes or reads a picture a second where no sound waits for it (see [Pictures beside the sound](browser.md#pictures-beside-the-sound)), and a job ten minutes. `limit time <seconds>` in `kind.oj` sets another length. Write `90m` for 90 minutes or `6h` for six hours (`limit time 21600` says the same). Only time the run spent working counts: when its time is up and the computer had given the processor to something else, it goes on, and is stopped once it has worked for 20 ms more (on Windows it is stopped when its time is up).
- A kind may use 256 MiB for all its nodes together: their states, the texts and pictures they are given and the ones they make. `limit memory <mebibytes>` sets another size. A kind starts with about 1 MiB of its own. A worker program's memory is not limited yet, so a kind run by a worker cannot have this line.
- A kind that panics, runs out of time or asks for more memory than it may use has failed. That node is stopped, `oj render` names it with the reason and exits non-zero, and the rest of the patch keeps running.
- In a served patch a node that failed is started again by itself, since nobody repairs a patch in the middle of a set: after 20 ms with its state as it was (a looper keeps its loop), and if it fails again within a minute, from nothing after 0.5, 5 and 30 seconds. One that ran out of time is tried twice only, after 0.5 and 30 seconds, since each try holds up the sound. Then it stays stopped until the patch is edited. Everyone hears `failed node '<node>' is started again: <why>` each time, and `was silenced` when it is not tried again.
- Each output of a failed node then does what its port says. A value keeps what it last held (`fail=hold`), so a lamp stays lit and a fader stays where it was; write `fail=zero` on a value that must drop, such as a gate. A stream goes silent (`fail=zero`); write `fail=bypass` on an effect's output and it carries the stream input of the same name, or the kind's first stream input, so the sound passes untouched. `audio.lowpass` does. An event output sends nothing.
- A job that fails is not stopped for good. It is a function of its inputs, so its outputs do what their ports say, nothing is kept for those inputs, and it runs again when they change. In a served patch, a worker's job is not run again by itself, for those inputs or new ones: a press (`make <node>`) runs it again.
- A kind whose sound comes out late, such as a look-ahead limiter or `audio.convolution`, says by how many frames with `latency <frames>` (up to 192000). The engine delays the paths beside it to match, as for a plugin (see [Plugins](plugins.md), Latency).

```text
kind my.reverb
limit memory 64
in  audio stream
out audio stream fail=bypass
out level value  fail=zero
```
