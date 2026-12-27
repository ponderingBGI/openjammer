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

export type AskToolName = 'edit' | 'look' | 'find' | 'transport' | 'devices' | 'read_song' | 'edit_song' | 'listen' | 'export_song' | 'settings' | 'addons' | 'write_node' | 'remember';

const text = (description: string) => ({ type: 'string', description });

export const ASK_TOOLS: readonly AskTool[] = [
    {
        name: 'edit',
        // Some agents read the first 4,000 characters of a description and no more: what is rarer is in `lineHelp.ts`.
        description: [
            'Change the patch and its music. `lines` is one op a line, taken whole or refused whole. Before you first use one marked *, `look` at `lines` with its word: that has the rest of it.',
            'node <id> <kind> port=value ...',
            'wire <node.output> -> <node.input>',
            'unwire <node.input>',
            'set <node.input> <value>   (or: unset <node.input>)',
            'kind <id> <kind>   (another kind in the same place)',
            'del <id>   (a node or a track)',
            'name <id> <Words>   (what its card or track is called; the id stays)',
            'group* <id> <node> <node> ...   (one node with a patch of its own: what is in it is <group>/<id> in every line)',
            'tidy   (lays the cards out anew; only when they ask)',
            'undo   (the first line: takes back your own last change)',
            'Music, in bars and beats from 1. Where bars are asked for, the name of a section does too:',
            'track <id> -> <node>   (plays that instrument, which has one track and needs no wire to it. To record*: track voice -> mic, an audio.in)',
            'key D minor   (set it first: notes are named by it)',
            'tempo* 96, meter* 3/4, section 9 16 Chorus, loop 1 8, loop off   (each a line of its own. The song never gets past a loop that is on)',
            'notes lead 5 A4:0.5 C5 D5!110 -:1 E5:1.5 | F3+A3+C4:4 | =5   (one after another: a key or a drum, + for together, - a rest, :beats, else as the one before, !how hard 1 to 127, else 96. | between bars is checked; =5 is bar 5 again; x4 before the notes plays them four times. They come on top of what is there: clear first to write anew)',
            'chords keys 1 1.5!80 1!65 1.5!70 | Dm9 | Bbmaj7 | F/A C7 | =1   (in place of what the track has in those bars. The rhythm of every bar stands before the first |; without one they are held. Each lies near the one before; Dm9=F3+A3+C4+E4 says its keys)',
            'drums beat 1 x4 | kick x--xx--- snare --x---x- hat xoxoxoxo   (a bar in even steps: x a hit, o soft, X an accent. All drums of a bar stand together, and | begins the next bar. In place of those drums there)',
            'clear lead 5 8   (beat.hat is one drum of a track, here and in `bars`)',
            'bars* 1 8 lead +2 steps   (changes what is there and keeps how it is played, of the tracks named or of all: copy 17, move 5, del, +12 semitones, +2 steps in the key, !-15 softer, snap 1/4, swing 58, loose 8. Write straight, then: bars Verse beat.hat swing 58)',
            'chosen* +12   (the same for what they have chosen on the timeline: "this", "these notes")',
            'played* loop   (what they have just played by hand, when you are told of some: puts it in as they played it; never write their notes anew)',
            'automate* title.opacity 1=0 5=1   (a number moves in a line, or in `steps`; or: off)',
            'set <track>.gain -6   (dB; .pan -1 to 1, .mute 1, .solo 1)',
            'share* room audio.reverb size=0.7 <- lead=0.25 beat=0.1   (one effect for several tracks)',
            'play 5, stop, go* Chorus, stay, bring* lead, drop* bass   (each a line of its own)',
            'at* next   (the music below waits for that bar or section, while the song plays)',
            'record* voice 1, take* voice 2, click on, keys* on',
            'The answer says what is wrong with the music, if anything. Drums: kick, snare, rim, clap, hat, openhat, lowtom, midtom, hightom, crash, ride, bell, shaker, tambourine, cowbell. What sounds over other notes goes in a line of its own.',
            'Sound is heard only when it reaches an audio.out: wire drums.audio -> out.audio. Sounds wired into one input add up, and so do notes; any other input holds one wire, and a new one takes its place. An effect takes the place of the sound it hears: wire osc to fx and fx to out, and osc is heard only through fx, unless you wire osc to out in the same edit too. New nodes find their own place, and a card shows its id: call the volume of a lead `lead_volume`. Do a whole request in one call.',
        ].join('\n'),
        parameters: { type: 'object', properties: { lines: text('The ops, one a line.') }, required: ['lines'], additionalProperties: false },
    },
    {
        name: 'look',
        reads: true,
        description:
            'Look at something: `patch` (nodes, values, wires, and music as lines of `edit`, or an automatic summary on large patches; `of` narrows by a word, `summary`, or `summary page 2`), `song` (the music alone; `of` takes bars like `5 8`, a section, track names like `lead, bass 5 8`, `summary [page N]`, or `page N`), `kinds` (what nodes there are, with their ports; `of` narrows by a word), `lines` (all about a line of `edit`; `of` is its word, or several), `node` (one node: ports, wires, trouble, how loud it is; `of` is its id), `mix` (how loud everything is beside everything else, heard for four seconds as it plays: once before you balance a mix and once after, never node by node; `of` a group hears inside it), `sound` (the sound card, plugins, and what the engine said lately; first thing to read when something is wrong).',
        parameters: {
            type: 'object',
            properties: { what: { type: 'string', enum: ['patch', 'song', 'lines', 'kinds', 'node', 'mix', 'sound'] }, of: text('For `patch`: `summary [page N]` or a search word. For `song`: bars (`5 8`), section, tracks (`lead, bass 5 8`), `summary [page N]`, or `page N`. A word for `kinds`, words like `share at` for `lines`, a node id for `node`, a group for `mix`.') },
            required: ['what'],
            additionalProperties: false,
        },
    },
    {
        name: 'find',
        description: 'The search of the app, the same the person has with Ctrl+K: instruments, effects, the sounds of their plugins, their own sound files, songs, settings and all the app can do. `words` are what is looked for (trumpets, dark pad, kick 120-126, effects space, sounds vocal); without them you get the groups there are. Each line begins with what it is known by: a kind goes into `edit`, a setting into `settings`. With `take`, one of the others is taken as a press on it would: a sound of a plugin or a sound file comes onto the canvas, and you are told its node; anything else is done.',
        parameters: { type: 'object', properties: { words: text('What is looked for, or a group.'), take: text('What one of the lines begins with. Say the same words with it.') }, additionalProperties: false },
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
        description: 'Read the clips, notes, markers and automation of the timeline with the ids and ticks that edit_song needs. On large songs it returns a compact paginated summary automatically; pass `tracks`, `from`/`to` bars, or `page` to drill into specific clip and note ids.',
        parameters: {
            type: 'object',
            properties: {
                tracks: text('Optional comma-separated track ids or names to inspect in detail, e.g. `lead, bass`.'),
                from: { type: 'number', description: 'Optional first bar (1-based) to filter clips.' },
                to: { type: 'number', description: 'Optional last bar (1-based) to filter clips.' },
                summary: { type: 'boolean', description: 'True for a compact one-line-per-track outline without per-note dumps.' },
                page: { type: 'number', description: '1-based page number when paginating large songs.' },
            },
            additionalProperties: false,
        },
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
            [
                'Hear the song: all of it, a part, or single instruments. You get the sound itself where you have ears, and else what somebody who has them says of it. Either way it says where each bar is in the sound, how loud it is and in which range it lies. Nobody else hears it, what plays goes on, and the song need not play for it.',
                '- Without anything: the whole song, up to five minutes.',
                '- `from` and `to`: a bar (5), a beat of it (5.3) or a section by its name. One of them alone is that bar or section.',
                '- `only`: one track or a few by their names, like `bass` or `kick, bass`, together and without the rest.',
                '- `each`: every instrument by itself, one after the other, where it plays the most; or those in `only`, or in the bars you say. The way to judge the sounds of a song, and to find the one that is off.',
                '- `question`: what you want to know, where it is something of its own.',
                '- `mend`: for one that does not hear. Somebody who does takes it in hand as the producer: sounds, mix, notes, parts and form, listening again and again until it is good. Say once what the music is about and what must stay, then leave the rest to them, and do not check or confirm what they do: you cannot hear it. It takes many minutes, changes the patch, and tells you what it did. It goes on by itself when Openjammer is started again. While it is at work, `mend` with something else tells it that; `mend=?` waits for it and gives you what it said.',
                '- `now`: eight seconds of what comes out at this moment, for one who plays by hand. It is silent when nothing plays: a song is heard without it.',
                'When you write music, listen once it is there, with what goes before and after it, mend what does not sound good, and listen again: two or three rounds are enough. Notes and counts are read from the patch, not heard.',
            ].join('\n'),
        parameters: {
            type: 'object',
            properties: { from: text('A bar, bar.beat or a section.'), to: text('Up to and with this bar or section, or up to this beat.'), only: text('Tracks by their names, with commas between them.'), each: { type: 'boolean' }, now: { type: 'boolean' }, question: text('Like: does the bass cover the kick?'), mend: text('Like: make the cello sing over the plucks from bar 5, warm and close. The rhythm of the plucks stays.') },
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
        description: 'Every setting of the app. Alone it lists them with what each is and can be; `name` is one of them, or a category like sound, playing, look or keys (the shortcuts). With `to` it is changed: volume 0.5, output M4, theme dark, in-time on, keys.undo Ctrl+Z. A new output starts no louder than the one before. What is the person\'s own to decide is opened in front of them instead. How loud you yourself speak is none of these: it is `level` of the `audio.talkback` card, called Assistant, which you add where there is none.',
        parameters: { type: 'object', properties: { name: text('A setting or a category.'), to: text('What to put it to.') }, additionalProperties: false },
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
