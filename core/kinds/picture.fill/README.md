# picture.fill

Makes a picture of one colour, or of a fade from `colour` at the top to `to` at the bottom.

- `blend` 0 gives the flat colour. `blend` 1 gives the full fade.
- A picture is 8-bit sRGB with straight alpha. The colours come in as linear light and are converted here.
- The same inputs give the same picture, and a picture that did not change is not handed on again.

```
node sky  picture.fill colour=0.02,0.05,0.3 to=1,0.4,0.1 blend=1 width=320 height=180
node show picture.out
wire sky.picture -> show.picture
```
