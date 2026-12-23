/**
 * What an agent can do in Openjammer: one short list of tools, the same for
 * the assistant inside the page (`loop.ts`) and for an agent outside it that
 * comes through the door (`packages/oj-door`). Plain data, so both can read
 * it; `runTool.ts` carries a call out.
 */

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

export type AskToolName = 'edit' | 'look' | 'transport' | 'devices' | 'read_song' | 'edit_song' | 'export_song' | 'settings' | 'write_node';

const text = (description: string) => ({ type: 'string', description });

export const ASK_TOOLS: readonly AskTool[] = [
    {
        name: 'edit',
        description: [
            'Change the patch. `lines` is one op a line, taken whole or refused whole, and one step of undo:',
            'node <id> <kind> port=value ...',
            'wire <node.output> -> <node.input>',
            'unwire <node.input>',
            'set <node.input> <value>',
            'unset <node.input>',
            'kind <id> <kind>   (another kind in the same place)',
            'del <id>',
            'Sound is heard only when it reaches an audio.out. An input holds one wire; a new one takes the place of the old. New nodes find their own place. Do a whole request in one call.',
        ].join('\n'),
        parameters: { type: 'object', properties: { lines: text('The ops, one a line.') }, required: ['lines'], additionalProperties: false },
    },
    {
        name: 'look',
        reads: true,
        description:
            'Look at something: `patch` (every node, value and wire as op lines), `kinds` (what nodes there are, with their ports; `of` narrows by a word), `node` (one node: ports, wires, trouble, how loud it is; `of` is its id), `sound` (the sound card, plugins, and what the engine said lately; first thing to read when something is wrong).',
        parameters: {
            type: 'object',
            properties: { what: { type: 'string', enum: ['patch', 'kinds', 'node', 'sound'] }, of: text('A word for `kinds`, a node id for `node`.') },
            required: ['what'],
            additionalProperties: false,
        },
    },
    {
        name: 'transport',
        description: 'Play, pause, or go to a place in the song. `at` is bar.beat, like 5.1; `bpm` sets the tempo.',
        parameters: {
            type: 'object',
            properties: { do: { type: 'string', enum: ['play', 'pause', 'seek', 'tempo'] }, at: text('For seek: bar.beat.'), bpm: { type: 'number' } },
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
        description: 'Read the timeline: tracks, clips, notes, markers and tempo, with the ids and the ticks a bar that edit_song needs.',
        parameters: { type: 'object', properties: {}, additionalProperties: false },
    },
    {
        name: 'edit_song',
        description: [
            'Change the timeline, one step of undo. Read it with read_song first; times are ticks. New things get their ids by themselves.',
            '`verbs` are {kind, ...}: setTempo {tempoBpm}; addTrack {index, track:{name, ...}}; removeTrack {trackId}; setTrackMute {trackId, mute}; setTrackSolo; setTrackName {trackId, name}; addClip {trackId, index, clip:{startTick, notes:[{tick,durTick,pitch,vel}]}}; moveClip {clipId, startTick}; removeClip {clipId}; addNote {clipId, index, note:{tick,durTick,pitch,vel}}; editNote {noteId, patch}; removeNote {noteId}; setLoopRange.',
            '`ops` are {op, ...}: createClip {trackId, startTick, lengthTick, name}; addMarker {atTick, name}; moveClips {clipIds, deltaTick}; duplicateClips {clipIds, deltaTick}; deleteClips {clipIds}; splitAt {clipIds, atTick}; trimClip {clipIds, edge, atTick}; drawNote {clipId, note}; transposeNotes {noteIds, semitones}; quantizeNotes {targets, grid}; insertTime {atTick, durationTick}; deleteTime {fromTick, toTick}; armTrack {trackId, armed}; setClick {on}; setCountIn {bars}; record {action:"start"|"stop"}.',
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
        name: 'export_song',
        description: 'Render the song to a sound file. Answers with how long and how loud it is, and where it lies.',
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
        description: 'Read the settings, or change some with `patch`: outputDevice (a name from the answer), latencyMs, sampleRate, themeId. Without a patch it changes nothing.',
        parameters: { type: 'object', properties: { patch: { type: 'object' } }, additionalProperties: false },
    },
    {
        name: 'write_node',
        desktop: true,
        description:
            'Write a new kind of node, only when no kind there is can do the job. `ports` is one port a line: `in audio stream`, `in rate value default=2 min=0.1 max=20 unit=Hz`, `in notes event note`, `out audio stream fail=bypass`. `source` runs for each sample: lines `let x = ...` and `<output> = ...`, with + - * / %, min max clamp abs floor sqrt select(c,a,b) tanh exp sin cos mtof, phasor(hz) sine(hz) noise(seed) onepole(x,hz) smooth(x,s) lowpass|highpass|bandpass(x,hz,q) delay(x,s) env(gate,attack,release) prev(name), and key(n) gate(n) vel(n) of a note input; for example `audio = tanh(2 * sine(mtof(key(notes)))) * env(gate(notes), 0.005, 0.3) * 0.5`. Answers with the compiler\'s error, or places the node, which plays once the person allows it there.',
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
