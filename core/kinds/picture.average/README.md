# picture.average

Reads a picture and gives its average `colour` and its `brightness` from 0 to 1.

- This is the bridge from pictures to everything else: wire `brightness` into a gain to let a video drive a sound, or `colour` into a lamp to make it follow the screen.
- Without a picture both outputs are 0.

```
node sky   picture.fill colour=1,0.4,0.1
node read  picture.average
node tone  audio.sine
node out   audio.out
wire sky.picture     -> read.picture
wire read.brightness -> tone.level
wire tone.audio      -> out.audio
```
