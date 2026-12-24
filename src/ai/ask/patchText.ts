/**
 * The patch as text, both ways: what an agent reads of it and what it writes
 * to change it. It is the core's own language (`core/SKILL.md`), one op a
 * line, so an agent says an edit in the fewest words there are:
 *
 *     node echo audio.delay time=0.3
 *     wire osc.audio -> echo.audio
 *     wire echo.audio -> out.audio
 *
 * {@link planEdit} makes the lines the engine is asked for: it takes only ops
 * of the patch, gives a new node another name when its own is taken, adds a
 * sound to those an input already has and puts a value in the place of the
 * old one, and finds each new node a free place beside what it is wired to. Whether the edit is right is the engine's word.
 */

import type { Position } from '../../engine/types';
import { deleteLines, emptyOverlay, freeName, givenName, moveLines, restingSize, type CoreModel } from '../../core/projection';
import { afterStrip, backstage, throughCables, throughTrack } from '../../core/backstage';
import { JOINT_KINDS, patchAfter, tidyLines, wireLines, wiresInto } from '../../core/joins';
import { placeOfCable } from '../../core/morph';
import { noteLabel } from '../../components/controls/noteNames';
import { recordedOf } from '../../core/recorded';
import { restSockets, sidePort } from '../../core/restSockets';
import { BELOW, cableBetween, freePlace, isBehind, type Behind, type CardBox, type CardSize } from '../../utils/spawnPlacement';
import { colourOfHex } from '../../core/colourLight';
import { formatNumber, parseOp, printOp, quoteText, splitRef, type CoreDoc, type CoreOp, type Kind, type KindPort } from '../../core/protocol';

const BLOB = /blob:([0-9a-f]{64})/g;
/** How much of a stored file's hash an agent is shown. */
const HASH_SHOWN = 12;

/**
 * The patch as the person sees it, one op a line: what the timeline keeps
 * backstage is left out, and a cable that goes through it is one wire.
 */
export function printPatch({ patch, layout }: Pick<CoreModel, 'patch'> & Partial<Pick<CoreModel, 'layout'>>): string {
    const hidden = backstage(patch, layout);
    const lines = [...patch.nodes].filter(([id]) => !hidden.has(id)).map(([id, node]) => [`node ${id} ${node.kind}`, ...[...node.sets].map(([port, value]) => `${port}=${value}`), ...called(id, layout && givenName(layout, id))].join(' '));
    for (const [to, from] of patch.wires) if (!hidden.has(splitRef(to)[0]) && !hidden.has(splitRef(from)[0])) lines.push(`wire ${from} -> ${to}`);
    for (const { from, to } of throughCables(patch, hidden)) lines.push(`wire ${from} -> ${to}`);
    return lines.join('\n').replace(BLOB, (_, hash: string) => `blob:${hash.slice(0, HASH_SHOWN)}`);
}

const called = (id: string, name: string | undefined) => (name && name !== wordsOf(id) ? [`# called ${name}`] : []);

/** What a kind's name and ports do not say, and an agent gets wrong. */
const REMARKS: Record<string, string> = {
    'audio.voice': 'older: an instrument.* sounds better',
    'audio.drums': 'older: the drums are instrument.drums or instrument.drum-machine',
    'audio.synth': 'to build a sound from its waves and filter; for a lead, bass, pad or pluck that is good at once take an instrument.synth-*',
    'keys.in': 'what the person plays, on the computer keyboard and on MIDI keys; it plays everything wired from it, so wire from the one that is there and add no second. The letters are shortcuts until the person presses its number, 2 for the first: say so when they are to play',
    'note.arp': 'plays the chord that is held one key at a time, in time with the song by itself: put it between the keys and the instrument',
    'audio.in': 'the microphone; it stays closed until the person plucks the string on its card, so say that when you add one',
    'audio.distortion': 'makes what a synth plays far louder: with level near 0.3 it stays about as loud as it was',
    'note.chord': 'plays a whole chord of the key for each single note, so one finger or a bass line is enough: put it between the keys (or the track) and the instrument, and set key and scale to those of the song',
    'audio.isolator': 'for a deck in a DJ set: at 0 a band is gone, so one song can make room for the bass of the next',
    'audio.tune': 'puts one voice in tune live: set key and scale to those of the song, and where no key is known leave all_keys, since a wrong scale pulls right notes off; time=0 is the hard robotic effect. It goes before a reverb or a delay, never after',
    'audio.duck': 'the sidechain: wire the sound that steps back through audio, and the kick or voice it makes room for into by, which also keeps its own wire to the speaker',
    'audio.compressor': 'makes up for the loudness it takes by itself, so put no gain behind it',
    'audio.tuner': 'only listens: wire the sound to tune into it beside where it goes already, and nothing out of it is needed',
    'note.sing': 'turns a hummed, sung or whistled melody into notes: wire audio.in into it and its notes into an instrument',
    'audio.slicer': 'chops a sample: give it the sample of the card that has it, and it is cut at its hits by itself, as many as `slices`; the answer says what each piece is and its key, so that a track can play them (leave hits alone; even=1 for pieces of one length)',
    'ctl.lfo': 'wire its value to a number and it swings that around what it is set to, or what another wire turns it to, a third of its way: set the number to the middle',
    'ctl.cycle': 'keeps time with the song by itself: for a wobble, a swell or a duck on every beat wire its value to the number and set low and high to what that number should reach; sine is lowest on the beat',
    'text.lyrics': 'hands on the line that is sung now, in time with the song by itself: write lyrics="[1] first line\\n[3] second line" with the bar each starts in ([3.2] is its second beat, [0:12.5] a time in a recording), and wire line to the text of a picture.text',
    'picture.out': 'the screen: shows a picture to the person, here on the canvas',
    'video.out': 'hands a picture on to other programs, such as OBS or Resolume; to show one here use picture.out',
    'picture.pick': 'switches between pictures: wire each into a to f, and the notes of the keys into pick so that C, D, E choose one',
};

