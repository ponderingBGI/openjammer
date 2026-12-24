# text.lyrics

Gives the line of the lyrics that is sung now, in time with the song.

- Write one line of the song on each line of `lyrics`. With nothing else each stays for `bars` bars, from the start of the song on; an empty line is a pause.
- A line can say when it starts: `[5]` is bar 5, `[5.3]` the third beat of bar 5, and `[1:12.5]` one minute and 12.5 seconds, as in a `.lrc` file. The lines after it follow on, `bars` apart, until the next one that says when. A line with several times is sung at each of them.
- `[Chorus]` or `[ar: Somebody]` on a line of its own is not sung. Nor is `[G]` or `[quietly]` in a line: it stands above the word it is written before.
- `along` goes from 0 to 1 while a line is sung. `row` is the number of that line in `lyrics`, 0 while nothing is sung.
- In OpenJammer, `E` on the card makes the words as large as the screen ([how](../../../docs/shell.md#the-words-of-a-song)), and **Tap along** there writes the marks.
- It follows the patch's `ctl.transport` with no wire, after a jump and in a loop too. Set `per_bar` when a bar is not four beats. Minutes and seconds count at the tempo the song has now.

```
node clock ctl.transport bpm=90
node words text.lyrics lyrics="[1] Hello\n[2.3] from the other side"
node sign  picture.text glow=0.6
node show  picture.out
wire words.line   -> sign.text
wire sign.picture -> show.picture
```
