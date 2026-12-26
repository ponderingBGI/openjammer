/**
 * All about the lines of an edit, by their first word. The description of
 * `edit` (`toolbox.ts`) goes with every ask and some agents cut it off at
 * 4,000 characters, so it has each line with one example, and this is what an
 * agent reads when it asks for more (`look` at `lines`).
 */

import { CHORD_ENDINGS } from '../../music/chord';

const HELP: Readonly<Record<string, readonly string[]>> = {
    unwire: [
        'unwire <node.input>   (or, to pull out one of several: unwire <node.output> -> <node.input>)',
    ],
    group: [
        'group <id> <node> <node> ...   (puts nodes into one node with a patch of its own, a card to go into; the wires that cross its side become its ports, named after the input or output they lead to. A track stays outside)',
        'group voice/clean voice/hiss voice/cut   (a group inside a group, as deep as you like. Nothing else in that edit is about those nodes, but for: name voice/clean Clean)',
        'ungroup <id>',
        'What is inside a group is written as <group>/<id> in every line above: set synth/lp.cutoff 400. To give it a port: wire synth/:inputs.dark -> synth/lp.cutoff, or wire synth/lp.audio -> synth/:outputs.wet; then outside it is synth.dark and synth.wet.',
    ],
    key: [
        'key <root> <scale>   (key D minor, key Bb major, key F# dorian; or: key off. Notes are read by their names in it, and `+2 steps` in `bars` and `chosen` goes up in it. While none is set, both go by the key the notes are in)',
    ],
    track: [
        'track <id> -> <node>   (a new track that plays the notes input of this instrument; it needs no wire. One instrument has one track: both hands of a piano go on it. Its notes can move other things too: wire <id>.notes -> glow.colour. To record a voice or a guitar, name the audio.in itself: track voice -> mic. The track goes in right behind it, ahead of its effects, so the recording is dry and they stay to be changed)',
    ],
    notes: [
        'notes <track> <bar.beat> [x<times>] <note> <note> ...   (one after another. A note is C4, F#3 or a drum; A2+C4+E4 is a chord; - is a rest; :2 is its length in beats, else that of the note before; !110 how hard, 1 to 127, else 96. Put | between bars, and each is checked against the meter. =5 is a bar that is the same as bar 5, of this line or of the track. The notes come on top of what is there)',
        'notes lead 5 A4:0.5 G4:1 A4:0.5 C5:1 D5 | E5:3 -:1 | =5 | F5:4',
        'Notes that sound over others go in `notes` lines of their own: one for each drum, one for a melody over held chords.',
    ],
    chords: [
        'chords <track> <bar> [x<times>] [<beats>!<how hard> ...] | <chord> [<chord>] | ...   (before the first | stands the rhythm of every bar, -:1 is a rest in it; without one each chord is held. Several chords share their bar evenly, or by their lengths: Dm7:3 G7:1. A chord is a root and one of ' + CHORD_ENDINGS.join(', ') + ', or none for major; /A is its bass. Each is played close together and near the one before it; five notes and more leave out the root, which the bass has. Dm9=F3+A3+C4+E4 says the keys, and Dm9 has those from there on. =2 is the same as bar 2, - no chord. It takes the place of all the track has in those bars, so what else it plays there, a melody over the chords, comes after it)',
        'chords keys 1 1.5!78 1!66 1.5!72 | Dm9 | Bbmaj7 | F/A C7 | =1',
    ],
    drums: [
        'drums <track> <bar> [x<times>] | <drum> <grid> <drum> <grid> ... | ...   (a grid is one bar in even steps: 8 are eighths in 4/4, 16 sixteenths, 12 triplets, and spaces in it do no harm. x is a hit, o a soft one, X an accent, - none. It takes the place of those drums in that bar and leaves the others; hat -------- takes the hats out. =1 is the same as bar 1. For other loudness use notes)',
        'Drums: kick, snare, rim, clap, hat, openhat, lowtom, midtom, hightom, crash, ride, bell, shaker, tambourine, cowbell. A beat with the drums that play it:',
        'node drums instrument.drums',
        'wire drums.audio -> out.audio',
        'track beat -> drums',
        'drums beat 1 x3 | kick x-----x- snare --x---x- hat xoxoxoxo',
        'drums beat 4 | kick x-----x- snare --x---xx hat xoxoxoxo openhat -------x',
        'loop 1 4',
    ],
    clear: [
        'clear <track> [<first bar> <last bar>]   (or from one place to another: clear voice from 1 to 1.2.5. A recording is cut there and the rest of it stays where it is; the patch says where in it something sounds. While the song plays, what sounds now is written anew below `at next`, or it breaks off in the middle of a bar. clear beat.hat 1 4 takes out one drum)',
    ],
    tempo: [
        'tempo <bar.beat>=<bpm> <bar.beat>=<bpm> ...   (a song that changes its tempo: straight from one to the next, and it holds the last. A song of 32 bars that slows down over its last two: tempo 1=120 31=120 33=80. Two at one place are a jump: tempo 1=90 9=90 9=140, and with `steps` at the end all of them are. The line takes the place of the old one; `tempo 100` alone makes the whole song faster or slower with its changes, and `tempo 1=100` is one tempo again. Never stretch notes to slow a song down)',
    ],
    meter: [
        'meter 3/4   (or, for a song that changes it, the bars where it does: meter 1=4/4 9=7/8 10=4/4 has one bar of 7/8, in which a beat is an eighth. Write it before the notes: they stay where they are when it changes)',
    ],
    loop: [
        'loop <first bar> <last bar>   (or: loop off. While it is on, the song never gets past it: when you put something behind it, move its end there or turn it off)',
    ],
    section: [
        'section <first bar> <last bar> <Name>   (names a part of the song: section 9 16 Chorus. Give a whole song its sections, for they can jump between them live; or: section <Name> off)',
    ],
    go: [
        'go <section> [now]   (while the song plays: on to that section, in time, where this one or its next 8 bars end; `now` at the next bar line. `stay` goes round the section it is in, and `loop off` lets the song go on. The pads or buttons of a controller do it too, by the name of the section: set <its midi.in>.does "section.verse=n36@10 section.chorus=n37@10 stay=n38@10", where n36@10 is the note 36 on channel 10 and 20 is controller 20, as in its map; keep what is in its `does` already. `bring.<track>` in it is a pad for one track, which comes in or goes out on the next bar line: for who wants to bring parts in one by one, over a loop of all of them, with set <track>.mute 1 on those that wait. `mute.<track>` and `solo.<track>` do so at once. A press on a section\'s name on the timeline goes there as well)',
    ],
    bring: [
        'bring <track> ...   (or: drop <track> ... : while the song plays, these tracks come in, or go out, on the next bar line, all together; while it stands, at once. "Drop everything but the drums": drop bass lead)',
    ],
    at: [
        'at <bar>   (or: at next, for the next bar line, or: at <section>. While the song plays, all the music written below this line waits, and comes on that very bar with nothing cut off before it: clear, notes, automate, set <track>.gain, bring and drop. So a part that goes round is written anew while it sounds: at next, clear lead 1 4, notes lead 1 ... New tracks are there at once, silent until then. Several places can wait, each below an `at` of its own, so write what comes well ahead, and let `transport` wait for a bar before you write on. The patch says what waits; `at off` calls all of it off)',
    ],
    played: [
        'played [loop]   (what they have just played by hand, when you are told of some: puts it into the song as they played it, with `loop` as the loop at the tempo they played it. "Loop this and add drums": played loop, and then the drums over as many bars. Never write their notes anew)',
    ],
    record: [
        'record <track> [<bars of count-in, up to 2>] [from <bar>] [ready]   (records what they play or sing on it, from here or from that bar; needs the track, and nothing else. With `ready` it is all set and they press Record themselves. Over bars that are recorded already it makes another take, on the same track with the same microphone, and the newest is heard: record voice 1 from 5)',
    ],
    take: [
        'take <track> <number> [<first bar> <last bar>]   (which of the takes that lie over each other is heard, everywhere or in those bars; the patch numbers them, the oldest is 1. All of them stay)',
    ],
    automate: [
        'automate <node>.<input> <bar.beat>=<value> <bar.beat>=<value> ...   (the song moves a number as it plays, in a straight line from one to the next, and holds the last: automate title.opacity 1=0 5=1 fades in over bars 1 to 4. With `steps` at the end it jumps; a new line takes the place of the old; or: automate <node>.<input> off)',
    ],
    set: [
        'set <track>.gain -6   (how loud a track is, in dB from -60 to 12, and set <track>.pan -0.3 its side, -1 to 1; the song moves both with automate. set <track>.mute 1 silences it, and set <track>.solo 1 leaves only it)',
    ],
    share: [
        'share <name> <kind> <input>=<value> ... <- <track>=<0 to 1> ...   (one effect for several tracks, on a lane of its own: share room audio.reverb size=0.7 <- lead=0.25 beat=0.1 puts them in one room, and share echo audio.delay time=0.375 feedback=0.35 <- lead=0.2 gives them an echo. It gives only what is added, so the tracks go on being heard as they are. 0.1 is a little, 0.25 clearly there. Prefer it to a reverb or delay for each. Later: share room <- lead=0.4 changes how much goes there, 0 nothing; set room.size changes the effect, set room.gain -3 how loud all of it is, del room takes it out, and automate room.lead 7=0 8=0.5 lets the song throw in more)',
    ],
    keys: [
        'keys on [<keyboard>]   (the letters of their computer play that keys.in now, instead of being shortcuts: when they want to play with the keys themselves and you made it ready. Or: keys off)',
    ],
    chosen: [
        'chosen [copy <bar>|move <bar>] [+12|-5] [!+15|!90] [snap 1/4] [swing 60] [loose 8]   (what they have chosen on the timeline, when you are told of some: copied or moved to begin in that bar, so many semitones up or down, or `+2 steps` in the key, louder, softer or just as loud, and onto a grid of so many beats; `swing` puts every second eighth of straight notes later, 55 a little and 67 a shuffle, `swing 60 1/4` every second sixteenth, and `snap 1/2 swing 55` changes the swing of eighths that swing already; `loose` puts notes up to so many ms off the beat and makes them uneven, as a hand does; or: chosen del. It keeps how they played it, so never write their notes anew for one of these. "An octave higher": chosen +12)',
    ],
    bars: [
        'bars <first bar> <last bar> [<track> ...] and then as after `chosen`   (the same for any bars, of the tracks you name, else of all. Copied notes come on top of what is there; a recording is cut out of its take, and takes the place of what the track had recorded there. From one place to another: bars from 2.1.4 to 3.2.3 voice move 2 pulls a line they sang to the start of bar 2, and bars from 1 to 2 voice copy 9 has them sing it again. "The last chorus a step up": bars 25 32 +2, which leaves the drums as they are. "The chorus once more at the end": bars 9 16 copy 33. "Give the hats some swing": bars Verse beat.hat swing 58. Write notes straight and even, then this)',
    ],
};
/** The words that are told of with another. */
const WITH: Readonly<Record<string, string>> = { ungroup: 'group', stay: 'go', drop: 'bring', unset: 'set', mute: 'set', solo: 'set' };

/** What is to be known of the lines that begin with these words. */
export function lineHelp(of: string): { text: string } | { refused: string } {
    const words = [...new Set(of.toLowerCase().split(/[\s,]+/).filter(Boolean).map((word) => WITH[word] ?? word))];
    const lost = words.filter((word) => !HELP[word]);
    if (!words.length || lost.length) return { refused: `${lost.length ? `there is no more to say of ${lost.join(', ')}; ` : ''}\`of\` is one or more of ${Object.keys(HELP).join(', ')}` };
    return { text: words.flatMap((word) => HELP[word]!).join('\n') };
}