/** How to read a line of {@link printKinds}. */
export const KINDS_LEGEND =
    '`kind (inputs) -> outputs`. `name~` is a stream of sound (or of what follows the `~`), `name!note` are events, `name=1000[20..20000 Hz]` a number with its start value and range, `name=0[0 synth keys, 1 piano]` a number that chooses, `name=0[0 off, 1 on]` a switch, `name=1[1..4 whole]` one that counts, `name:text` another value, a colour as #2a7bff. A wire joins an output and an input that carry the same; a number output can go to any number input. A sound wired into a number moves it by how loud the sound is, from what it is set to up to its most, notes wired into a colour give it another for each chord, and notes wired into a number set it by how high the key is, or, where it chooses among a few, by the white key: C the first, D the second. Notes wired into a trigger press it with each that begins, and a number does when it rises past 0.5: `keys.sustain` is the pedal, a `note.range` with one key is that key.';

/** The first of a long list: a choice of models can have hundreds. */
const few = (words: readonly string[]) => words.slice(0, 8).join(', ') + (words.length > 8 ? `, and ${words.length - 8} more` : '');

/** What the person's ComfyUI says of a workflow. */
function workflowNotes({ comfyui }: Kind): string[] {
    if (!comfyui) return [];
    const missing = comfyui.missing?.length ? [`cannot run, their ComfyUI lacks ${few(comfyui.missing)}`] : [];
    return [`"${comfyui.title}", ${comfyui.file ? 'a workflow of their own' : 'a blueprint'} in ComfyUI`, ...missing];
}

/** One port in a few characters: `audio~` a stream, `notes!note` events, `cutoff=1000[20..20000 Hz]` a number, `words:text` any other value. */
function printPort({ comfyui }: Kind, port: KindPort): string {
    if (port.flow === 'stream') return `${port.name}~${port.type === 'audio' ? '' : port.type}`;
    if (port.flow === 'event') return `${port.name}!${port.type}`;
    const words = comfyui?.choices?.[port.name] ?? (port.type === 'text' ? port.choices : undefined);
    if (words?.length) return `${port.name}:${port.type}[one of ${few(words)}]`;
    if (port.type !== 'number') return `${port.name}:${port.type}`;
    const start = typeof port.default === 'number' ? `=${formatNumber(port.default)}` : '';
    if (port.choices) return `${port.name}${start}[${port.choices.map((name, i) => `${i} ${name.replaceAll('_', ' ')}`).join(', ')}]`;
    const whole = port.step === 1 ? ' whole' : '';
    const range = port.min !== undefined || port.max !== undefined ? `[${port.min ?? ''}..${port.max ?? ''}${whole}${port.unit ? ` ${port.unit}` : ''}]` : port.unit ? `[${port.unit}]` : '';
    return `${port.name}${start}${range}`;
}

const ports = (kind: Kind) => `(${kind.in.map((port) => printPort(kind, port)).join(', ')}) -> ${kind.out.map((port) => printPort(kind, port)).join(', ') || 'nothing'}`;

/** The recorded instruments, which have the same inputs and outputs, on one line, each with the keys it has a sound on. */
function printRecorded(kinds: readonly Kind[]): string[] {
    if (!kinds.length) return [];
    const each = kinds.map(({ id }) => {
        const { keys, sets } = recordedOf(id)!;
        const [low, high] = keys.map((key) => noteLabel(key - (sets.transpose ?? 0)));
        return [id.split('.')[1], `${low}..${high}`, ...Object.entries(sets).map(([port, value]) => `with ${port}=${value}`)].join(' ');
    });
    return [`instrument.<name> ${ports(kinds[0]!)} # recorded, for every instrument a person names. Its name, and the keys it sounds on, silent outside them: ${each.join(', ')}`];
}

