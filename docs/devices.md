# MIDI devices

Plug a device in and play. Nothing is chosen, mapped or confirmed.

- **It arrives by itself.** One the library knows is on the canvas as it is plugged in. Any other, and one that was there before the app opened, arrives at the first touch, and the note that brought it sounds. It takes the seat of the Keyboard card when that is all that plays (the letters of the computer are shortcuts from then on), else it gets a card beside an instrument nothing plays yet. Arriving is one edit: one undo sends it away. Taken away, by undo, by hand or by File > New Canvas, it stays away until it is played: a key brings it back, with what it needs to be heard, and a knob does not.
- **It is heard at the first key.** An instrument that only a track plays is free: the device plays it through that track, the chosen track's first. With nothing free for it, in a song of loops or one where a sequencer has the drums, a keyboard brings a synth of its own to the speaker that is there, and on an empty canvas a speaker too, all in the one edit, so the same undo takes them away. A box of knobs brings nothing, and neither does a keyboard among pictures alone. A track added while the only keyboard plays nothing gives it its instrument.
- **A keyboard with no cable says so.** A cable somebody took out is not put back. While keys are down a ring goes out from the empty socket, and what nobody heard is not kept as played.
- **Another one takes over.** With the device of a song unplugged and no instrument free, the one that is plugged in instead takes its place: knob 2 turns what knob 2 turned, a knob does for a fader that is missing, and a dial with no control left stays where it is. One undo gives the place back.
- **Two at once play together.** Plugged in beside a device that is still there, with every instrument played already, the second plays the chosen instrument (or the first) along with it, its wheels and pedal work beside the other's, and its knobs take the dials still free. A box of nothing but knobs adds its knobs to the keyboard's.
- **It turns something at once.** Its first fader takes the instrument's loudness and its knobs the other dials, each at the value the dial has. Nothing sounds different until a hand moves one.
- **The card is the device.** Every control is where it is on the real one, lights as it is moved, and is where its cable starts.
- **A knob never makes the sound jump.** Knobs do not turn by themselves, so one often stands elsewhere than its dial: after the dial was turned on screen, or by the song. Its first move changes nothing, and from there both reach the end of their way together. A pad and a button give what they say at once.
- **A device that sends other numbers in another mode is one device.** A control may say both (`82|14`), and moves in either mode; nobody has to know which one is on.
- **Pads play the drums.** A controller whose pads send on channel 10 plays a drum kit with them, and the chosen instrument with its keys (`src/core/drumPads.ts`). The cable comes by itself when the kit or the controller does, starts at the pads, and shows only while it is there; without it the pads play what the keys play. A pad that does something else, such as record, hits no drum.
- **Electronic drums play drums.** A device that sends drum notes on channel 10 and has no keys comes with the first hit and plays the kit nobody plays, one that is played by hand along with who plays it, or a kit it brings (`drumsLines` in `deviceEdits.ts`). The keyboard keeps its place. That first hit sounds once the kit's recording is there. Where the hi-hat pedal stands, which a module says with every hit, is shown on the card and takes no dial; a dial that is held takes it. An unknown controller whose pads were hit first gets an instrument for its keys once one is pressed.
- **Hold a dial, move a control.** That control turns that dial from now on, and lets go of what it turned before (`takenTo` in `deviceEdits.ts`), which goes back to where it stood; to turn two with one knob, draw a second cable from it. The dial then moves with the hand on the device, and turning it on screen turns the same thing. This works for every dial of an input (`PortDial.tsx`). Turned while the song plays, the movement can stay in the song ([timeline.md](timeline.md)).
- **Hold a button, hit a pad.** That pad, button or pedal presses that button from now on: Play, Record, Loop, the metronome, a tap of the tempo (hold the number), a mute, mute and solo of a track. The arrows of an instrument go to its next sound by a pad, the mute of its card and the switch of an effect take one too, and what is held down, as a beat repeat is (an input called `held`), lasts as long as the pad is down. The buttons of a looper and a recorder take a pad as a dial takes a knob, with a cable (`TakesPad.tsx`), so the press lands on its own frame: `press` of a looper is record, layer and play in one, and one pad begins and ends a recorder's take. Hit it again while the button is held and it lets go of it. The pad plays no note any more, a mute goes on and off with each hit, and the hint of the button names the pad beside its key. It is one step of undo and kept in the project, so each project has its own. In a set the pads go along to the next song (`src/core/padsAlong.ts`), where neither the button nor the pad has another use; `Next song` in the top bar takes a pad too. A pad has one job, the last it was given: the one before goes in the same step, whether it was a button's word or a cable (`letGo`). A take that this very hit began on the looper it leaves is called off.
- **With one hand: "MIDI learn"** (also "midi map", "assign a knob"), typed or said. Every dial and button that takes a control is outlined, also Record, Loop and the metronome where nothing called for them yet. What is pressed does nothing but wait; the next control that moves is its own, then the next is pressed. `Escape` ends it (`learnControls` in `src/midi/deviceStore.ts`, `src/components/Ask/midiLearn.ts`).
- **Its own transport is the song's.** Play, Stop, Record, Loop and Tap of a device that has them work as it is plugged in. Beside a Stop of its own Play never stops the song.
- **A device nobody knows is learned by playing it** (`src/midi/learn.ts`): a knob goes through values, a button jumps from end to end, an endless knob repeats a small step. What was learned is kept on this computer, and a knob that was found takes a dial still free, as a known one does.
- **The AI draws it meanwhile.** Once a hand has touched such a device and there is an account to ask (`src/ai/unknownDevices.ts`), the device's name and what was learned of it go to that account, once per device, and the card becomes the whole device. Nothing waits for it and nothing asks for an account. It is a guess: a control it drew is faint until it is touched, no dial is given to it before that, and what it sends is always as it was heard. An agent draws one better, or joins its controls, with the tool `devices` ([agent-tools.md](agent-tools.md)).
- **A game controller is a device too** (`src/midi/gamepads.ts`). Its buttons play one scale, a stick bends, and the other stick and the triggers join any dial that is held. They take no dial by themselves: a stick let go would pull it to its middle. The page asks it every 4 ms, on the desktop as well. One with a layout of its own is learned by playing it.

