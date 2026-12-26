# audio.talkback

The card of the assistant: one button to talk with it, and how loud it is in what you hear. Only `ears` has to go somewhere, to the speaker or to your headphones; put a knob on `level`. It needs no microphone wired: with none, the assistant hears you by the input chosen in the settings.

With a microphone on `audio` it is also the talkback button of a mixing desk: while you talk, the microphone goes to the assistant and not to the audience. Hold a pad, say what you want, let go, and it is done while you play on.

- `held` is the button. A pad holds it for as long as it is pressed, however softly. `press` is the same for a foot: one press begins, the next one ends, and after a minute it ends by itself.
- `audio` is what the audience hears: the sound itself, and silence while you talk. With `through` on they hear you all the while.
- `said` is what you say while you talk, mono, and silence otherwise. Openjammer listens to it by itself: nothing has to be wired. Wire it to a speaker of its own and it is a talkback to the band.
- `talking` is 1 while you talk. It lasts a fifth of a second longer than the button is held, since people let go on the last sound of a word.
- `call` begins a call: the assistant hears you all the while and answers aloud. Pressed again it mutes you and nothing else: the assistant goes on with what it is at, and still answers. Once more and it hears you again. `calling` is 1 for as long as it hears you, and the audience hears nothing of what you say then. Openjammer presses `ended` when the call is over.
- `ears` is what the assistant says to you. At home the speaker will do; on a stage wire it to an `audio.cue` on your headphones, never to what the audience hears. In it are:
  - `mix`, what you want in your headphones besides. It goes down while somebody speaks to you.
  - `voice`, which Openjammer fills with what the assistant says. Nothing has to be wired to it.
  - short notes, for whoever has no screen: one once the words are understood, or the call is answered; two that rise when it is done; two that fall when it was not. Openjammer presses `heard`, `done` and `failed`.
- `thinking` is how long the assistant thinks before it acts, from the quickest level of its model at 0 to the longest at 1. Put a knob on it and each step of the knob is one level, whatever the model calls them. Turned, it counts from the next thing you ask; it is the same setting as Reasoning under Assistant, so the card shows that where nothing turns it. `thinks` gives it on.
- `level` is how loud the voice and the notes are, `mix` not. A voice is loud beside music, so it begins at 0.35.
- Not held and not in a call, `audio` is the sound itself, with no delay.

At home:

```
node talk audio.talkback
node out  audio.out
wire talk.ears -> out.audio
```

On a stage:

```
node mic    audio.in
node pedal  midi.in cc=64
node talk   audio.talkback
node out    audio.out
node phones audio.cue
wire mic.audio     -> talk.audio
wire pedal.control -> talk.held
wire talk.audio    -> out.audio
wire talk.ears     -> phones.audio
```