/** Every kind the engine knows, one a line: its id, its inputs, its outputs. */
export function printKinds(kinds: ReadonlyMap<string, Kind>): string {
    // What stands on a cable is put there with it.
    const all = [...kinds.values()].filter((kind) => !kind.converts && !JOINT_KINDS.has(kind.id)).sort((a, b) => a.id.localeCompare(b.id));
    return [...printRecorded(all.filter(({ id }) => recordedOf(id))), ...all
        .filter(({ id }) => !recordedOf(id))
        .map((kind) => {
            const notes = [
                kind.plugin ? `${kind.plugin.name} by ${kind.plugin.vendor}` : '',
                kind.plugin && !kind.plugin.installed ? 'not installed here' : '',
                kind.worker ? 'the person starts each run' : '',
                ...workflowNotes(kind),
                REMARKS[kind.id] ?? '',
            ].filter(Boolean);
            return `${kind.id} ${ports(kind)}${notes.length ? ` # ${notes.join(', ')}` : ''}`;
        })].join('\n');
}

export interface PlannedEdit {
    /** What the engine is asked for, layout lines included. */
    lines: string[];
    /** The nodes it adds, by the ids they get. */
    added: string[];
    /** Every node it touches that will be there after it. */
    touched: string[];
    /** The room on the canvas that what it adds takes. */
    room?: CardBox;
    /** The group that room is in; none, the top. */
    roomIn?: string;
    /** Names it had to change: asked, then given. */
    renamed: Map<string, string>;
    /** The patch as it will be. */
    after: CoreDoc;
    /** What it leaves inside the groups it is about, by their kinds. */
    groups?: ReadonlyMap<string, { kind: Kind; patch: CoreDoc }>;
}

export interface EditPlace {
    /** Where the person pointed, in canvas units. */
    at?: Position;
    /** Where a node is drawn now, placed by the layout or by the page. */
    placeOf: (id: string) => Position | undefined;
    /** How big it is drawn, when it is on the screen. */
    sizeOf?: (id: string) => { width: number; height: number } | undefined;
    /** The part of the canvas the person sees: new nodes land there when there is room. */
    view?: { left: number; top: number; right: number; bottom: number };
    /** What else no node may lie under. */
    kept?: readonly CardBox[];
    /** Points along the cables they see, which nothing new lies on either. */
    cables?: readonly Position[];
}

/** `name <id> <words>`, the words quoted or not. */
export const NAME_LINE = /^name (\S+) "?(.*?\S)"?$/;

/**
 * What an id of several words says: `lead_volume` is "Lead volume". One word is
 * read off the id by the canvas itself (`chosenName`), which leaves those with
 * a `_` alone, for the engine and the import make such ids too.
 */
export function wordsOf(id: string): string | undefined {
    if (!/^[a-z]+(?:_[a-z]+)+(?:_?\d+)?$/i.test(id) || !/[a-z]{3}/i.test(id)) return undefined;
    const said = id.replace(/_?(\d+)$/, ' $1').replaceAll('_', ' ');
    return said.charAt(0).toUpperCase() + said.slice(1);
}

/** A colour as the web writes one, where a value stands: the core would read a comment. What is in quotes is passed over. */
const HEX = /"(?:[^"\\]|\\.)*"|(=|^set \S+ )(#(?:[\da-f]{3}){1,2})(?=\s|$)/gi;
const quotedColours = (line: string) => line.replace(HEX, (whole, before?: string, colour?: string) => (colour ? `${before}"${colour}"` : whole));

