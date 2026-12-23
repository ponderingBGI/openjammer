/**
 * What a model learns of `write_node`: the facts of `kind.sig` and `kind.rs`
 * from `core/SKILL.md` and `core/README.md`, short, with examples that
 * `writeNodeHelp.integration.test.ts` compiles and plays with the real `oj`.
 */

export const WRITE_NODE_EXAMPLES = [
    { what: 'an effect', name: 'wobble', ports: 'in audio stream\nin rate value default=2 min=0.1 max=20 unit=Hz\nin depth value default=0.5 min=0 max=1\nout audio stream fail=bypass', source: 'let lfo = 0.5 + 0.5 * sine(rate)\naudio = lowpass(audio, 200 + 3000 * lfo * depth, 2)' },
    { what: 'an instrument', name: 'blip', ports: 'in notes event note\nout audio stream', source: 'let level = env(gate(notes), 0.005, 0.3) * vel(notes)\naudio = tanh(2 * sine(mtof(key(notes)))) * level * 0.5' },
    { what: 'a loop', name: 'organ', ports: 'in notes event note\nout audio stream', source: 'const N = 8\nlet p = phasor(mtof(key(notes)))\nvar sum = 0\nfor k in 1..N + 1 { sum += sin(tau * p * k) / k }\naudio = sum * env(gate(notes), 0.01, 0.3) * 0.2' },
];

/** The one-pole lowpass of `core/kinds/audio.lowpass`. */
export const WRITE_NODE_RUST_EXAMPLE = { what: 'a lowpass', name: 'lp', ports: 'in audio stream\nin cutoff value default=1000 min=20 max=20000 unit=Hz\nout audio stream fail=bypass', source: 'pub struct State { last: f32 }\n\npub fn process(state: &mut State, p: &Ports) {\n    let w = 6.2831855 * p.value(IN_CUTOFF) / p.sample_rate;\n    let k = w / (1.0 + w);\n    for (out, x) in p.output(OUT_AUDIO).iter_mut().zip(p.input(IN_AUDIO)) {\n        state.last += k * (x - state.last);\n        *out = state.last;\n    }\n}' };

export const WRITE_NODE_HELP = [
    'Write a new node as a small program, only when no kind there is can do the job.',
    'name: the kind becomes made.<name>. ports: its kind.oj, one port a line: "in <n> stream" (mono sound), "in <n> value default=<x> min=<x> max=<x> [unit=Hz]" (a number), "in <n> event trigger", "in <n> event note", "out <n> stream [fail=bypass]" (fail=bypass lets an effect\'s sound through while it waits or fails), "out <n> value". No text, picture, colour or bytes ports, no limit, clock or needs lines.',
    'source: its kind.sig, run once for every sample. Each line is "let <n> = <expr>" or "<output> = <expr>"; every output is set once; # starts a comment. It reads the ports by name (a trigger input is 1 on its frame; a note input through key(n), gate(n), vel(n)), names bound above, sr, pi, tau. An input and an output of one name: reading gives the input, setting sets the output.',
    'Operators: + - * / % and < > <= >= == != (1 or 0). Functions: min max clamp(x, lo, hi) abs floor sqrt select(c, a, b) tanh exp sin cos mtof(key). With state of their own: phasor(hz) sine(hz) noise() onepole(x, hz) smooth(x, seconds) biquad(x, b0, b1, b2, a1, a2) lowpass(x, hz, q) highpass(x, hz, q) bandpass(x, hz, q) delay(x, seconds[, longest]) env(gate, attack, release) prev(name).',
    'Loops and tables: const N = 64; var s = 0 then s = ... or s += ...; let t = table(N) (N numbers kept, 0 at first; t[i], t[i] = x, t[i] += x; the index wraps); for i in 0..N { ... } (bounds numbers or consts); once { ... } runs at the first sample, to fill tables. No stateful call and no output inside a loop or once: add up in a var.',
    'No functions of your own; at most 64 KiB, 6000 steps a sample (each loop pass counted), 4096 loop passes a sample, expressions 200 deep (split with let), 10 s of delay in all; delay reaches at most its longest, 1 s unless said.',
    'The answer is the compiler\'s error ("kind.sig line L, column C: why"): fix it and call again, at most four times, then tell the person. Or "Written. It plays once the person allows it." with one node of it placed (none when the patch has one). Never allow it yourself: the person presses Allow on the node. Calling again with the same name writes a new version, which asks again.',
    ...WRITE_NODE_EXAMPLES.map((e) => `Example, ${e.what}: name "${e.name}", ports ${JSON.stringify(e.ports)}, source ${JSON.stringify(e.source)}.`),
    'language "rust": only when kind.sig cannot do it. source is then its kind.rs: one file of Rust with no crates, no std (no I/O, files, network, clock, allocation or f32::sin; use sine(turns), root(x), abs(x)), no mod, include!, env! or asm. It defines pub struct State (all zero bytes at first, one per node) and pub fn process(state: &mut State, p: &Ports), run once a block. Ports by the constants IN_<NAME> and OUT_<NAME>: p.input(IN_X) and p.output(OUT_X) are a stream\'s f32 samples (p.frames of them), p.value(IN_X) and p.set(OUT_X, v) a number, p.sample_rate; p.events(IN_X), p.emit(OUT_X, Event::note_on(frame, key, velocity)), key_hz(key), smoothing(seconds, sample_rate). A run may take 5 ms, a build 30 s.',
    'The first Rust call may ask the person to install Rust (about 700 MB, minutes; the call waits). After a no the answer says Rust is not installed: write kind.sig then and do not ask again. Where the compiler is confined (Linux: no network, writes only its build folder) a Rust node is built before Allow and errors come back as for kind.sig; elsewhere it is not fenced in, is built only once the person allows it, and the answer says so. A kind keeps its language: to change it, use another name.',
    `Example, ${WRITE_NODE_RUST_EXAMPLE.what}: language "rust", name "${WRITE_NODE_RUST_EXAMPLE.name}", ports ${JSON.stringify(WRITE_NODE_RUST_EXAMPLE.ports)}, source ${JSON.stringify(WRITE_NODE_RUST_EXAMPLE.source)}.`,
].join('\n');
