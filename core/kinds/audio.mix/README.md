# audio.mix

Adds two streams. An input has one wire, so this is how two sources reach one input.

- The sum is not scaled. Two full-level streams can exceed 1.
- It is stereo when one of the two is; a mono one is then as loud on both sides.
- An unwired input is silent. Chain mixers for more than two sources.

```
node low  audio.sine freq=110
node high audio.sine freq=165
node both audio.mix
node out  audio.out
wire low.audio  -> both.a
wire high.audio -> both.b
wire both.audio -> out.audio
```
