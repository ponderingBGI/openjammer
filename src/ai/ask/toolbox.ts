/**
 * What an agent can do in Openjammer: one short list of tools, the same for
 * the assistant inside the page (`loop.ts`) and for an agent outside it that
 * comes through the door (`packages/oj-door`). Plain data, so both can read
 * it; `runTool.ts` carries a call out.
 */

import { WRITE_NODE_HELP } from './writeNodeHelp';

export interface AskTool {
    name: AskToolName;
    description: string;
    /** JSON Schema of its arguments. */
    parameters: {
        type: 'object';
        properties: Record<string, unknown>;
        required?: string[];
        additionalProperties: false;
    };
    /** Changes nothing: safe to call at any time. */
    reads?: true;
    /** Works only where the app can write a file: the desktop app. */
    desktop?: true;
}

export type AskToolName = 'edit' | 'look' | 'transport' | 'devices' | 'read_song' | 'edit_song' | 'listen' | 'export_song' | 'settings' | 'addons' | 'write_node' | 'remember';

const text = (description: string) => ({ type: 'string', description });

export const ASK_TOOLS: readonly AskTool[] = [
    {
        name: 'edit',
        description: [
            'Change the patch and its music. `lines` is one op a line, taken whole or refused whole:',
            'node <id> <kind> port=value ...',
            'wire <node.output> -> <node.input>',
            'unwire <node.input>   (or, to pull out one of several: unwire <node.output> -> <node.input>)',
            'set <node.input> <value>',
            'unset <node.input>',
            'kind <id> <kind>   (another kind in the same place)',
            'del <id>',
            'name <id> <Words>   (what its card or track is called, written like a title; the id stays)',
            'group <id> <node> <node> ...   (puts nodes into one node with a patch of its own, a card to go into; the wires that cross its side become its ports, named after the input or output they lead to. A track stays outside)',
            'ungroup <id>',
            'What is inside a group is written as <group>/<id> in every line above: set synth/lp.cutoff 400. To give it a port: wire synth/:inputs.dark -> synth/lp.cutoff, or wire synth/lp.audio -> synth/:outputs.wet; then outside it is synth.dark and synth.wet.',
            'tidy   (lays the cards out anew, sound from left to right; only when they ask for it)',
            'undo   (the first line of an edit, or all of it: takes back your own last change, and never one of theirs)',
            'Music, on the timeline, in bars and beats from 1. Where bars are asked for, the name of a section does too: clear lead Verse. `beat.hat` is one drum of the track beat, in `clear` and `bars`:',
            'key D minor   (the key of the song, which its notes are named by: set it before you write. or: key off)',
            'track <id> -> <node>   (a new track that plays the notes input of this instrument; it needs no wire. One instrument has one track: both hands of a piano go on it. Its notes can move other things too: wire <id>.notes -> glow.colour. To record a voice or a guitar, name the audio.in itself: track voice -> mic. The track goes in right behind it, ahead of its effects, so the recording is dry and they stay to be changed)',
            'notes <track> <bar.beat> [x<times>] <note> <note> ...   (one after another. A note is C4, F#3 or a drum; A2+C4+E4 is a chord; - is a rest; :2 is its length in beats, else that of the note before; !110 how hard, 1 to 127, else 96. Put | between bars, and each is checked against the meter)',
            'clear <track> [<first bar> <last bar>]   (or from one place to another: clear voice from 1 to 1.2.5. A recording is cut there and the rest of it stays where it is; the patch says where in it something sounds. While the song plays, what sounds now is written anew below `at next`, or it breaks off in the middle of a bar)',
            'del <track>',
            'tempo <bpm>',
            'tempo <bar.beat>=<bpm> <bar.beat>=<bpm> ...   (a song that changes its tempo: straight from one to the next, and it holds the last. A song of 32 bars that slows down over its last two: tempo 1=120 31=120 33=80. Two at one place are a jump: tempo 1=90 9=90 9=140, and with `steps` at the end all of them are. The line takes the place of the old one; `tempo 100` alone makes the whole song faster or slower with its changes, and `tempo 1=100` is one tempo again. Never stretch notes to slow a song down)',
            'meter 3/4   (or, for a song that changes it, the bars where it does: meter 1=4/4 9=7/8 10=4/4 has one bar of 7/8, in which a beat is an eighth. Write it before the notes: they stay where they are when it changes)',
            'loop <first bar> <last bar>   (or: loop off. While it is on, the song never gets past it: when you put something behind it, move its end there or turn it off)',
            'section <first bar> <last bar> <Name>   (names a part of the song: section 9 16 Chorus. Give a whole song its sections, for they can jump between them live; or: section <Name> off)',
            'play [<bar>]   (or: stop)',
            'go <section> [now]   (while the song plays: on to that section, in time, where this one or its next 8 bars end; `now` at the next bar line. `stay` goes round the section it is in, and `loop off` lets the song go on. The pads or buttons of a controller do it too, by the name of the section: set <its midi.in>.does "section.verse=n36@10 section.chorus=n37@10 stay=n38@10", where n36@10 is the note 36 on channel 10 and 20 is controller 20, as in its map; keep what is in its `does` already. `bring.<track>` in it is a pad for one track, which comes in or goes out on the next bar line: for who wants to bring parts in one by one, over a loop of all of them, with set <track>.mute 1 on those that wait. `mute.<track>` and `solo.<track>` do so at once. A press on a section\'s name on the timeline goes there as well)',
            'bring <track> ...   (or: drop <track> ... : while the song plays, these tracks come in, or go out, on the next bar line, all together; while it stands, at once. "Drop everything but the drums": drop bass lead)',
            'at <bar>   (or: at next, for the next bar line, or: at <section>. While the song plays, all the music written below this line waits, and comes on that very bar with nothing cut off before it: clear, notes, automate, set <track>.gain, bring and drop. So a part that goes round is written anew while it sounds: at next, clear lead 1 4, notes lead 1 ... New tracks are there at once, silent until then. Several places can wait, each below an `at` of its own, so write what comes well ahead, and let `transport` wait for a bar before you write on. The patch says what waits; `at off` calls all of it off)',
            'played [loop]   (what they have just played by hand, when you are told of some: puts it into the song as they played it, with `loop` as the loop at the tempo they played it. "Loop this and add drums": played loop, and then the drums over as many bars. Never write their notes anew)',
            'record <track> [<bars of count-in, up to 2>] [from <bar>] [ready]   (records what they play or sing on it, from here or from that bar; needs the track, and nothing else. With `ready` it is all set and they press Record themselves. Over bars that are recorded already it makes another take, on the same track with the same microphone, and the newest is heard: record voice 1 from 5)',
            'take <track> <number> [<first bar> <last bar>]   (which of the takes that lie over each other is heard, everywhere or in those bars; the patch numbers them, the oldest is 1. All of them stay)',
            'automate <node>.<input> <bar.beat>=<value> <bar.beat>=<value> ...   (the song moves a number as it plays, in a straight line from one to the next, and holds the last: automate title.opacity 1=0 5=1 fades in over bars 1 to 4. With `steps` at the end it jumps; a new line takes the place of the old; or: automate <node>.<input> off)',
            'set <track>.gain -6   (how loud a track is, in dB from -60 to 12, and set <track>.pan -0.3 its side, -1 to 1; the song moves both with automate. set <track>.mute 1 silences it, and set <track>.solo 1 leaves only it)',
            'share <name> <kind> <input>=<value> ... <- <track>=<0 to 1> ...   (one effect for several tracks, on a lane of its own: share room audio.reverb size=0.7 <- lead=0.25 beat=0.1 puts them in one room, and share echo audio.delay time=0.375 feedback=0.35 <- lead=0.2 gives them an echo. It gives only what is added, so the tracks go on being heard as they are. 0.1 is a little, 0.25 clearly there. Prefer it to a reverb or delay for each. Later: share room <- lead=0.4 changes how much goes there, 0 nothing; set room.size changes the effect, set room.gain -3 how loud all of it is, del room takes it out, and automate room.lead 7=0 8=0.5 lets the song throw in more)',
            'click on   (the metronome; or: click off)',
            'keys on [<keyboard>]   (the letters of their computer play that keys.in now, instead of being shortcuts: when they want to play with the keys themselves and you made it ready. Or: keys off)',
            'chosen [copy <bar>|move <bar>] [+12|-5] [!+15|!90] [snap 1/4] [swing 60] [loose 8]   (what they have chosen on the timeline, when you are told of some: copied or moved to begin in that bar, so many semitones up or down, or `+2 steps` in the key, louder, softer or just as loud, and onto a grid of so many beats; `swing` puts every second eighth of straight notes later, 55 a little and 67 a shuffle, `swing 60 1/4` every second sixteenth, and `snap 1/2 swing 55` changes the swing of eighths that swing already; `loose` puts notes up to so many ms off the beat and makes them uneven, as a hand does; or: chosen del. It keeps how they played it, so never write their notes anew for one of these. "An octave higher": chosen +12)',
            'bars <first bar> <last bar> [<track> ...] and then as after `chosen`   (the same for any bars, of the tracks you name, else of all. Copied notes come on top of what is there; a recording is cut out of its take, and takes the place of what the track had recorded there. From one place to another: bars from 2.1.4 to 3.2.3 voice move 2 pulls a line they sang to the start of bar 2, and bars from 1 to 2 voice copy 9 has them sing it again. "The last chorus a step up": bars 25 32 +2, which leaves the drums as they are. "The chorus once more at the end": bars 9 16 copy 33. "Give the hats some swing": bars Verse beat.hat swing 58. Write notes straight and even, then this)',
            'Drums: kick, snare, rim, clap, hat, openhat, lowtom, midtom, hightom, crash, ride, bell, shaker, tambourine, cowbell. A beat with the drums that play it:',
            'node drums instrument.drums',
            'wire drums.audio -> out.audio',
            'track beat -> drums',
            'notes beat 1 x4 kick -:1.5 kick:0.5 -:1',
            'notes beat 1 x4 - snare - snare',
            'notes beat 1 x4 hat:0.5!80 hat!55 hat!80 hat!55 hat!80 hat!55 hat!80 openhat!70',
            'loop 1 4',
            'Notes that sound over others go in `notes` lines of their own: one for each drum, one for a melody over held chords.',
            'Sound is heard only when it reaches an audio.out. Sounds wired into one input add up, and so do notes; any other input holds one wire, and a new one takes the place of the old. An effect takes the place of the sound it hears: wire osc to fx and fx to out, and osc goes to out only through fx, unless you wire osc to out in the same edit too. New nodes find their own place. A card shows its id as its name: call a bass `bass`, and the volume of a lead `lead_volume`. Do a whole request in one call.',
        ].join('\n'),
        parameters: { type: 'object', properties: { lines: text('The ops, one a line.') }, required: ['lines'], additionalProperties: false },
    },
    {
        name: 'look',
        reads: true,
        description:
            'Look at something: `patch` (every node, value and wire, and the music, as the lines of `edit`), `song` (the music alone; `of` some bars of it, 5 8, or a section), `kinds` (what nodes there are, with their ports; `of` narrows by a word), `node` (one node: ports, wires, trouble, how loud it is; `of` is its id), `mix` (how loud everything is beside everything else, heard for four seconds as it plays: once before you balance a mix and once after, never node by node; `of` a group hears inside it), `sound` (the sound card, plugins, and what the engine said lately; first thing to read when something is wrong).',
        parameters: {
            type: 'object',
            properties: { what: { type: 'string', enum: ['patch', 'song', 'kinds', 'node', 'mix', 'sound'] }, of: text('Bars or a section for `song`, a word for `kinds`, a node id for `node`, a group for `mix`.') },
            required: ['what'],
            additionalProperties: false,
        },
    },
    {
        name: 'transport',
        description: 'Play, pause, or go to a place in the song. `at` is bar.beat, like 5.1; `bpm` sets the tempo. `wait` answers once the song gets to `at`, a bar, a section or `next` for the next bar line, 45 seconds at most: to lead a set that plays, write what comes with `at` in `edit`, wait until it is nearly there, listen to what they want, and write on. `press` presses a button of a card once, any input that takes a trigger, like `looper.record`, and answers with what the card says then.',
        parameters: {
            type: 'object',
            properties: { do: { type: 'string', enum: ['play', 'pause', 'seek', 'wait', 'tempo', 'press'] }, at: text('For seek: bar.beat. For wait: a bar, a section, or next.'), bpm: { type: 'number' }, input: text('For press: <node>.<input>.'), value: { type: 'number', description: 'For press: the number it carries, where it needs one, like the layer for `looper.drop`.' } },
            required: ['do'],
            additionalProperties: false,
        },
    },
    {
        name: 'devices',
        description: [
            'The MIDI devices of this computer. With no arguments: each one, its controls, and what each turns. `device` is its node or its port, for the rest:',
            '`join` lets controls turn inputs, each over the range that input has, as one step of undo. A control is called by its name or by what it sends.',
            '`draw` draws a device no one has drawn, or draws it better: `name` is what the maker calls it, `height` is in hundredths of its width, `controls` has one a line: <knob|fader|pad|button|wheel|keys> <what it sends> <x> <y> <width> <height> <words on it>, with places in hundredths of the width of the device from its top left. What it sends is 74 for controller 74, 74@2 on channel 2 only, 74r1, 74r2 or 74r3 for an endless knob that counts steps down as 127, 63 or 65, n36 or n36@10 for a note, bend for the pitch wheel, keys48-72 for a keyboard by its lowest and highest note. For example: knob 74 31 4 9.5 13 Cutoff',
        ].join('\n'),
        parameters: {
            type: 'object',
            properties: {
                device: text('Its node id, or its port.'),
                join: { type: 'array', items: { type: 'object', properties: { control: text('Like Knob 1, Cutoff or 74.'), to: text('<node.input>') }, required: ['control', 'to'], additionalProperties: false } },
                draw: { type: 'object', properties: { name: text('Like Arturia MiniLab 3.'), height: { type: 'number' }, controls: text('One control a line.') }, required: ['name', 'height', 'controls'], additionalProperties: false },
            },
            additionalProperties: false,
        },
    },
    {
        name: 'read_song',
        reads: true,
        description: 'Read the clips, notes, markers and automation of the timeline with the ids and ticks that edit_song needs. The music itself, and where in a recording something sounds, is in the patch text already.',
        parameters: { type: 'object', properties: {}, additionalProperties: false },
    },
    {
        name: 'edit_song',
        description: [
            'Work on the clips of the timeline by their ids, one step of undo, `verbs` before `ops`: mute, fades, moves, automation. To write notes, tracks, tempo or a loop use `edit`; so too to cut a recording or move, copy or take away a part of it, where `bars from 2.1.4 to 3.2.3 voice move 2` is one line and needs no ids. Read the ids first with read_song; times are ticks.',
            '`verbs` are {kind, ...}: setTrackMute {trackId, mute}; setTrackSolo {trackId, solo}; setTrackName {trackId, name}; moveClip {clipId, startTick}; removeClip {clipId}; setClipFade {clipId, edge: in or out, fade: {lengthTick}}; editNote {noteId, patch}; removeNote {noteId}.',
            '`ops` are {op, ...}: setTrackGain {trackId, gainDb}; setTrackPan {trackId, pan}; addMarker {atTick, name}; moveClips {clipIds, deltaTick}; duplicateClips {clipIds, deltaTick}; deleteClips {clipIds}; splitAt {clipIds, atTick}; trimClip {clipIds, edge, atTick}; transposeNotes {noteIds, semitones}; quantizeNotes {targets, grid}; insertTime {atTick, durationTick}; deleteTime {fromTick, toTick}; addSection {fromTick, toTick, name}; moveTime {fromTick, toTick, atTick, copy}, which takes a section with all its music to atTick, or puts it in there once more; armTrack {trackId, armed}; setCountIn {bars}.',
        ].join('\n'),
        parameters: {
            type: 'object',
            properties: {
                verbs: { type: 'array', items: { type: 'object', properties: { kind: { type: 'string' } }, required: ['kind'] } },
                ops: { type: 'array', items: { type: 'object', properties: { op: { type: 'string' } }, required: ['op'] } },
            },
            additionalProperties: false,
        },
    },
    {
        name: 'listen',
        reads: true,
        description:
            'Hear the song. You get its sound where you have ears, and else what somebody who has them says of it, with how loud it is. `from` and `to` are a bar (5), a beat of it (5.3) or a section by its name, and one of them alone is that bar or section; without both it is the song from its start, a minute at most. `only` is one track by its name, by itself. `now` hears what comes out at the moment for eight seconds, for one who plays without a song. Nobody else hears it and what plays goes on. When you write music, listen to it once it is there, with what goes before and after it, mend what does not sound good, and listen again: two or three rounds are enough. Notes and counts are read from the patch, not heard. `question` is what you want to know, where it is something of its own.',
        parameters: {
            type: 'object',
            properties: { from: text('A bar, bar.beat or a section.'), to: text('Up to and with this bar or section, or up to this beat.'), only: text('A track by its name.'), now: { type: 'boolean' }, question: text('Like: does the bass cover the kick?') },
            additionalProperties: false,
        },
    },
    {
        name: 'export_song',
        description: 'Render the song to a sound file. Only when they ask for a file; how loud things are, `look` with `mix` tells. Answers with how long it is, how loud (in LUFS; streaming services play at about -14) and where it lies.',
        parameters: {
            type: 'object',
            properties: {
                format: { type: 'string', enum: ['wav', 'flac'] },
                bitDepth: { type: 'string', enum: ['16', '24', '32f'] },
                sampleRate: { type: 'number', enum: [44100, 48000, 88200, 96000] },
            },
            additionalProperties: false,
        },
    },
    {
        name: 'settings',
        description: 'Read the settings, or change some with `patch`: outputDevice (a name from the answer), outputLevel (0 to 1, how loud it plays; a new output starts no louder than the one before, or low where that is not known), sampleRate, themeId. The latency is no setting: it is the shortest the card holds, found by itself, and the answer says it. How loud you yourself speak is none of these: it is `level` of the `audio.talkback` card, called Assistant, which you add where there is none. Without a patch it changes nothing.',
        parameters: { type: 'object', properties: { patch: { type: 'object' } }, additionalProperties: false },
    },
    {
        name: 'addons',
        description:
            'The add-ons: groups of kinds, plugin formats and file types the person has at hand in the menus of the app. Without arguments it lists them; `add` or `remove` takes the id of one. Every kind works in a patch whether its add-on is there or not, so change them only when the person asks to have something at hand or out of the way. One exception: installed plugins are found only once `clap`, `vst3` or `au` is added. Not a step of undo.',
        parameters: { type: 'object', properties: { add: text('The id of the add-on to add.'), remove: text('The id of the add-on to take out.') }, additionalProperties: false },
    },
    {
        name: 'write_node',
        desktop: true,
        description: WRITE_NODE_HELP,
        parameters: {
            type: 'object',
            properties: { name: text('Its name.'), ports: text('Its kind.oj.'), source: text('Its program.'), language: { type: 'string', enum: ['sig', 'rust'] } },
            required: ['name', 'ports', 'source'],
            additionalProperties: false,
        },
    },
];

export function isAskToolName(name: string): name is AskToolName {
    return ASK_TOOLS.some((tool) => tool.name === name);
}
