# picture.plasma

Makes a soft, wavy picture that fades between the colours `low` and `high`. Each `seed` gives a different picture, and the same seed always gives the same one.

- It is a **job**: it runs once when an input changes, not on every tick, and its result is kept. Asking for the same picture again, in this run or a later one, is answered from the kept results without running.
- `size` is how many waves fit across the picture.
- Like every job it has two more outputs, `busy` and `progress`.

```
node art  picture.plasma seed=7 width=320 height=180
node show picture.out
wire art.picture -> show.picture
```
