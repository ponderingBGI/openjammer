# picture.text

Writes words over a picture or a plain colour, as large as they fit.

- `size` is how much of that they take: 1 fills the picture. The lines break where the type gets largest, and stay as they are while the size moves.
- `glow` lights the letters up like a neon sign, and the light falls on what is around them. Wire a sound into it and they glow with how loud it is.
- `opacity` is how much of the words is there, their glow too: from 0 to 1 they fade in.
- `x` and `y` are where the middle of the words is.
- `behind` is the picture they are written on, and gives its size. Without one they stand on the colour `back`, `width` by `height`.
- The letters are Outfit's, the ones of the app: Western European, with their accents. A character it does not have is left out as a space, and so is what comes after 160.
- It makes a new picture whenever an input changes, so it can move. It is no job, and nothing of it is kept.

```
node bass  audio.saw freq=55 level=0.5
node loud  audio.level low=0 high=1
node words picture.text text="Midnight Train" colour=1,0.1,0.4
node show  picture.out
wire bass.audio    -> loud.audio
wire loud.level    -> words.glow
wire words.picture -> show.picture
```
