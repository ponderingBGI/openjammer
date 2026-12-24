/**
 * A set of Ableton Live read into tracks for a song. A set is XML packed with
 * gzip. Nobody but Ableton says what is in it, so this goes by real sets of
 * Live 11 and 12, and what older ones are known to call the same things.
 *
 * It is said again as a DAWproject, which `readDawproject.ts` reads: tracks and
 * groups with their levels, colours and lines of level and pan, the clips of
 * the arrangement with their loops, warping, tuning and fades, notes, tempos,
 * meters and locators. A set with an empty arrangement is one that is played
 * from the Session View: its scenes come one after another, each once round.
 * Instruments, effects, sends, takes and what clips turn in them stay behind.
 */

import type { FileSet } from '../../utils/fileSet';
import { readProject, type DawProject } from './readDawproject';
import { tag } from './xml';

/** Live's colours, in the order it numbers them. */
const COLOURS = ('ff94a6 ffa529 cc9927 f7f47c bffb00 1aff2f 25ffa8 5cffe8 8bc5ff 5480e4 92a7ff d86ce4 e553a0 ffffff '
    + 'ff3636 f66c03 99724b fff034 87ff67 3dc300 00bfaf 19e9ff 10a4ee 007dc0 886ce4 b677c6 ff39d4 d0d0d0 '
    + 'e2675a ffa374 d3ad71 edffae d2e498 bad074 9bc48d d4fde1 cdf1f8 b9c1e3 cdbbe4 ae98e5 e5dce1 a9a9a9 '
    + 'c6928b b78256 99836a bfba69 a6be00 7db04d 88c2ba 9bb3c4 85a5c2 8393cc a595b5 bf9fbe bc7196 7b7b7b '
    + 'af3333 a95131 724f41 dbc300 85961f 539f31 0a9c8e 236384 1a2f96 2f52a2 624bad a34bad cc2e6e 3c3c3c').split(' ');

/** The bottom of Live's fader, which is silence. */
const SILENT = 0.00031623;
/** Points that stand for a curve between two. */
const CURVE = 8;

/** The element a path of names leads to. */
const at = (el: Element | undefined, path: string): Element | undefined =>
    path.split('/').reduce<Element | undefined>((from, name) => from && [...from.children].find((one) => one.localName === name), el);
const all = (el: Element | undefined, path: string): Element[] => [...at(el, path)?.children ?? []];
const says = (el: Element | undefined, path: string): string | undefined => at(el, path)?.getAttribute('Value') ?? undefined;
const number = (el: Element | undefined, path: string, otherwise = 0): number => {
    const said = says(el, path);
    return said !== undefined && Number.isFinite(Number(said)) ? Number(said) : otherwise;
};
const own = (el: Element, name: string): number => Number(el.getAttribute(name) ?? 0) || 0;

const level = (gain: number): number => (gain <= SILENT ? 0 : gain);

/** Live numbers its meters: how many beats, and 99 for each time the beat is halved. */
const meter = (number: number): { numerator: number; denominator: number } => ({ numerator: (number % 99) + 1, denominator: 2 ** Math.floor(number / 99) });

/** A line between two of its points: `y` of a curve with these handles at `x`, each from 0 to 1. */
function curve(x: number, [x1, y1, x2, y2]: readonly [number, number, number, number]): number {
    const bezier = (t: number, a: number, b: number) => 3 * (1 - t) ** 2 * t * a + 3 * (1 - t) * t ** 2 * b + t ** 3;
    let [low, high] = [0, 1];
    for (let n = 0; n < 24; n++) {
        const middle = (low + high) / 2;
        if (bezier(middle, x1, x2) < x) low = middle;
        else high = middle;
    }
    return bezier((low + high) / 2, y1, y2);
}

/** The points of a line, from the beginning of the song on: what lies before it says only how it begins. */
function pointsOf(envelope: Element): Array<{ time: number; value: number }> {
    const events = all(envelope, 'Automation/Events').map((el) => ({ el, time: own(el, 'Time'), value: Number(el.getAttribute('Value')) })).filter(({ value }) => Number.isFinite(value));
    const later = events.findIndex(({ time }) => time > 0);
    return events.slice(Math.max(0, (later < 0 ? events.length : later) - 1)).flatMap(({ el, time, value }, index, line) => {
        const here = { time: Math.max(0, time), value };
        const next = line[index + 1];
        const handles = ['CurveControl1X', 'CurveControl1Y', 'CurveControl2X', 'CurveControl2Y'].map((name) => el.getAttribute(name));
        if (!next || next.time <= here.time || handles.includes(null)) return [here];
        const bent = handles.map(Number) as [number, number, number, number];
        return [here, ...Array.from({ length: CURVE - 1 }, (_, n) => {
            const x = (n + 1) / CURVE;
            return { time: here.time + (next.time - here.time) * x, value: value + (next.value - value) * curve(x, bent) };
        })];
    });
}