In a browser nothing sounds before the first click or key on the page: a note from a device or a controller does not count as one.

## Where things are

| What | Where |
|---|---|
| The library, and what a port's name says | `src/midi/library.json`, `src/midi/devices.ts` |
| A device drawn here by hand, and its picture | `src/midi/minilab3.ts`, `src/components/Nodes/looks/MiniLab3.tsx` |
| Controls to outputs, and the map | `src/midi/controls.ts` |
| What a pad or a button presses: kept, and done | `src/midi/does.ts`, `src/core/presses.ts` |
| The edits to the patch (pure) | `src/core/deviceEdits.ts` |
| Devices coming, going and heard | `src/core/coreDevices.ts` |
| Having an unknown one drawn, and the agent's tool | `src/ai/unknownDevices.ts`, `src/ai/ask/devices.ts` |
| The card | `src/components/Nodes/DeviceFace.tsx` |
| The map as the engine reads it | [`midi.in`](../core/oj/host/midi.in/README.md) |

The range of what a control turns is written into the `map` of its `midi.in` as the cable lands (`k1=74:20..20000x~1000`), so nothing stands between a knob and a cutoff. A control somebody gave to a dial by hand is marked in it (`k1!`, which the engine passes over): the others go along when the keys go to another instrument (`dialsAlong` in `deviceEdits.ts`).

## Let a pad press one more button

Give the button `data-press="<word>"`, and it can be held while a pad is hit. What the word does is one line in `src/core/presses.ts`, and what it is called on a card one in `PRESSES` (`src/midi/does.ts`). A word can say what it is about behind a dot, `section.chorus`, so that buttons that come and go with the song need no line each. The transport of a device in the library is a line in `OWN` in the same file.

## Draw a device as it is

The Arturia MiniLab 3 looks like the real one, because PonderingBGI drew it so by hand. Its colours, print and proportions are that drawing's: do not recolour it with the theme or lay it out anew. A device like it is a file in `src/midi` with its controls in the drawing's pixels, a `look` in `src/components/Nodes/looks` with everything that is no control, and a line in `LOOKS` (`DeviceFace.tsx`). The picture is the whole card: its name shows above it under the pointer, its sockets lie in its edges, and what opens comes out below. The MiniLab's own arpeggiator repeats held keys by itself, which looks like a fault to whoever switched it on by accident: the small screen says that it runs and what switches it off (`src/midi/arpeggio.ts`). Name it in `OWN` in `scripts/build-device-library.ts`, or the library brings it a second time.

## Add a device to the library

The library is made by `bun scripts/build-device-library.ts <folder>` from a checkout of [Open Audiovisual](https://github.com/frank890417/open-audiovisual). Add the device there and run it again; do not edit `library.json` by hand. Its licences travel with the app in `public/licenses/device-library.txt`.
