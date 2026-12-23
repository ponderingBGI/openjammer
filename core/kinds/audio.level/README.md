# audio.level

Moves a number with how loud a sound is: `low` in silence, `high` at full level. This is what stands on the cable when a sound is put into a number's socket on the canvas; there it is no card, and `low` is what the number was set to.

- It follows the ear more than the meter: a sound a quarter as high moves the number half the way.
- It rises in 5 ms and falls in about 200 ms. For times of your own take `audio.envelope`.

```
node drum audio.pluck
node loud audio.level low=0.4 high=1
node dot  picture.shape
wire drum.audio -> loud.audio
wire loud.level -> dot.size
```