/** The line of a set's envelopes that a control follows: of one point where it stays at that. */
function lineOf(track: Element | undefined, control: Element | undefined): Array<{ time: number; value: number }> | undefined {
    const id = at(control, 'AutomationTarget')?.getAttribute('Id');
    const envelope = id && all(track, 'AutomationEnvelopes/Envelopes').find((one) => says(one, 'EnvelopeTarget/PointeeId') === id);
    const points = envelope ? pointsOf(envelope) : [];
    return points.length ? points : undefined;
}

/** Live's own synthesizers, by what a set calls them. */
const SYNTHS: ReadonlySet<string> = new Set(['Operator', 'Drift', 'InstrumentMeld', 'InstrumentVector', 'UltraAnalog', 'Poli']);

/** What the instrument of a track is called: by its owner, by the folders its sound was taken from, or by what it is. */
function instrumentOf(track: Element): string | undefined {
    if (track.localName !== 'MidiTrack') return undefined;
    const device = all(track, 'DeviceChain/DeviceChain/Devices').find(({ localName }) => !/MidiEffect|^Midi/.test(localName));
    if (!device) return undefined;
    const preset = says(all(device, 'LastPresetRef/Value')[0], 'FileRef/RelativePath') ?? '';
    const plugin = all(device, 'PluginDesc')[0];
    return [says(device, 'UserName'), says(plugin, 'Name') ?? says(plugin, 'PlugName'), preset.replace(/^.*(Presets|Instruments|Racks)\//, '').replace(/\.\w+$/, ''),
        device.localName === 'DrumGroupDevice' ? 'Drum Rack' : SYNTHS.has(device.localName) ? 'Synth' : ''].filter(Boolean).join(' ');
}

/** Finds the files of a set: `home` is the folder it lies in. */
function finder(files: FileSet, home: string): (ref: Element | undefined) => string {
    const alike = (path: string) => path.normalize('NFC').toLowerCase();
    const byPath = new Map(files.paths.map((path) => [alike(path), path]));
    const byName = new Map(files.paths.map((path) => [alike(path.split('/').at(-1)!), path]));
    return (ref) => {
        // Live 10 and older say the folders one by one.
        const folders = all(ref, 'RelativePath').map((step) => step.getAttribute('Dir') ?? '');
        const relative = folders.length ? [...folders, says(ref, 'Name') ?? ''].join('/') : says(ref, 'RelativePath') || says(ref, 'Path') || says(ref, 'Name') || 'sound';
        const name = relative.split(/[\\/:]/).at(-1)!;
        return byPath.get(alike(home + relative)) ?? byName.get(alike(name)) ?? name;
    };
}

/** What a clip plays, as a timeline in it. */
function contentOf(clip: Element, bpm: number, find: ReturnType<typeof finder>): string {
    if (clip.localName === 'MidiClip') {
        return tag('Notes', {}, ...all(clip, 'Notes/KeyTracks').flatMap((row) => all(row, 'Notes').filter((note) => note.getAttribute('IsEnabled') !== 'false').map((note) =>
            tag('Note', { time: own(note, 'Time'), duration: own(note, 'Duration'), key: number(row, 'MidiKey'), vel: own(note, 'Velocity') / 127 }))));
    }
    const tune = number(clip, 'PitchCoarse') + number(clip, 'PitchFine') / 100;
    const audio = tag('Audio', { duration: number(clip, 'SampleRef/DefaultDuration') / Math.max(1, number(clip, 'SampleRef/DefaultSampleRate', 44_100)) }, tag('File', { path: find(at(clip, 'SampleRef/FileRef')) }));
    const warped = says(clip, 'IsWarped') === 'true';
    // A sound that is not warped is higher because it goes by faster.
    const marks = warped ? all(clip, 'WarpMarkers').map((mark) => [own(mark, 'BeatTime'), own(mark, 'SecTime')] as const) : tune ? [[0, 0], [bpm / 60, 2 ** (tune / 12)]] as const : [];
    const sound = marks.length ? tag('Warps', { timeUnit: 'beats', contentTimeUnit: 'seconds' }, audio, ...marks.map(([time, contentTime]) => tag('Warp', { time, contentTime }))) : audio;
    const gain = number(clip, 'SampleVolume', 1);
    const said = (expression: string, unit: string, value: number) => tag('Points', { unit }, tag('Target', { expression }), tag('RealPoint', { time: 0, value }));
    return tag('Lanes', {}, sound, gain === 1 ? undefined : said('gain', 'linear', gain), tune ? said('transpose', 'semitones', tune) : undefined);
}

/** How long a clip of the Session View is, once round. */
const onceRound = (clip: Element, bpm: number): number => {
    const long = number(clip, 'Loop/LoopEnd') - number(clip, 'Loop/LoopStart');
    return clip.localName === 'AudioClip' && says(clip, 'IsWarped') !== 'true' ? (long * bpm) / 60 : long;
};

function clipOf(clip: Element, bpm: number, find: ReturnType<typeof finder>, time = own(clip, 'Time'), duration = number(clip, 'CurrentEnd') - number(clip, 'CurrentStart')): string {
    const [from, to, loops] = [number(clip, 'Loop/LoopStart'), number(clip, 'Loop/LoopEnd'), says(clip, 'Loop/LoopOn') === 'true'];
    const inSeconds = clip.localName === 'AudioClip' && says(clip, 'IsWarped') !== 'true';
    const tune = inSeconds ? 2 ** ((number(clip, 'PitchCoarse') + number(clip, 'PitchFine') / 100) / 12) : 1;
    const fade = (side: 'In' | 'Out') => (says(clip, 'Fade') === 'true' && says(clip, `Fades/IsDefaultFade${side}`) !== 'true' ? number(clip, `Fades/Fade${side}Length`) || undefined : undefined);
    return tag('Clip', {
        time, duration, name: says(clip, 'Name') || undefined, ...(says(clip, 'Disabled') === 'true' ? { enable: false } : {}),
        // Tuned, what is not warped is put on beats too.
        contentTimeUnit: inSeconds && tune === 1 ? 'seconds' : 'beats',
        playStart: ((from + (loops ? number(clip, 'Loop/StartRelative') : 0)) / tune) * (tune === 1 ? 1 : bpm / 60),
        ...(loops ? { loopStart: from, loopEnd: to } : {}),
        fadeTimeUnit: 'beats', fadeInTime: fade('In'), fadeOutTime: fade('Out'),
    }, contentOf(clip, bpm, find));
}

/** Read a set of Live into tracks of `ppq` ticks a beat, its sounds from the files beside it. Throws, in words for the player, when it is none. */
export async function readLiveSet(packed: Uint8Array, files: FileSet, home = '', ppq = 960): Promise<DawProject> {
    const { gunzipSync } = await import('fflate');
    const bytes = packed[0] === 0x1f && packed[1] === 0x8b ? gunzipSync(packed) : packed;
    const set = at(new DOMParser().parseFromString(new TextDecoder().decode(bytes), 'application/xml').documentElement, 'LiveSet');
    if (!set) throw new Error('it is not a set of Ableton Live');

    const find = finder(files, home);
    const main = at(set, 'MainTrack') ?? at(set, 'MasterTrack');
    const mixer = at(main, 'DeviceChain/Mixer');
    const tempos = lineOf(main, at(mixer, 'Tempo'));
    const bpm = tempos?.[0]!.value ?? number(mixer, 'Tempo/Manual', 120);
    const meters = lineOf(main, at(mixer, 'TimeSignature'));

    const tracks = all(set, 'Tracks').filter(({ localName }) => /^(Audio|Midi|Group)Track$/.test(localName));
    const idOf = (track: Element) => track.getAttribute('Id')!;
    const known = new Set(tracks.map(idOf));
    const into = (track: Element) => says(track, 'TrackGroupId') ?? '-1';

    const arranged = new Map(tracks.map((track) => [track, [...at(track, 'DeviceChain/MainSequencer')?.querySelectorAll('ArrangerAutomation > Events > AudioClip, ArrangerAutomation > Events > MidiClip') ?? []]]));
    const slots = new Map(tracks.map((track) => [track, all(track, 'DeviceChain/MainSequencer/ClipSlotList').map((slot) => all(slot, 'ClipSlot/Value')[0])]));
    const session = [...slots.values()].flat().filter(Boolean).length;
    const scenic = session > 0 && ![...arranged.values()].some((clips) => clips.length);

    const clips = new Map<Element, string[]>();
    const marks: string[] = [];
    if (scenic) {
        const names = all(set, 'Scenes').map((scene) => says(scene, 'Name') ?? says(scene, 'Annotation') ?? '');
        const { numerator, denominator } = meter(meters?.[0]!.value ?? number(mixer, 'TimeSignature/Manual', 201));
        const bar = (numerator * 4) / denominator;
        for (let scene = 0, time = 0; scene < Math.max(...[...slots.values()].map(({ length }) => length)); scene++) {
            const played = tracks.flatMap((track) => (slots.get(track)![scene] ? [{ track, clip: slots.get(track)![scene]! }] : []));
            const long = Math.ceil(Math.max(0, ...played.map(({ clip }) => onceRound(clip, bpm))) / bar - 1e-6) * bar;
            if (!long) continue;
            for (const { track, clip } of played) {
                const round = says(clip, 'Loop/LoopOn') === 'true' ? long : Math.min(long, onceRound(clip, bpm));
                clips.set(track, [...(clips.get(track) ?? []), clipOf(clip, bpm, find, time, round)]);
            }
            marks.push(tag('Marker', { time, name: names[scene]?.trim() || `Scene ${scene + 1}` }));
            time += long;
        }
    } else {
        for (const [track, own] of arranged) clips.set(track, own.map((clip) => clipOf(clip, bpm, find)));
        marks.push(...all(set, 'Locators/Locators').map((mark, index) => tag('Marker', { time: number(mark, 'Time'), name: says(mark, 'Name') || String(index + 1) })));
    }

    const lanes = tracks.map((track) => {
        const mix = at(track, 'DeviceChain/Mixer');
        const line = (control: 'Volume' | 'Pan', unit: string, valueOf: (value: number) => number) => {
            const points = lineOf(track, at(mix, control));
            return points && points.length > 1 ? tag('Points', { unit }, tag('Target', { parameter: `${control}${idOf(track)}` }), ...points.map(({ time, value }) => tag('RealPoint', { time, value: valueOf(value), interpolation: 'linear' }))) : undefined;
        };
        return tag('Lanes', { track: `t${idOf(track)}` }, tag('Clips', {}, ...clips.get(track) ?? []), line('Volume', 'linear', level), line('Pan', 'linear', (value) => value));
    });
    const trackOf = (track: Element): string => {
        const mix = at(track, 'DeviceChain/Mixer');
        const set = (control: 'Volume' | 'Pan', otherwise: number) => lineOf(track, at(mix, control))?.[0]!.value ?? number(mix, `${control}/Manual`, otherwise);
        // One whose sound goes nowhere only moves the effects of others.
        const heard = says(mix, 'Speaker/Manual') !== 'false' && says(track, 'DeviceChain/AudioOutputRouting/Target') !== 'AudioOut/None';
        const instrument = instrumentOf(track);
        const colour = COLOURS[number(track, 'Color', -1)];
        return tag('Track', { id: `t${idOf(track)}`, name: says(track, 'Name/EffectiveName') || says(track, 'Name/UserName') || undefined, color: colour && `#${colour}` },
            tag('Channel', { role: track.localName === 'GroupTrack' ? 'submix' : 'regular', solo: says(mix, 'SoloSink') === 'true' },
                instrument ? tag('Devices', {}, tag('BuiltinDevice', { deviceRole: 'instrument', deviceName: instrument })) : undefined,
                tag('Mute', { value: !heard }),
                tag('Pan', { id: `Pan${idOf(track)}`, unit: 'linear', value: set('Pan', 0) }),
                tag('Volume', { id: `Volume${idOf(track)}`, unit: 'linear', value: level(set('Volume', 1)) })),
            ...tracks.filter((one) => into(one) === idOf(track)).map(trackOf));
    };
    const words = tag('Project', { version: '1.0' },
        tag('Transport', {}, tag('Tempo', { unit: 'bpm', value: bpm }), tag('TimeSignature', meter(number(mixer, 'TimeSignature/Manual', 201)))),
        tag('Structure', {}, ...tracks.filter((track) => !known.has(into(track))).map(trackOf)),
        tag('Arrangement', {},
            tag('Lanes', { timeUnit: 'beats' }, ...lanes),
            tag('Markers', {}, ...marks),
            tempos && !scenic ? tag('TempoAutomation', { unit: 'bpm', timeUnit: 'beats' }, ...tempos.map(({ time, value }) => tag('RealPoint', { time, value, interpolation: 'linear' }))) : undefined,
            meters && !scenic ? tag('TimeSignatureAutomation', { timeUnit: 'beats' }, ...meters.map(({ time, value }) => tag('TimeSignaturePoint', { time, ...meter(value) }))) : undefined));
    const project = readProject(new DOMParser().parseFromString(words, 'application/xml').documentElement, files, ppq);
    if (!scenic && session) project.lost.push(session === 1 ? 'A clip of its Session View stayed behind.' : `${session} clips of its Session View stayed behind.`);
    return project;
}
