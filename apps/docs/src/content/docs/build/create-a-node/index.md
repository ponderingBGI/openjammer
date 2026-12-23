---
title: Create a node
description: A node's sound is a kind, a small folder of source.
---

What a node does is its **kind**. A kind is a folder with three files:

```text
kinds/my.half/
  kind.oj      its ports
  kind.rs      its code
  README.md    what it does
```

`kind.oj`:

```text
kind my.half
in  audio stream
out audio stream fail=bypass
```

`kind.rs`:

```rust
pub struct State;

pub fn process(_: &mut State, p: &Ports) {
    for (out, sample) in p.output(OUT_AUDIO).iter_mut().zip(p.input(IN_AUDIO)) {
        *out = sample * 0.5;
    }
}
```

Put the `kinds` folder beside a patch, `half.oj`:

```text
node osc  audio.sine freq=220
node half my.half
node out  audio.out
wire osc.audio  -> half.audio
wire half.audio -> out.audio
```

Then check it and listen, from a checkout with the engine built (`cd core && cargo build --release`):

```sh
core/target/release/oj check half.oj
core/target/release/oj render half.oj --seconds 1 --out half.wav
```

The canvas draws a card for it from its ports.

A kind can also be written in `kind.sig`, a small signal language that needs no Rust. That is what the Ctrl/Cmd+K agent writes. Such a kind runs only once you allow it.

- [How kinds work](https://github.com/PonderingBGI/openjammer/blob/main/core/docs/kinds.md#a-kind): ports, state, events, limits, `kind.sig`.
- [How a node looks](https://github.com/PonderingBGI/openjammer/blob/main/docs/node-standards.md).
