# audio.switch

Sends a sound one way or the other, without a click.

- `audio` gives the sound while `on` is 1, `past` while it is 0. A value between lets that much through and the rest past.
- `on` moves at the pace of `audio.out`'s fader, all the way in 10 ms.
- `was` says where it comes from when it begins, and is read then only. Under 0, as when it is not set, it begins where `on` is. The engine sets it to 1 for an effect that sounded already without a switch, so that taking it out is as smooth as the next time.
- The two together are always the sound as it came.
- The engine puts one before an effect whose own `on` a patch sets or wires ([every effect has one](../../docs/kinds.md#taking-an-effect-out)), and brings `past` back in behind it: what still rings in the effect rings out. Behind an instrument it lets the sound out or keeps it silent.

```
node tune audio.saw freq=110
node lfo  ctl.lfo rate=0.5
node take audio.switch
node verb audio.reverb
node both audio.mix
node out  audio.out
wire tune.audio -> take.audio
wire lfo.value  -> take.on
wire take.audio -> verb.audio
wire verb.audio -> both.a
wire take.past  -> both.b
wire both.audio -> out.audio
```
