# picture.pick

Shows one of up to six pictures, and changes between them.

- `pick` says which: 1 is the first input that holds a picture. After the last it starts over, so with three pictures 4 is the first again.
- Wire notes into `pick` and the white keys choose: C the first, D the second, E the third, in every octave. The picture stays when the key is let go.
- `fade` is how many seconds one takes to turn into the next; 0 cuts. A change in the middle of a fade starts from the picture that was coming.
- It takes the size of the picture it shows.

```
node one    picture.fill colour=1,0,0
node two    picture.plasma
node three  picture.fill colour=0,0,1
node keys   keys.in
node which  note.number low=1 high=6 first=1 whole=1
node change picture.pick fade=0.5
node show   picture.out
wire one.picture    -> change.a
wire two.picture    -> change.b
wire three.picture  -> change.c
wire keys.notes     -> which.notes
wire which.value    -> change.pick
wire change.picture -> show.picture
```