/** A line without what an agent says behind it, outside of its quotes. */
export const withoutRemark = (line: string) => line.trim().replace(REMARK, '$1');
const REMARK = /^((?:[^"#]|"(?:[^"\\]|\\.)*"|#(?!\s))*?)\s+#\s.*$/;

/** The op a line says, or null. `unwire <node.out> -> <node.in>` pulls one of several wires out: the core's own op names only the input. */
function opOf(line: string): (CoreOp & { from?: string }) | null {
    const one = line.match(/^unwire (\S+) -> (\S+)$/);
    try {
        const op = parseOp(one ? `unwire ${one[2]}` : quotedColours(line));
        return op && one ? { ...op, from: one[1] } : op;
    } catch {
        return null;
    }
}

/** The first of some lines about wires and inputs that says no op. */
export const firstNoOp = (text: string): string | undefined => text.split('\n').map(withoutRemark).find((line) => line && !opOf(line));

/** The lines for an edit written as patch text, or why it is none. `keepPlaces`: where every node is seen is written too. */
export function planEdit(model: CoreModel, claimed: ReadonlySet<string>, text: string, place: EditPlace, keepPlaces = false): PlannedEdit | { refused: string } {
    const ops: Array<CoreOp & { from?: string }> = [];
    let tidy = false;
    const called = new Map<string, string>();
    for (const [i, raw] of text.split('\n').entries()) {
        const line = withoutRemark(raw);
        if (!line) continue;
        if (line === 'tidy') {
            tidy = true;
            continue;
        }
        const [, asked, name] = line.match(NAME_LINE) ?? [];
        if (asked) {
            called.set(asked, name!);
            continue;
        }
        const op = opOf(line);
        if (op) ops.push(op);
        else {
            return { refused: `line ${i + 1} is not an op: ${line}\nAn op is: node <id> <kind> port=value ... | wire <node.out> -> <node.in> | unwire <node.in> | unwire <node.out> -> <node.in> | set <node.port> <value> | unset <node.port> | kind <id> <kind> | del <id> | name <id> <words> | tidy | group <id> <node> <node> ... | ungroup <id>` };
        }
    }
    if (!ops.length && !tidy && !called.size && !keepPlaces) return { refused: 'the edit holds no line' };

    const names = new Map<string, string>();
    const taken = new Set(claimed);
    const removed = new Set(ops.flatMap((op) => (op.op === 'del' ? [op.id] : [])));
    for (const op of ops) {
        if (op.op !== 'node') continue;
        if (names.has(op.id)) return { refused: `two nodes of the edit are named ${op.id}` };
        if (!model.kinds.has(op.kind)) return { refused: `there is no kind ${op.kind}${nearest(op.kind, model.kinds)}` };
        const free = !model.patch.nodes.has(op.id) && !model.layout.nodes.has(op.id) && !taken.has(op.id);
        // An id is in use until the engine took its `del`, so a node put in another's place gets a name of its own too.
        const id = free ? op.id : freeName(model, op.id, taken);
        taken.add(id);
        names.set(op.id, id);
    }
    const named = (ref: string) => {
        const [id, port] = splitRef(ref);
        return `${names.get(id) ?? id}.${port}`;
    };

    const lines: string[] = [];
    const touched = new Set<string>();
    let after: CoreDoc = model.patch;
    const say = (...more: string[]) => {
        lines.push(...more);
        after = patchAfter(after, more, model.kinds);
    };
    /** `more`, and what it leaves over of wires that added up in one input. */
    const pull = (...more: string[]) => say(...more, ...tidyLines(after, more, [], undefined, model.kinds));
    // What is kept backstage is not in the text ({@link printPatch}): a wire of the text goes through it.
    const end = (ref: string) => throughTrack(after, named(ref));
    const start = (ref: string) => afterStrip(after, named(ref));
    const touch = (ref: string) => touched.add(splitRef(ref)[0]);
    const mint = (base: string) => {
        const id = freeName(model, base, taken);
        taken.add(id);
        return id;
    };
    for (const [i, op] of ops.entries()) {
        switch (op.op) {
            case 'node': {
                const id = names.get(op.id)!;
                say(printOp({ ...op, id, sets: op.sets.map(([port, value]) => [port, written(model, op.kind, port, value)]) }));
                touched.add(id);
                break;
            }
            case 'wire': {
                const to = end(op.to);
                const from = start(op.from);
                // What the edit itself wires there stays beside it.
                const asked = new Set(ops.flatMap((one) => (one.op === 'wire' && end(one.to) === to ? [start(one.from)] : [])));
                say(...wireLines(after, model.kinds, from, to, mint, (other) => asked.has(other)));
                touch(to);
                touch(from);
                break;
            }
            case 'unwire': {
                const to = end(op.to);
                const from = op.from && start(op.from);
                const wires = from ? wiresInto(after, to).filter((wire) => wire.from === from).map((wire) => wire.to) : [to].filter((ref) => after.wires.has(ref));
                for (const wire of wires) pull(`unwire ${wire}`);
                if (wires.length) touch(to);
                break;
            }
            case 'set': {
                const [id, port] = splitRef(named(op.ref));
                say(printOp({ op: 'set', ref: named(op.ref), value: written(model, after.nodes.get(id)?.kind, port, op.value) }));
                touch(named(op.ref));
                break;
            }
            case 'unset':
                say(printOp({ op: 'unset', ref: named(op.ref) }));
                touch(named(op.ref));
                break;
            case 'kind': {
                if (!model.kinds.has(op.kind)) return { refused: `there is no kind ${op.kind}${nearest(op.kind, model.kinds)}` };
                const id = names.get(op.id) ?? op.id;
                // The engine drops the wires that do not fit the new kind. One that a later line
                // is about goes first, so that what that line asks for does not hang on it.
                for (const later of ops.slice(i + 1)) {
                    if (later.op !== 'wire' && later.op !== 'unwire') continue;
                    for (const wire of wiresInto(after, named(later.to))) if ([wire.to, named(later.to), wire.from].some((ref) => splitRef(ref)[0] === id)) pull(`unwire ${wire.to}`);
                }
                pull(printOp({ ...op, id }));
                touched.add(id);
                break;
            }
            case 'del':
                if (!model.patch.nodes.has(op.id)) return { refused: `there is no node ${op.id}` };
                pull(...deleteLines({ ...model, patch: after }, [op.id]));
                break;
        }
    }
    for (const id of removed) touched.delete(id);
    const given = new Map([...called].map(([asked, name]) => [names.get(asked) ?? asked, name]));
    const lost = [...given.keys()].find((id) => !after.nodes.has(id));
    if (lost) return { refused: `there is no node ${lost}` };
    for (const id of given.keys()) touched.add(id);
    for (const id of names.values()) if (!given.has(id) && wordsOf(id)) given.set(id, wordsOf(id)!);

    const hidden = backstage(after, model.layout);
    const added = [...names.values()].filter((id) => !hidden.has(id));
    const { placed, pushed } = tidy ? placeAll(model, after, place) : placeNew(model, after, added, place);
    for (const [id, at] of placed) lines.push(`layout node ${id} place x=${Math.round(at.x)} y=${Math.round(at.y)}`);
    // A name is kept with the place.
    if (placed.size || pushed.size || given.size || keepPlaces) {
        // The others get the places they are seen at written too, or the next look at the patch would lay them out anew.
        const there = new Map([...model.patch.nodes].filter(([id]) => after.nodes.has(id)));
        const positions = new Map([...there.keys()].flatMap((id) => (place.placeOf(id) ? [[id, place.placeOf(id)!] as const] : [])));
        lines.push(...moveLines({ ...model, patch: { ...model.patch, nodes: there } }, { ...emptyOverlay(), positions }, pushed));
    }
    for (const [id, name] of given) lines.push(`layout set ${id}.text ${quoteText(name)}`);
    return { lines, added, room: around([...placed.values(), ...pushed.values()]), touched: [...touched], renamed: new Map([...names].filter(([asked, given]) => asked !== given)), after };
}

/** A value as the engine reads it: an agent forgets the quotes around a word. */
function written(model: CoreModel, kind: string | undefined, port: string, value: string): string {
    const type = model.kinds.get(kind ?? '')?.in.find(({ name }) => name === port)?.type;
    if (type === 'colour') return lightOf(value);
    return type === 'text' && !/^"|^nothing$/.test(value) ? quoteText(value) : wholeBlobs(model, value);
}

/** A colour written `"#2a7bff"` or `"#fff"`, in the core's own light. */
function lightOf(value: string): string {
    const hex = /^"#([\da-f]{3}|[\da-f]{6})"$/i.exec(value)?.[1];
    if (!hex) return value;
    const [r, g, b] = colourOfHex(`#${hex.length === 3 ? hex.replace(/./g, '$&$&') : hex}`, 1);
    return [r, g, b].map(formatNumber).join(',');
}

/** A stored file named by the start of its hash, named whole again. */
function wholeBlobs(model: CoreModel, value: string): string {
    if (!value.startsWith('blob:')) return value;
    const said = value.slice(5).split(':', 1)[0]!;
    if (said.length < HASH_SHOWN || said.length >= 64) return value;
    for (const node of model.patch.nodes.values()) {
        for (const kept of node.sets.values()) {
            if (kept.startsWith(`blob:${said}`)) return `blob:${kept.slice(5, 5 + 64)}${value.slice(5 + said.length)}`;
        }
    }
    return value;
}

function nearest(asked: string, kinds: ReadonlyMap<string, Kind>): string {
    const word = asked.split('.').pop()!.toLowerCase();
    const near = [...kinds.keys()].filter((id) => id.includes(word) || word.includes(id.split('.').pop()!)).slice(0, 5);
    return near.length ? `; near it: ${near.join(', ')}` : '; `look` with what: "kinds" lists them all';
}

/** Room left between a node and the ones that feed it, for the wires. */
const BESIDE = 70;

/**
 * Places for new nodes. Those wired to each other are laid out together, sound
 * going from left to right, and land as one: right of what feeds them, else
 * left of what they feed, else where the person pointed, else under
 * everything. When that place is taken or out of sight, the nearest free one
 * in sight, still left of what they feed where there is room; and when there is none, down until they cover nothing.
 *
 * What is on the canvas already stays where it is, but for two cases: put in
 * the middle of a wire, they push what comes after it to the right, as far as
 * they need, so that the sound still reads from left to right; and a node that
 * grew with its new kind or cables pushes away what it would lie on.
 */
function placeNew(model: CoreModel, after: CoreDoc, added: readonly string[], place: EditPlace): { placed: Map<string, CardBox>; pushed: Map<string, CardBox> } {
    const boxes = new Map<string, CardBox>();
    const placed = new Map<string, CardBox>();
    const pushed = new Map<string, CardBox>();
    const grown: string[] = [];
    const sizeOf = sizesAfter(model, after, place);
    for (const [id, { kind }] of after.nodes) {
        const at = model.patch.nodes.has(id) ? place.placeOf(id) : undefined;
        if (!at) continue;
        boxes.set(id, { ...at, ...sizeOf(id) });
        const was = place.sizeOf?.(id);
        const now = boxes.get(id)!;
        // By its new kind, or by what its new cables bring out on it.
        if (model.patch.nodes.get(id)!.kind !== kind || (was && (now.width > was.width || now.height > was.height))) grown.push(id);
    }
    for (const id of grown) {
        const box = boxes.get(id)!;
        const was = place.sizeOf?.(id) ?? restingSize(model, model.patch.nodes.get(id)!.kind, id);
        const lies = [...boxes].filter(([other, one]) => other !== id && overlap(one, box));
        const [below, aside] = [lies.filter(([, { y }]) => y >= box.y + was.height), lies.filter(([, { y }]) => y < box.y + was.height)];
        const moves = [
            ...(below.length ? push(boxes, below.map(([other]) => other), 'y', box.y + box.height + BELOW - Math.min(...below.map(([, { y }]) => y))) : []),
            ...(aside.length ? push(boxes, aside.map(([other]) => other), 'x', box.x + box.width + BESIDE - Math.min(...aside.map(([, { x }]) => x))) : []),
        ];
        for (const [other, to] of moves) {
            if (other === id) continue;
            boxes.set(other, to);
            pushed.set(other, to);
        }
    }
    const joins = joinsSeen(after);
    const under = Math.max(0, ...[...boxes.values()].map((box) => box.y + box.height + BELOW));
    const start = place.at ?? { x: Math.min(40, ...[...boxes.values()].map((box) => box.x)), y: boxes.size ? under : 40 };
    for (const group of groupsOf(added, joins)) {
        const { spots, size } = layOut(group, joins, new Map(group.map((id) => [id, sizeOf(id)])));
        // The place of the whole group that puts one of its nodes beside one that is there.
        const beside = (inside: string, x: number, y: number) => ({ x: x - spots.get(inside)!.x, y: y - spots.get(inside)!.y });
        const heard = joins.flatMap(({ from, to }) => (spots.has(to) && boxes.has(from) ? [{ to, box: boxes.get(from)! }] : []));
        const fed = joins.flatMap(({ from, to }) => (spots.has(from) && boxes.has(to) ? [{ from, to, box: boxes.get(to)! }] : []));
        const wishes = heard.length
            ? heard.map(({ to, box }) => beside(to, box.x + box.width + BESIDE, box.y))
            : fed.map(({ from, box }) => beside(from, box.x - BESIDE - spots.get(from)!.width, box.y));
        const wish = !wishes.length ? start : { x: (heard.length ? Math.max : Math.min)(...wishes.map(({ x }) => x)), y: Math.min(...wishes.map(({ y }) => y)) };
        const before = Math.max(...heard.map(({ box }) => box.x + box.width));
        const next = Math.min(...fed.map(({ box }) => box.x));
        // In the middle of a wire that goes to the right.
        const between = heard.length > 0 && fed.length > 0 && before < next;
        if (between) {
            // What of the group stands between the two; the rest of it may lie elsewhere.
            const wide = Math.max(...fed.map(({ from }) => spots.get(from)!.x + spots.get(from)!.width)) - Math.min(...heard.map(({ to }) => spots.get(to)!.x));
            for (const [id, box] of push(boxes, fed.map(({ to }) => to), 'x', before + BESIDE + wide + BESIDE - next)) {
                boxes.set(id, box);
                (placed.has(id) ? placed : pushed).set(id, box);
            }
        }
        // How often a cable would pass behind a card with the group at a place. What it goes to may just have moved on.
        const goes = fed.map(({ from, to }) => ({ from, box: boxes.get(to)! }));
        const there = joins.flatMap(({ from, to }) => (boxes.has(from) && boxes.has(to) ? [cableBetween(boxes.get(from)!, boxes.get(to)!)] : []));
        const others = [...boxes.values()];
        const behind: Behind = ({ x, y }, most) => {
            const put = (id: string) => ({ ...spots.get(id)!, x: x + spots.get(id)!.x, y: y + spots.get(id)!.y });
            let count = 0;
            for (const id of group) {
                const card = put(id);
                for (const cable of there) if (isBehind(cable, card) && ++count >= most) return count;
            }
            for (const [box, cable] of [...heard.map(({ to, box }) => [box, cableBetween(box, put(to))] as const), ...goes.map(({ from, box }) => [box, cableBetween(put(from), box)] as const)]) {
                for (const other of others) if (other !== box && isBehind(cable, other) && ++count >= most) return count;
            }
            return count;
        };
        const taken = [...others, ...(place.kept ?? [])];
        // In the middle there is room now, in sight or not, unless another stands there.
        const middle = between && !taken.some((box) => overlap(box, { ...wish, ...size }));
        const order = { ...(heard.length ? { after: before } : {}), ...(between || !heard.length ? { before: Math.min(...goes.map(({ box }) => box.x)) } : {}) };
        const at = middle ? wish : freePlace(wish, size, taken, place.view, order, place.cables, behind);
        for (const [id, spot] of spots) {
            const box = { ...spot, x: at.x + spot.x, y: at.y + spot.y };
            boxes.set(id, box);
            placed.set(id, box);
        }
    }
    return { placed, pushed };
}

/**
 * A place for every node, the canvas tidied up: what is wired together stands
 * together, sound going from left to right, one such group under the other, and
 * what is wired to nothing in a row below. What stood higher stays higher.
 */
function placeAll(model: CoreModel, after: CoreDoc, place: EditPlace): { placed: Map<string, CardBox>; pushed: Map<string, CardBox> } {
    const placed = new Map<string, CardBox>();
    const pushed = new Map<string, CardBox>();
    const hidden = backstage(after, model.layout);
    const sizeOf = sizesAfter(model, after, place);
    const spotOf = (id: string) => (model.patch.nodes.has(id) ? place.placeOf(id) : undefined) ?? { x: Infinity, y: Infinity };
    const byHeight = (a: string, b: string) => {
        const [one, other] = [spotOf(a), spotOf(b)];
        return one.y === other.y ? (one.x === other.x ? 0 : one.x - other.x) : one.y - other.y;
    };
    const ids = [...after.nodes.keys()].filter((id) => !hidden.has(id)).sort(byHeight);
    const joins = joinsSeen(after);
    const groups = groupsOf(ids, joins).map((group) => group.sort(byHeight));
    const corner = ids.map(spotOf).filter(({ x }) => x !== Infinity);
    const left = corner.length ? Math.min(...corner.map(({ x }) => x)) : 40;
    let y = corner.length ? Math.min(...corner.map((spot) => spot.y)) : 40;
    const put = (id: string, box: CardBox) => (model.patch.nodes.has(id) ? pushed : placed).set(id, box);
    for (const group of groups.filter(({ length }) => length > 1)) {
        const { spots, size } = layOut(group, joins, new Map(group.map((id) => [id, sizeOf(id)])));
        for (const [id, spot] of spots) put(id, { ...spot, x: left + spot.x, y: y + spot.y });
        y += size.height + 2 * BELOW;
    }
    let x = left;
    for (const id of groups.filter(({ length }) => length === 1).flat()) {
        const size = sizeOf(id);
        put(id, { x, y, ...size });
        x += size.width + BELOW;
    }
    return { placed, pushed };
}

/** Where every card stands once `after` is there, `added` or the whole canvas given places anew, and the room that takes. */
export function placesAfter(model: CoreModel, after: CoreDoc, added: readonly string[], place: EditPlace, tidy: boolean): { spots: Map<string, Position>; room?: CardBox } {
    const { placed, pushed } = tidy ? placeAll(model, after, place) : placeNew(model, after, added, place);
    const spots = new Map([...after.nodes.keys()].flatMap((id) => {
        const at = placed.get(id) ?? pushed.get(id) ?? (model.patch.nodes.has(id) ? place.placeOf(id) : undefined);
        return at ? [[id, { x: Math.round(at.x), y: Math.round(at.y) }] as const] : [];
    }));
    return { spots, room: around([...placed.values(), ...pushed.values()]) };
}

/** How big each node will be drawn after an edit. */
function sizesAfter(model: CoreModel, after: CoreDoc, place: EditPlace): (id: string) => CardSize {
    const [before, then] = [socketsSeen(model, model.patch), socketsSeen(model, after)];
    const rewired = new Set([...after.wires].flatMap(([to, from]) => (model.patch.wires.get(to) === from ? [] : [splitRef(to)[0], splitRef(from)[0]])));
    return (id) => {
        const { kind } = after.nodes.get(id)!;
        const reckoned = () => restingSize({ ...model, patch: after }, kind, id, then(id));
        const was = model.patch.nodes.get(id)?.kind === kind ? place.sizeOf?.(id) : undefined;
        if (!was || !rewired.has(id)) return was ?? reckoned();
        // Drawn already: it grows by what its new cables add.
        const [old, next] = [restingSize(model, kind, id, before(id)), reckoned()];
        return { width: was.width + Math.max(0, next.width - old.width), height: was.height + Math.max(0, next.height - old.height) };
    };
}

/** The sockets each card of a patch shows until it is opened. */
function socketsSeen(model: CoreModel, patch: CoreDoc): (id: string) => { in: ReadonlySet<string>; out: ReadonlySet<string> } {
    const ends = { in: new Map<string, Map<string, Set<string>>>(), out: new Map<string, Map<string, Set<string>>>() };
    const note = (side: 'in' | 'out', ref: string, other: string) => {
        const [id, port] = splitRef(ref);
        const ports = ends[side].get(id) ?? new Map<string, Set<string>>();
        ends[side].set(id, ports.set(port, (ports.get(port) ?? new Set()).add(side === 'out' ? placeOfCable(patch.nodes.get(id)?.kind, port, splitRef(other)[0]) : splitRef(other)[0])));
    };
    for (const { from, to } of cablesSeen(patch)) {
        note('in', to, from);
        note('out', from, to);
    }
    return (id) => {
        const kind = model.kinds.get(patch.nodes.get(id)?.kind ?? '');
        const shown = (side: 'in' | 'out') => restSockets(side, (kind?.[side] ?? []).map((port) => sidePort(port.name, port)), ends[side].get(id) ?? new Map()).shown;
        return { in: shown('in'), out: shown('out') };
    };
}

/** The cables as the person sees them: one through what is kept backstage goes from end to end. */
function cablesSeen(after: CoreDoc): Array<{ from: string; to: string }> {
    const hidden = backstage(after);
    const seen = [...[...after.wires].map(([to, from]) => ({ from, to })), ...throughCables(after, hidden)];
    return seen.filter(({ from, to }) => !hidden.has(splitRef(from)[0]) && !hidden.has(splitRef(to)[0]));
}

/** Which node feeds which, as the person sees it. */
const joinsSeen = (after: CoreDoc): Join[] => cablesSeen(after).map(({ from, to }) => ({ from: splitRef(from)[0], to: splitRef(to)[0] }));

/** Nodes moved right or down by `far`, and with them whatever they would then lie on. */
function push(boxes: ReadonlyMap<string, CardBox>, first: readonly string[], way: 'x' | 'y', far: number): Map<string, CardBox> {
    const moved = new Map<string, CardBox>();
    if (far <= 0) return moved;
    const next = [...first];
    for (let id = next.pop(); id !== undefined; id = next.pop()) {
        if (moved.has(id)) continue;
        const was = boxes.get(id)!;
        const box = { ...was, [way]: was[way] + far };
        moved.set(id, box);
        for (const [other, one] of boxes) if (one[way] >= was[way] && overlap(one, box)) next.push(other);
    }
    return moved;
}

const overlap = (a: CardBox, b: CardBox) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

function around(boxes: readonly CardBox[]): CardBox | undefined {
    if (!boxes.length) return undefined;
    const x = Math.min(...boxes.map((box) => box.x));
    const y = Math.min(...boxes.map((box) => box.y));
    return { x, y, width: Math.max(...boxes.map((box) => box.x + box.width)) - x, height: Math.max(...boxes.map((box) => box.y + box.height)) - y };
}

type Join = { from: string; to: string };

/** The new nodes, those that are wired to each other together. */
function groupsOf(added: readonly string[], joins: readonly Join[]): string[][] {
    const group = new Map(added.map((id) => [id, [id]]));
    for (const { from, to } of joins) {
        const [a, b] = [group.get(from), group.get(to)];
        if (!a || !b || a === b) continue;
        a.push(...b);
        for (const id of b) group.set(id, a);
    }
    // In the order they were written, whichever cable came first: deck A stands over deck B.
    return [...new Set(group.values())].map((ids) => added.filter((id) => ids.includes(id)));
}

/** How high a cable is that goes past a column: from the top of the card it leaves to under its socket. */
const LANE = 60;

/**
 * A group on a sheet of its own: a column for each step the sound takes. A node
 * stands level with what feeds it where there is room, so that a chain is a
 * row, and one that hears nothing under the others, clear of a cable going past.
 */
function layOut(group: readonly string[], joins: readonly Join[], sizes: ReadonlyMap<string, CardSize>): { spots: Map<string, CardBox>; size: CardSize } {
    const within = joins.filter(({ from, to }) => sizes.has(from) && sizes.has(to));
    const step = new Map<string, number>();
    const left = new Set(group);
    while (left.size) {
        // What everything it hears has a step for, first; a loop is broken by the first that is left.
        const ready = [...left].find((id) => within.every(({ from, to }) => to !== id || !left.has(from))) ?? [...left][0]!;
        left.delete(ready);
        step.set(ready, Math.max(0, ...within.flatMap(({ from, to }) => (to === ready && step.has(from) ? [step.get(from)! + 1] : []))));
    }
    // What hears nothing stands right before what it feeds, not at the far left.
    for (const id of group) {
        const next = within.flatMap(({ from, to }) => (from === id ? [step.get(to)! - 1] : []));
        if (next.length && !within.some(({ to }) => to === id)) step.set(id, Math.max(0, Math.min(...next)));
    }
    const spots = new Map<string, CardBox>();
    let x = 0;
    let height = 0;
    for (let column = 0; column <= Math.max(...step.values()); column++) {
        const ids = group.filter((id) => step.get(id) === column);
        if (!ids.length) continue;
        const level = (id: string) => Math.min(...within.flatMap(({ from, to }) => (to === id && step.get(from)! < column ? [spots.get(from)!.y] : [])));
        const past = within.filter(({ from, to }) => step.get(from)! < column && step.get(to)! > column);
        const rows: Array<{ id?: string; y: number; height: number }> = [
            ...ids.map((id) => ({ id, y: level(id), height: sizes.get(id)!.height })),
            ...past.map(({ from }) => ({ y: spots.get(from)!.y, height: LANE })),
        ];
        let next = 0;
        for (const row of rows.sort((a, b) => (a.y === b.y ? 0 : a.y - b.y))) {
            const y = row.y === Infinity ? next : Math.max(next, row.y);
            if (row.id !== undefined) {
                spots.set(row.id, { x, y, ...sizes.get(row.id)! });
                height = Math.max(height, y + row.height);
            }
            next = y + row.height + BELOW;
        }
        x += Math.max(...ids.map((id) => sizes.get(id)!.width)) + BESIDE;
    }
    return { spots, size: { width: x - BESIDE, height } };
}
