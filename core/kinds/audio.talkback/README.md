# audio.talkback

The talkback button of a mixing desk: while it is held, a microphone goes to somebody else than the audience. Wired as below, that is the assistant: hold a pad, say what you want, let go, and it is done while you play on.

- `held` is the button. A pad holds it for as long as it is pressed, however softly. `press` is the same for a foot: one press begins, the next one ends, and after a minute it ends by itself.
- `audio` is what the audience hears: the sound itself, and silence while you talk. With `through` on they hear you all the while.
- `said` is what you say while you talk, mono, and silence otherwise. Openjammer listens to it by itself: nothing has to be wired. Wire it to a speaker of its own and it is a talkback to the band.
- `talking` is 1 while you talk. It lasts a fifth of a second longer than the button is held, since people let go on the last sound of a word.
- `signal` says how it went, for whoever has no screen: one short note once the words are understood, two that rise when it is done, two that fall when it was not. Wire it to your headphones. `level` is how loud. Openjammer presses `heard`, `done` and `failed`.
- Not held, `audio` is the sound itself, with no delay.

```
node mic    audio.in
node pedal  midi.in cc=64
node talk   audio.talkback
node out    audio.out
wire mic.audio     -> talk.audio
wire pedal.control -> talk.held
wire talk.audio    -> out.audio
```
