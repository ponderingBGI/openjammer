# audio.isolator

The three knobs of a DJ mixer: `low`, `mid` and `high`, each from gone to twice as loud.

- At 0 a band is really gone, not only quieter, so the bass of one song can make room for the bass of the next. At 1 it is as it was, at 2 it is 6 dB louder.
- Low is what is under 250 Hz (a kick and a bass), high what is over 2.5 kHz (hats, air), mid the rest. Each edge falls by 24 dB an octave.
- With all three at 1 every pitch is as loud as it went in. The bands are split by Linkwitz-Riley filters, which turn the phase a little where they meet.
- It is for a deck. To shape one sound, with bands that move, take `audio.eq`.
- A knob moves at the pace of `audio.out`'s fader, silence to as it was in 10 ms, so turning it never clicks.

```
node deck audio.saw freq=55
node eq   audio.isolator low=0
node out  audio.out
wire deck.audio -> eq.audio
wire eq.audio   -> out.audio
```
