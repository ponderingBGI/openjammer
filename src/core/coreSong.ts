/**
 * The arrangement and the piano roll on the core: an adapter between the
 * page's song (`Arrangement`, edited through the arrangement store's verbs and
 * undone through its history) and the song the engine keeps beside the patch
 * (`<patch>.song`, read and changed with `song` requests).
 *
 * The page keeps editing what it always edited. Whenever the arrangement
 * changes, for whatever reason (an edit, an undo, a redo), the song it shows
 * is written as `song` nodes and the difference to what the engine holds is
 * sent as `song <op>` requests. What another client or an edit of the file
 * changes comes back as `song` lines, and the arrangement is rebuilt from the
 * engine's song and taken in without touching this page's history.
 *
 * The engine conducts: each track of the song is played by the patch's
 * `timeline.track` node with the track's id, wired to an instrument. A track
 * added here gets that node, a voice (`instrument.synth`) and an output of its own,
 * once; what it plays is then chosen on the canvas. Play, stop, seek and loop
 * go to the patch's transport (`SongTransportDriver`), whose status moves
 * the playhead.
 *
 * Recording is the engine's: arming a track sets `arm` on its node (and
 * wires a `keys.in` or `midi.in` into its `input` when nothing is), Record
 * asks `record on` (with the punch range when punch is on) and plays, and
 * each pass the engine puts into the song comes back as song ops and a
 * `took` line, which gets one undo step here. The click and the count-in are
 * the transport's, heard through `audio.click` nodes this page makes once.
 *
 * A clip's gain, the line it follows (`gain_points`) and its fades are the
 * song's (`fade_in`, `fade_out` and their curves), which the engine plays. A sound file
 * dropped on a track is kept beside the patch as the library keeps one, read
 * by the engine for its length and picture (`song sound <hash>`), and put in
 * the song as an `audio` source and a clip of it: one step of undo.
 *
 * The mix is the song's too: a track's `gain`, `pan`, `mute` and `solo`,
 * which its `timeline.track` node gives on to the strip its sound goes
 * through on the canvas (an `audio.pan` and an `audio.out`); a fader or a
 * pan being dragged is sent as it moves, and is one step of undo when let
 * go. See `coreMixer.ts`.
 *
 * Automation is the song's: each lane of a track is an `automation` node,
 * which the engine plays on the input it moves (see `coreAutomation.ts`).
 * Drawing, moving or deleting points, switching a lane Off or Play, Step or
 * Linear, and choosing what it moves are the arrangement's verbs, one step of
 * undo per gesture, sent once the gesture is let go.
 *
 * What an older engine lacks is said in words: see `CORE_SONG_LACKS`.
 */

import { setSongTransportDriver, songTransportDriven, tempoPlayedTo, useArrangementStore, type SongTransportDriver, type SoundDrop } from '../store/arrangementStore';
import { buildTempoMap, mapText, readMap, tempoAt, tickToSample, tidyMeters, tidyTempos } from '../song/tempoMap';
import type { Arrangement, ArrangementClip, ArrangementTrack, AudioSource, AutomationLane, ClipFade, FadeShape, Location, LocationKind, MidiSource, SongMeter, SongTempo, Source } from '../song/types';
import type { CoreAnswer, CoreEditResult, CoreSession } from './CoreSession';
import { applyOp, cloneDoc, EDIT_LINES_AHEAD, emptyDoc, formatNumber, parseConst, parseOp, quoteText, sameConst, songOpGroups, splitOps, splitRef, type CoreConst, type CoreDoc, type CoreNode, type CoreOp, type Kind } from './protocol';
import { backstage, isGroupNode, isSoundTrack, TRACK_KIND } from './backstage';
import { groupLines } from './trackGroups';
import { EffectsFollow, effectsAlong } from './clipEffects';
import { goesAlong } from '../song/show';
import { goneTo } from '../song/shiftTime';
import { applyVerbs, type Verb } from '../song/verbs';
import { LONGEST_LOOP, loopBpm } from '../song/loopTempo';
import { findSong } from './coreSongs';
import { isGroup, removeTracks } from '../song/groups';
import { openInputFor } from './coreInput';
import { inWebCore } from './coreSwitch';
import { AUDIO_IN_KIND } from './nodeKeys';
import { givenToNew, handedOn } from './keyboardInHand';
import { unkeptMode } from './keysModes';
import { isKeptFree } from './keptFree';
import { effectOf, isNotes, isSound, notesInto, notesReach, playedBy, RANGE_KIND, wiresOut } from './passes';
import { effectsAlone, nodeLine, turnedLike } from './effectsLike';
import { attachSends, sendLines, sendsOf, withoutSends } from './sends';
import { mixesOf, wayTo } from './faderLast';
import { canvasInSight, cardsAt, pebbleCorner, placesOnCanvas } from '../utils/canvasInSight';
import { BELOW, BESIDE, freePlace, nextColumn, type CardBox } from '../utils/spawnPlacement';
import { stepBackForCards } from '../utils/stepBack';
import { useCanvasNavigationStore } from '../store/canvasNavigationStore';
import { chosenName, givenName, kindTitle, restingSize, SOUND_TRACK_CARD } from './projection';
import { patchAfter, tidyLines, wireLines } from './joins';
import { besideLines, heardThrough, masterOf } from './master';
import { firstTransport, isRolling, parseTransportLine, TRANSPORT_KIND, type CoreTransportState, type CoreTransportStatus } from './coreTransport';
import { effectsNamed, rootOf } from '../song/through';
import { COUNTING_IN } from '../song/transportFrame';
import { useCoreRuntime } from './coreRuntime';
import { EditLog, setSongQueue, songEditsSent } from './coreSongQueue';
import { arrangementId, CORE_SONG_LACKS, followedNames, idOfName, setSongNames, songId, songIds, songNames, type SongNames } from './coreSongNotes';
import { useHistoryStore } from '../store/historyStore';
import { addToLibrary, itemIdOf } from './coreLibrary';
import { useLibraryStore } from '../store/libraryStore';
import { asSample } from './playerSongs';
import { blobName, noteLine, parseBlobRef, soundCalled } from './coreLive';
import { attachCoreMixerLevels, busLines, mixChanged, mixLines, onlyLevelsMoved, soundOutFrom, stripLines, STRIP_PAN_KIND } from './coreMixer';
import { STRIPS } from '../song/strips';
import { coreTrackParams, laneRef, laneRefsToFollow, laneSets, mixLanesChanged, readPoints, writePoints } from './coreAutomation';
import { dbFromGain, gainFromDb, setTrackParamSource, trackParamsChanged } from '../song/automation';
import { settledOps } from './settledOps';

/** The nodes of the tracks that songs begun on this page put in with no step of undo (`underSong.ts`). */
export const begunTracks = new Set<string>();

/** The host kind that plays one track of the song. */
export { TRACK_KIND };

/** How long a transport that was just made may take until it runs. */
const STARTS_MS = 2000;
/** How long after it took a seek the transport says the place it went to, on a busy machine. */
const SAYS_WHERE_MS = 150;
/** The voice and the output a track added on the core gets. */
const TRACK_VOICE_KIND = 'instrument.synth';
const TRACK_OUT_KIND = 'audio.out';
/** The filter a lane of a track's own strip may ask for (see `trackPatchLines`). */
const STRIP_FILTER_KIND = 'audio.filter';
/** What records a track's sound. */
const RECORDER_KIND = 'audio.recorder';

export { songId, arrangementId, songNames };

// ---- the song as nodes --------------------------------------------------------

const PPQ = 960;
const LOCATION_KINDS = new Set<LocationKind>(['mark', 'range', 'section', 'loop', 'punch', 'songRange']);

/** A whole number of ticks, written exactly (not to seven digits, as a knob's value is). */
function int(value: number): string {
    const whole = Math.round(value);
    if (!Number.isFinite(whole)) throw new Error(`not a finite number: ${value}`);
    return String(whole);
}

function hexColour(hex: string | undefined): string | null {
    const m = /^#?([0-9a-f]{6})$/i.exec(hex ?? '');
    if (!m) return null;
    const n = parseInt(m[1]!, 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => formatNumber(c / 255)).join(',') + ',1';
}

function colourHex(value: CoreConst | undefined): string | undefined {
    if (value?.type !== 'colour') return undefined;
    const [r, g, b] = value.value.map((c) => Math.max(0, Math.min(255, Math.round(c * 255))));
    return `#${[r, g, b].map((c) => c!.toString(16).padStart(2, '0')).join('')}`;
}

function node(kind: string, sets: Array<[string, string | null | undefined]>): CoreNode {
    return { kind, sets: new Map(sets.filter((pair): pair is [string, string] => typeof pair[1] === 'string')) };
}

/** The id of a song's `song` node, if it has one. */
export function songHeader(song: CoreDoc): string | undefined {
    for (const [id, n] of song.nodes) if (n.kind === 'song') return id;
    return undefined;
}

/**
 * The song an arrangement shows, as the engine keeps it: a `song` node,
 * tracks, MIDI sources with their notes, the recorded sounds the engine
 * named (`audio`, with their `blob:` constant), clips with their gain and
 * fades, locations, and each track's lanes of automation. A track's mix is
 * written as its `gain` (linear) and `pan`, beside its `mute` and `solo`. An
 * audio source the core has no bytes of (no `blob`), and clips of it, and a
 * lane whose target the song cannot name are not written: the song does not
 * hold them.
 *
 * `names` are the names the engine's song gives nodes otherwise than
 * {@link songId} would write them, and `header` the id of its `song` node:
 * both are kept. The `song` node takes an id no other node has, nor any of
 * `taken`: the ids of the nodes the arrangement does not show.
 */
export function songFromArrangement(arr: Arrangement, names?: SongNames, header?: string, taken?: Iterable<string>): CoreDoc {
    const doc = emptyDoc();
    const nameOf = (id: string) => songId(id, names);
    const midi = new Set<string>();
    for (const source of Object.values(arr.sources ?? {})) {
        if (source.kind === 'audio') {
            if (!source.blob) continue;
            midi.add(source.id);
            doc.nodes.set(nameOf(source.id), node('audio', [
                ['name', source.name ? quoteText(source.name) : null],
                ['sound', source.blob],
                ['frames', int(source.frames)],
                ['rate', int(source.sampleRate)],
                ['channels', int(source.channels)],
                ['bpm', source.naturalBpm ? formatNumber(source.naturalBpm) : null],
                ['peaks', source.peaks ? quoteText(source.peaks) : null],
            ]));
            continue;
        }
        const id = nameOf(source.id);
        midi.add(source.id);
        doc.nodes.set(id, node('midi', [['name', source.name ? quoteText(source.name) : null], ['len', int(source.lengthTick)], ...STRIPS.map((strip): [string, string | null] => [strip, source[strip]?.length ? quoteText(writePoints(source[strip])) : null])]));
        source.notes.forEach((note, index) => {
            doc.nodes.set(nameOf(note.id ?? `${source.id}.n${index}`), node('note', [
                ['of', quoteText(id)],
                ['at', int(note.tick)],
                ['len', int(Math.max(0, note.durTick))],
                ['key', int(Math.max(0, Math.min(127, note.pitch)))],
                ['vel', int(Math.max(0, Math.min(127, note.vel ?? 100)))],
            ]));
        });
    }
    arr.tracks.forEach((track, order) => {
        const id = nameOf(track.id ?? track.ref);
        doc.nodes.set(id, node('track', [
            ['name', track.name ? quoteText(track.name) : null],
            ['colour', hexColour(track.color)],
            ['order', int(order)],
            ['mute', track.mute ? '1' : null],
            ['solo', track.solo ? '1' : null],
            ...trackMix(track),
            ['into', track.into ? quoteText(nameOf(track.into)) : null],
            ['shared', track.shared ? '1' : null],
            ['aside', track.aside ? '1' : null],
        ]));
        track.clips.forEach((clip, index) => {
            if (!midi.has(clip.sourceId)) return;
            doc.nodes.set(nameOf(clip.id ?? `${track.id}.c${index}`), node('clip', [
                ['track', quoteText(id)],
                ['source', quoteText(nameOf(clip.sourceId))],
                ['at', int(clip.startTick)],
                ['len', int(Math.max(0, clip.lengthTick))],
                ['start', clip.sourceStart ? int(clip.sourceStart) : null],
                ['round', clip.round ? int(clip.round) : null],
                ['into', clip.into ? int(clip.into) : null],
                ['mute', clip.mute ? '1' : null],
                ['name', clip.name ? quoteText(clip.name) : null],
                ['layer', clip.layerIndex ? formatNumber(clip.layerIndex) : null],
                ['through', clip.through?.length ? quoteText(clip.through.join(' ')) : null],
                ...clipShape(clip),
            ]));
        });
        (track.automation ?? []).forEach((lane, index) => {
            const sets = laneSets(lane, id);
            if (sets) doc.nodes.set(nameOf(lane.id ?? `${track.id ?? track.ref}.a${index}`), node('automation', sets));
        });
    });
    (arr.locations ?? []).forEach((location, index) => {
        doc.nodes.set(nameOf(location.id ?? `l${index}`), node('location', [
            ['type', quoteText(location.kind)],
            ['at', int(location.startTick)],
            ['end', location.endTick !== undefined ? int(location.endTick) : null],
            ['name', location.name ? quoteText(location.name) : null],
        ]));
    });
    const used = new Set(taken ?? []);
    const free = (id: string) => !doc.nodes.has(id) && !used.has(id);
    let head = header && free(header) ? header : 'song';
    for (let n = 2; !free(head); n++) head = `song-${n}`;
    const body = [...doc.nodes];
    doc.nodes = new Map([[head, node('song', [['name', quoteText(arr.name ?? '')], ['ppq', int(arr.ppq ?? PPQ)], ['key', arr.key ? quoteText(arr.key) : null]])], ...body]);
    return doc;
}

/** A track's gain and pan as the song's `track` inputs: unity and the middle are not written. */
function trackMix(track: ArrangementTrack): Array<[string, string | null]> {
    const gain = track.gainDb === undefined ? 1 : gainFromDb(track.gainDb);
    const pan = track.pan === undefined || !Number.isFinite(track.pan) ? 0 : Math.max(-1, Math.min(1, track.pan));
    return [['gain', gain !== 1 ? formatNumber(gain) : null], ['pan', pan !== 0 ? formatNumber(pan) : null]];
}

/** The most a clip's gain may be in the song: four times (+12 dB). */
export const CLIP_GAIN_MAX = 4;

const FADE_SHAPES = new Set<FadeShape>(['linear', 'constantPower', 'fast', 'slow', 'symmetric']);

/** A clip's gain and fades as the song's `clip` inputs: what is as it would be without them is not written. */
function clipShape(clip: ArrangementClip): Array<[string, string | null]> {
    const length = Math.max(0, clip.lengthTick);
    const gain = clip.gain === undefined || !Number.isFinite(clip.gain) ? 1 : Math.max(0, Math.min(CLIP_GAIN_MAX, clip.gain));
    const fade = (edge: ClipFade | undefined, port: string): Array<[string, string | null]> => {
        const ticks = Math.max(0, Math.min(length, Math.round(edge?.lengthTick ?? 0)));
        if (!ticks) return [];
        const shape = edge?.shape && edge.shape !== 'linear' && FADE_SHAPES.has(edge.shape) ? quoteText(edge.shape) : null;
        return [[port, int(ticks)], [`${port}_curve`, shape]];
    };
    const line = clip.envelope?.length ? writePoints(clip.envelope.map(({ tick, gain: by }) => ({ tick: Math.min(length, tick), value: Math.max(0, Math.min(CLIP_GAIN_MAX, by)) }))) : '';
    return [['gain', gain !== 1 ? formatNumber(gain) : null], ['gain_points', line ? quoteText(line) : null], ...fade(clip.fadeIn, 'fade_in'), ...fade(clip.fadeOut, 'fade_out')];
}

/** A fade as the song's clip `n` says it, if it has one. */
function fadeOf(n: CoreNode, port: string): ClipFade | undefined {
    const ticks = num(n, port, 0);
    if (!(ticks > 0)) return undefined;
    const curve = text(n, `${port}_curve`) as FadeShape;
    return FADE_SHAPES.has(curve) && curve !== 'linear' ? { lengthTick: ticks, shape: curve } : { lengthTick: ticks };
}

function read(n: CoreNode, port: string): CoreConst | undefined {
    const text = n.sets.get(port);
    if (text === undefined) return undefined;
    try {
        return parseConst(text);
    } catch {
        return undefined;
    }
}

function num(n: CoreNode, port: string, fallback: number): number {
    const value = read(n, port);
    return value?.type === 'number' && Number.isFinite(value.value) ? value.value : fallback;
}

function text(n: CoreNode, port: string): string {
    const value = read(n, port);
    return value?.type === 'text' ? value.value : '';
}

/** The stretch the song loops, when it has one. */
function loopIn(song: CoreDoc): { startTick: number; endTick: number } | undefined {
    for (const node of song.nodes.values()) {
        if (node.kind === 'location' && text(node, 'type') === 'loop' && num(node, 'end', -1) >= 0) return { startTick: num(node, 'at', 0), endTick: num(node, 'end', 0) };
    }
    return undefined;
}

/** What the arrangement needs from the patch and the transport, beside the song. */
interface SongContext {
    patch: CoreDoc;
    tempoBpm?: number;
    tempos?: SongTempo[];
    timeSignature?: [number, number];
    meters?: SongMeter[];
}

/**
 * The arrangement a song holds, for the page to show and edit. A track's
 * `ref` is the instrument its `timeline.track` node is wired to, and the
 * arrangement's graph lists those instruments, so a track with none shows as
 * having no instrument, as before. The tempo and meter are the transport's.
 * A node's id is the one `keep` gives its name while the name is there (see
 * {@link songNames}), so that the ids the page holds read the same.
 */
export function arrangementFromSong(song: CoreDoc, context: SongContext, keep?: SongNames): Arrangement {
    const of = (kind: string) => [...song.nodes].filter(([, n]) => n.kind === kind);
    const head = of('song')[0]?.[1];
    const names = songNames(song.nodes.keys(), keep);
    // A name the song gives a node otherwise than songId would reads as the id kept for it.
    const ids = songIds(names);
    const idOf = (name: string) => ids.get(name) ?? arrangementId(name);
    // By the song's own names: a name such as `toString` is no source.
    const sources = new Map<string, MidiSource>();
    for (const [id, n] of of('midi')) {
        const name = text(n, 'name');
        sources.set(id, { id: idOf(id), kind: 'midi', name: name || idOf(id), notes: [], lengthTick: num(n, 'len', 3840), ...Object.fromEntries(STRIPS.flatMap((strip) => {
            const line = readPoints(text(n, strip));
            return line?.length ? [[strip, line]] : [];
        })) });
    }
    const sounds = new Map<string, AudioSource>();
    for (const [id, n] of of('audio')) {
        const sound = read(n, 'sound');
        if (sound?.type !== 'blob') continue;
        const source: AudioSource = {
            id: idOf(id),
            kind: 'audio',
            name: text(n, 'name') || sound.name || idOf(id),
            assetId: sound.hash,
            frames: num(n, 'frames', 0),
            sampleRate: num(n, 'rate', 48000),
            channels: num(n, 'channels', 1),
            blob: n.sets.get('sound')!,
        };
        const peaks = text(n, 'peaks');
        if (peaks) source.peaks = peaks;
        const bpm = num(n, 'bpm', 0);
        if (bpm > 0) source.naturalBpm = bpm;
        sounds.set(id, source);
    }
    const notes = of('note').map(([id, n]) => ({ id, n, of: text(n, 'of'), at: num(n, 'at', 0), key: num(n, 'key', 60) }));
    notes.sort((a, b) => a.at - b.at || a.key - b.key || (a.id < b.id ? -1 : 1));
    for (const note of notes) {
        const source = sources.get(note.of);
        if (!source) continue;
        source.notes.push({ id: idOf(note.id), tick: note.at, durTick: num(note.n, 'len', 240), pitch: note.key, vel: num(note.n, 'vel', 100) });
    }
    const instruments = new Set<string>();
    const leads = trackLeads(context.patch);
    const tracks: Array<ArrangementTrack & { order: number }> = of('track').map(([id, n]) => {
        const trackId = idOf(id);
        const instrument = leads(id);
        if (instrument) instruments.add(instrument);
        const track: ArrangementTrack & { order: number } = { id: trackId, ref: instrument ?? trackId, clips: [], order: num(n, 'order', 0) };
        const name = text(n, 'name');
        if (name) track.name = name;
        const color = colourHex(read(n, 'colour'));
        if (color) track.color = color;
        if (num(n, 'mute', 0) >= 0.5) track.mute = true;
        if (num(n, 'solo', 0) >= 0.5) track.solo = true;
        const gain = num(n, 'gain', 1);
        if (gain !== 1) track.gainDb = dbFromGain(gain);
        const pan = Math.max(-1, Math.min(1, num(n, 'pan', 0)));
        if (pan !== 0) track.pan = pan;
        const into = text(n, 'into');
        if (into && into !== id && song.nodes.get(into)?.kind === 'track') track.into = idOf(into);
        if (num(n, 'shared', 0) >= 0.5) track.shared = true;
        if (num(n, 'aside', 0) >= 0.5) track.aside = true;
        return track;
    });
    tracks.sort((a, b) => a.order - b.order || (a.id! < b.id! ? -1 : 1));
    const byId = new Map(tracks.map((track) => [songId(track.id!, names), track]));
    for (const [id, n] of of('clip')) {
        const track = byId.get(text(n, 'track'));
        const source = sources.get(text(n, 'source')) ?? sounds.get(text(n, 'source'));
        if (!track || !source) continue;
        const sourceId = source.id;
        const clip: ArrangementClip = { id: idOf(id), sourceId, startTick: num(n, 'at', 0), lengthTick: num(n, 'len', 3840) };
        const start = num(n, 'start', 0);
        if (start) clip.sourceStart = start;
        const round = num(n, 'round', 0);
        if (round >= 1) clip.round = round;
        const into = num(n, 'into', 0);
        if (clip.round && into > 0) clip.into = into;
        if (num(n, 'mute', 0) >= 0.5) clip.mute = true;
        const name = text(n, 'name');
        if (name) clip.name = name;
        const layer = num(n, 'layer', 0);
        if (layer > 0) clip.layerIndex = layer;
        const through = text(n, 'through').split(/\s+/).filter(Boolean);
        if (through.length) clip.through = through;
        const gain = num(n, 'gain', 1);
        if (gain !== 1) clip.gain = gain;
        const line = readPoints(text(n, 'gain_points'));
        if (line?.length) clip.envelope = line.map(({ tick, value }) => ({ tick, gain: value }));
        const fadeIn = fadeOf(n, 'fade_in');
        if (fadeIn) clip.fadeIn = fadeIn;
        const fadeOut = fadeOf(n, 'fade_out');
        if (fadeOut) clip.fadeOut = fadeOut;
        track.clips.push(clip);
    }
    for (const track of tracks) track.clips.sort((a, b) => a.startTick - b.startTick || (a.id! < b.id! ? -1 : 1));
    // Lanes, in the order of their ids: the song keeps no other.
    for (const [id, n] of of('automation').sort(([a], [b]) => (a < b ? -1 : 1))) {
        const track = byId.get(text(n, 'track'));
        const target = text(n, 'target');
        const points = readPoints(text(n, 'points'));
        // A lane whose points the page cannot read is not shown, and so is kept as it is (see hiddenNodes).
        if (!track || !target || !points) continue;
        const lane: AutomationLane = { id: idOf(id), ref: laneRef(target, track), param: 0, points };
        if (text(n, 'state') === 'Off') lane.state = 'Off';
        if (text(n, 'interp') === 'Linear') lane.interp = 'Linear';
        (track.automation ??= []).push(lane);
    }
    const locations: Location[] = of('location').filter(([, n]) => LOCATION_KINDS.has(text(n, 'type') as LocationKind)).map(([id, n]) => {
        const kind = text(n, 'type') as LocationKind;
        const location: Location = { id: idOf(id), name: text(n, 'name'), kind, startTick: num(n, 'at', 0) };
        const end = num(n, 'end', -1);
        if (end >= 0) location.endTick = end;
        return location;
    });
    const arr: Arrangement = {
        name: head ? text(head, 'name') : '',
        tempoBpm: context.tempoBpm ?? 120,
        ppq: head ? num(head, 'ppq', PPQ) : PPQ,
        timeSignature: context.timeSignature ?? [4, 4],
        graph: instrumentGraph(instruments, context.patch),
        tracks: tracks.map(({ order: _order, ...track }) => track),
    };
    const all: Source[] = [...sources.values(), ...sounds.values()];
    const key = head && text(head, 'key');
    if (key) arr.key = key;
    if (context.tempos) arr.tempos = context.tempos;
    if (context.meters) arr.meters = context.meters;
    if (all.length) arr.sources = Object.fromEntries(all.map((source) => [source.id, source]));
    if (locations.length) arr.locations = locations;
    return arr;
}

/**
 * What each track of a song leads to in `patch`, by its song node id: the
 * microphone whose sound goes through it, else the recorder its `start` leads
 * to (a track that records sound shows its recorder: it is an audio track, see
 * {@link trackRecorder}), else the instrument its `notes` get to
 * ({@link playedBy}), else where its sounds go. The wires are read once for all
 * the tracks.
 */
function trackLeads(patch: CoreDoc): (node: string, only?: 'notes') => string | null {
    const targets = new Map<string, string>();
    const starts = new Map<string, string>();
    const heard = new Map<string, string>();
    for (const [to, from] of patch.wires) {
        const [target, port] = splitRef(to);
        if (port === 'sound' && !isGroupNode(patch, target)) heard.set(target, splitRef(from)[0]);
        if (!targets.has(from)) targets.set(from, target);
        if (port === 'start' && !starts.has(from) && patch.nodes.get(target)?.kind === RECORDER_KIND) starts.set(from, target);
    }
    const out = wiresOut(patch);
    const plays = (node: string) => playedBy(out, node)[0];
    return (node, only) => (only ? plays(node) : heard.get(node) ?? starts.get(`${node}.start`) ?? plays(node) ?? targets.get(`${node}.audio`)) ?? null;
}

/** The arrangement's graph: the instruments its tracks lead to. */
function instrumentGraph(instruments: Iterable<string>, patch: CoreDoc): Arrangement['graph'] {
    return { nodes: [...instruments].map((ref) => ({ ref, type: patch.nodes.get(ref)?.kind ?? ref })), connections: [] };
}

/**
 * The tracks' refs (by arrangement id) and the graph {@link arrangementFromSong}
 * reads from `song` and `patch`, reading only the tracks: what a change of
 * the patch can change. `names` are the song's own (see {@link songNames}),
 * as the song followed has them.
 */
export function trackBindings(song: CoreDoc, patch: CoreDoc, names: SongNames): { refs: Map<string | undefined, string>; graph: Arrangement['graph'] } {
    const ids = songIds(names);
    const leads = trackLeads(patch);
    const instruments = new Set<string>();
    const refs = new Map<string | undefined, string>();
    for (const [id, n] of song.nodes) {
        if (n.kind !== 'track') continue;
        const trackId = ids.get(id) ?? arrangementId(id);
        const instrument = leads(id);
        if (instrument) instruments.add(instrument);
        refs.set(trackId, instrument ?? trackId);
    }
    return { refs, graph: instrumentGraph(instruments, patch) };
}

// ---- what the arrangement does not show -------------------------------------------

/**
 * The nodes of a song that the arrangement does not show, by id: a kind it
 * does not know, a note whose `of` names no `midi` node, a clip whose track
 * or source is not there, a location of a type it has no mark for, and a
 * lane whose track is not there, that names no target or whose points it
 * cannot read. They
 * are not the page's to change: an edit from the arrangement keeps them as
 * they are (see `keepHidden`).
 */
export function hiddenNodes(song: CoreDoc): Map<string, CoreNode> {
    const hidden = new Map<string, CoreNode>();
    const is = (id: string, kind: string) => song.nodes.get(id)?.kind === kind;
    const sounding = (id: string) => {
        const source = song.nodes.get(id);
        return source?.kind === 'audio' && read(source, 'sound')?.type === 'blob';
    };
    for (const [id, n] of song.nodes) {
        let shown: boolean;
        switch (n.kind) {
            case 'song':
            case 'track':
            case 'midi':
                shown = true;
                break;
            case 'audio':
                shown = sounding(id);
                break;
            case 'note':
                shown = is(text(n, 'of'), 'midi');
                break;
            case 'clip':
                shown = is(text(n, 'track'), 'track') && (is(text(n, 'source'), 'midi') || sounding(text(n, 'source')));
                break;
            case 'location':
                shown = LOCATION_KINDS.has(text(n, 'type') as LocationKind);
                break;
            case 'automation':
                shown = is(text(n, 'track'), 'track') && text(n, 'target') !== '' && readPoints(text(n, 'points')) !== null;
                break;
            default:
                shown = false;
        }
        if (!shown) hidden.set(id, n);
    }
    return hidden;
}

/**
 * The song `want` (written from the arrangement) with the nodes of `had`
 * that the arrangement did not show added back as they were, so that the
 * difference sent removes and changes only what the page wrote or showed.
 * A node the arrangement writes under the same id is the arrangement's.
 */
export function keepHidden(want: CoreDoc, had: CoreDoc): CoreDoc {
    const hidden = hiddenNodes(had);
    if (!hidden.size) return want;
    const kept = cloneDoc(want);
    for (const [id, n] of hidden) if (!kept.nodes.has(id)) kept.nodes.set(id, { kind: n.kind, sets: new Map(n.sets) });
    return kept;
}

/**
 * `want` with each track's `gain` as `had` holds it where the two read as
 * the same decibels: the arrangement keeps a track's gain in dB, to a
 * hundredth, so a gain the song holds (an output's volume carried in, or
 * one an agent wrote) would otherwise be rewritten a little off itself by a
 * change of anything else.
 */
export function keepGains(want: CoreDoc, had: CoreDoc): CoreDoc {
    let kept: CoreDoc | null = null;
    for (const [id, n] of want.nodes) {
        if (n.kind !== 'track') continue;
        const was = had.nodes.get(id);
        const before = was?.kind === 'track' ? was.sets.get('gain') : undefined;
        const after = n.sets.get('gain');
        if (before === undefined || after === undefined || before === after) continue;
        const read = (text: string) => dbFromGain(Number(text));
        if (read(before) !== read(after)) continue;
        kept ??= cloneDoc(want);
        kept.nodes.get(id)!.sets.set('gain', before);
    }
    return kept ?? want;
}

// ---- differences --------------------------------------------------------------

/**
 * The ops that make the song `from` into `to`, as the engine takes them
 * (without the `song ` in front): a node that went is deleted, a new one
 * made, and a changed one set and unset value by value.
 */
export function songOps(from: CoreDoc, to: CoreDoc): string[] {
    const lines: string[] = [];
    for (const id of from.nodes.keys()) if (!to.nodes.has(id)) lines.push(`del ${id}`);
    for (const [id, want] of to.nodes) {
        const had = from.nodes.get(id);
        const made = () => [`node ${id} ${want.kind}`, ...[...want.sets].map(([port, value]) => `${port}=${value}`)].join(' ');
        if (!had) {
            lines.push(made());
            continue;
        }
        if (had.kind !== want.kind) {
            lines.push(`del ${id}`, made());
            continue;
        }
        for (const [port, value] of want.sets) if (!sameConst(had.sets.get(port), value)) lines.push(`set ${id}.${port} ${value}`);
        for (const port of had.sets.keys()) if (!want.sets.has(port)) lines.push(`unset ${id}.${port}`);
    }
    return lines;
}

/** Whether two songs hold the same, whatever order their nodes came in and however their numbers were written. */
export function sameSong(a: CoreDoc, b: CoreDoc): boolean {
    return songOps(a, b).length === 0;
}

/** How long after the first of its lines all that waits is said: the engine tells them one after another. */
const WAITS_SAID_MS = 20;

/** The tracks that `ops` of the song change, by their names there: whether they come in or go out, and else that they play something else. */
export function tracksIn(song: CoreDoc, ops: readonly CoreOp[]): [track: string, how: boolean | 'anew'][] {
    const made = new Map(ops.flatMap((op) => (op.op === 'node' ? [[op.id, op] as const] : [])));
    const nodeOf = (id: string): CoreNode | undefined => song.nodes.get(id) ?? (made.has(id) ? { kind: made.get(id)!.kind, sets: new Map(made.get(id)!.sets) } : undefined);
    const clips = new Map<string, Set<string>>();
    for (const id of [...song.nodes.keys(), ...made.keys()]) {
        const one = nodeOf(id)!;
        if (one.kind === 'clip') clips.set(text(one, 'source'), (clips.get(text(one, 'source')) ?? new Set()).add(text(one, 'track')));
    }
    const tracks = new Map<string, boolean | 'anew'>();
    for (const op of ops) {
        const [id, port] = op.op === 'set' || op.op === 'unset' ? splitRef(op.ref) : ['id' in op ? op.id : '', ''];
        const one = nodeOf(id);
        if (one?.kind === 'track' && port === 'mute') {
            tracks.set(id, op.op === 'unset' || Number(op.op === 'set' && op.value) < 0.5);
            continue;
        }
        const whose = one?.kind === 'track' ? [id] : one?.kind === 'clip' || one?.kind === 'automation' ? [text(one, 'track')] : one?.kind === 'note' ? clips.get(text(one, 'of')) : clips.get(id);
        for (const track of whose ?? []) if (track && !tracks.has(track)) tracks.set(track, 'anew');
    }
    return [...tracks];
}

// ---- the patch around the song ----------------------------------------------------

function freeId(patch: CoreDoc, base: string, taken: Set<string>): string {
    let id = base;
    for (let n = 2; patch.nodes.has(id) || taken.has(id) || isKeptFree(id); n++) id = `${base}-${n}`;
    taken.add(id);
    return id;
}

/** The input behind the card that lets a part of the keys through: the track of one hand holds what that hand played. */
function handOf(patch: CoreDoc, to: string): string {
    for (let at = to, seen = new Set<string>(); ;) {
        const [node] = splitRef(at);
        const next = [...patch.wires].filter(([, from]) => from === `${node}.notes`).map(([input]) => input);
        if (patch.nodes.get(node)?.kind !== RANGE_KIND || seen.has(node) || next.length !== 1 || !patch.wires.has(at)) return at;
        seen.add(node);
        at = next[0]!;
    }
}

/**
 * Where a new track goes in: before the `notes` input `to` it plays, taking
 * what plays into it already (`from`, the keys mostly), so it records what is
 * played and plays it back on the same instrument. That is the instrument
 * `ref` names, whether something plays it yet or not, or for a patch's first
 * track the first the keys play. Null when there is none, or a track plays it.
 */
export function playedInstrument(patch: CoreDoc, ref?: string, kinds?: ReadonlyMap<string, Kind>): { from?: string; to: string; by: string } | null {
    const named = ref === undefined ? undefined : patch.nodes.get(ref);
    /** What is heard of the notes `node` gets: itself, where it only hands them on what plays them. */
    const heard = (node: string) => playedBy(wiresOut(patch), node)[0] ?? node;
    if (named) {
        const by = heard(ref!);
        const to = handOf(patch, notesInto({ patch, kinds }, ref!));
        const from = patch.wires.get(to);
        if (from) return patch.nodes.get(splitRef(from)[0])?.kind === TRACK_KIND ? null : { from, to, by };
        return kinds?.get(named.kind)?.in.some((port) => port.name === 'notes' && port.flow === 'event') ? { to, by } : null;
    }
    if ([...patch.nodes.values()].some((n) => n.kind === TRACK_KIND)) return null;
    for (const [to, from] of patch.wires) {
        const [source, port] = splitRef(from);
        if (port === 'notes' && INPUT_KINDS.some((kind) => patch.nodes.get(source)?.kind === kind)) return { from, to, by: heard(source) };
    }
    return null;
}

/** The sound of a microphone: both sides where those are used. */
export const heardOf = (patch: CoreDoc, input: string): string => `${input}.${[...patch.wires.values()].includes(`${input}.stereo`) ? 'stereo' : 'audio'}`;

/**
 * The patch ops that lead what the microphone `input` hears through the new
 * track node `id`, and on from there through the track's mix to where the
 * microphone was heard: what is sung now and what was sung before go the same
 * way. One that was not heard stays so, for in a room with its speakers it
 * would howl: only what is kept of it goes into the speaker.
 */
function inputLines(patch: CoreDoc, id: string, input: string, taken: Set<string>, kinds: ReadonlyMap<string, Kind>): string[] {
    const from = heardOf(patch, input);
    const heard = [...patch.wires].filter(([to, by]) => {
        const [target, port] = splitRef(to);
        return by === from && (patch.nodes.get(target)?.kind === TRACK_OUT_KIND ? port === 'audio' : soundOutFrom(patch, [target], kinds) !== null);
    }).map(([to]) => to);
    const lines = [`wire ${from} -> ${id}.sound`];
    if (!heard.length) return [...lines, `set ${id}.monitor 0`, ...heardLines(patchAfter(patch, lines), id, `${id}.audio`, kinds, taken)];
    const mix = mixLines(patch, id, `${id}.audio`, taken);
    return [...lines, ...mix.lines, ...heard.flatMap((to) => [`unwire ${to}`, `wire ${mix.after} -> ${to}`])];
}

/** The track that takes the sound of the microphone `input` already. */
const recordedBy = (patch: CoreDoc, input: string): string | undefined => [...patch.wires].flatMap(([to, from]) => (to.endsWith('.sound') && splitRef(from)[0] === input ? [splitRef(to)[0]] : []))[0];

/** Why no new track can play the node `ref`, or keep what the microphone `ref` hears, or null when one can. */
export function whyNoTrack(patch: CoreDoc, ref: string, kinds: ReadonlyMap<string, Kind>): string | null {
    const node = patch.nodes.get(ref);
    if (!node) return `there is no node ${ref} for a track to play`;
    if (node.kind === AUDIO_IN_KIND) {
        const track = recordedBy(patch, ref);
        return track === undefined ? null : `${ref} is recorded by the track ${track} already, one take over the other`;
    }
    if (playedInstrument(patch, ref, kinds)) return null;
    return patch.wires.has(`${ref}.notes`) ? `${ref} is played by a track already` : `${ref} takes no notes: a track plays an instrument, such as instrument.piano or instrument.drums`;
}

/** The op that adds a transport, held until played, at the song's tempo and meter. */
function transportLine(id: string, arr: Arrangement): string {
    const [perBar, unit] = arr.timeSignature ?? [4, 4];
    return `node ${id} ${TRANSPORT_KIND} autoplay=0 bpm=${formatNumber(arr.tempoBpm)} per_bar=${int(perBar)} unit=${int(unit)}${arr.tempos || arr.meters ? ` map=${quoteText(mapText(arr))}` : ''}`;
}

/**
 * The patch ops that let the arrangement's tracks be heard: for each track
 * with no `timeline.track` node of its id, that node, a voice it plays and its
 * strip, a pan and an output of the voice's own (the patch hears the sum of
 * its outputs), which the node's `gain`, `pan` and `muted` drive; and a
 * transport, held until played, at the arrangement's tempo and meter, when
 * the patch has none. A track's clock is wired to the transport's beat, so a
 * patch with several transports still compiles. `asked` are tracks already
 * asked for: they are not asked again. A helper never takes a track's id. The
 * track takes the instrument its `ref` names, and the first of a patch the one
 * the keys play already, instead of a voice of its own
 * ({@link playedInstrument}); its mix is on that instrument's own sound, so
 * the speaker's level stays the hand's. A track whose `ref` is a microphone
 * takes its sound ({@link inputLines}).
 */
export function trackPatchLines(arr: Arrangement, patch: CoreDoc, asked: ReadonlySet<string>, names?: SongNames, kinds?: ReadonlyMap<string, Kind>): { lines: string[]; tracks: string[] } {
    const lines: string[] = [];
    const tracks: string[] = [];
    const taken = new Set(arr.tracks.map((track) => songId(track.id ?? track.ref, names)));
    const joined = new Set<string>();
    let transport = firstTransport(patch);
    for (const track of arr.tracks) {
        const id = songId(track.id ?? track.ref, names);
        if (asked.has(id)) continue;
        const there = patch.nodes.get(id);
        if (there?.kind === TRACK_KIND) continue;
        if (there) continue; // Another node has its id: the track stays silent, and the lane says it has no instrument.
        if (!transport) {
            transport = freeId(patch, 'transport', taken);
            lines.push(transportLine(transport, arr));
        } else if (!tracks.length && patch.nodes.get(transport)?.sets.get('autoplay') === undefined && ![...patch.nodes.values()].some(({ kind }) => kind === TRACK_KIND)) {
            // A clock that was there for something else plays as soon as the patch is opened. A song waits for Play.
            lines.push(`set ${transport}.autoplay 0`);
        }
        // A group plays what its tracks do: they are led into it once it is there. So is what goes to an effect they share.
        if (track.shared || isGroup(arr.tracks, track.id ?? track.ref)) {
            lines.push(`node ${id} ${TRACK_KIND}`, `wire ${transport}.beat -> ${id}.clock`);
            tracks.push(id);
            continue;
        }
        if (patch.nodes.get(track.ref)?.kind === AUDIO_IN_KIND && !recordedBy(patch, track.ref) && !joined.has(track.ref)) {
            joined.add(track.ref);
            const made = [`node ${id} ${TRACK_KIND}`, `wire ${transport}.beat -> ${id}.clock`];
            lines.push(...made, ...inputLines(patchAfter(patch, made), id, track.ref, taken, kinds ?? new Map()));
            tracks.push(id);
            continue;
        }
        const played = !track.voice && (tracks.length === 0 || patch.nodes.has(track.ref)) ? playedInstrument(patch, track.ref, kinds) : null;
        if (played && !joined.has(played.to)) {
            joined.add(played.to);
            lines.push(
                `node ${id} ${TRACK_KIND}`,
                `wire ${transport}.beat -> ${id}.clock`,
                ...(played.from ? [`wire ${played.from} -> ${id}.input`, `unwire ${played.to}`] : []),
                `wire ${id}.notes -> ${played.to}`,
                ...busLines(patch, id, played.by, taken, kinds),
            );
            // What else the same keys play is played by the track too: it sounds again as it was played.
            for (const other of played.from ? track.also ?? [] : []) {
                const to = notesInto({ patch, kinds }, other);
                if (patch.wires.get(to) !== played.from || joined.has(to)) continue;
                joined.add(to);
                lines.push(`unwire ${to}`, `wire ${id}.notes -> ${to}`, ...busLines(patch, id, other, taken, kinds));
            }
            tracks.push(id);
            continue;
        }
        lines.push(`node ${id} ${TRACK_KIND}`, `wire ${transport}.beat -> ${id}.clock`);
        // Sounds need no voice: it comes with the first notes. An instrument of its own comes with its card.
        if (!track.voice && !onlySounds(arr, track)) lines.push(...voiceLines(patch, id, track, taken));
        tracks.push(id);
    }
    return { lines, tracks };
}

const holds = (arr: Arrangement, track: ArrangementTrack, kind: Source['kind']): boolean => track.clips.some((clip) => arr.sources?.[clip.sourceId]?.kind === kind);

/** Whether all there is on a track is sound. */
const onlySounds = (arr: Arrangement, track: ArrangementTrack): boolean => holds(arr, track, 'audio') && !holds(arr, track, 'midi');

/** Whether the track node `id` plays the voice it was given here ({@link voiceLines}): nobody asked for that one, so it goes with its track. */
const hasOwnVoice = (patch: CoreDoc, id: string): boolean => patch.wires.get(`${id}-voice.notes`) === `${id}.notes`;

/** The patch ops that give the track node `id` a voice to play its notes, and that voice a strip. */
function voiceLines(patch: CoreDoc, id: string, track: ArrangementTrack, taken: Set<string>): string[] {
    const voice = freeId(patch, `${id}-voice`, taken);
    const pan = freeId(patch, `${id}-pan`, taken);
    const out = freeId(patch, `${id}-out`, taken);
    // A lane of the track on `<track>-filter.<input>` asks for that filter
    // on its strip, after the voice (a starter's lift: Paper Sketch).
    const filter = `${id}-filter`;
    const filtered = !patch.nodes.has(filter) && !taken.has(filter)
        && (track.automation ?? []).some((lane) => lane.ref.startsWith(`${filter}.`));
    if (filtered) taken.add(filter);
    return [
        `node ${voice} ${TRACK_VOICE_KIND}`,
        `node ${pan} ${STRIP_PAN_KIND}`,
        `node ${out} ${TRACK_OUT_KIND}`,
        `wire ${id}.notes -> ${voice}.notes`,
        ...(filtered
            ? [`node ${filter} ${STRIP_FILTER_KIND}`, `wire ${voice}.audio -> ${filter}.audio`, `wire ${filter}.audio -> ${pan}.audio`]
            : [`wire ${voice}.audio -> ${pan}.audio`]),
        `wire ${pan}.audio -> ${out}.audio`,
        `wire ${id}.gain -> ${out}.volume`,
        `wire ${id}.muted -> ${out}.mute`,
        `wire ${id}.pan -> ${pan}.pan`,
    ];
}

/**
 * The patch ops that take the track node `id` out as if it had never been put
 * in: what played into it plays its instrument itself, and a sound that went
 * through its mix goes on without. Its instrument, and an output of its own,
 * stay: they are on the canvas.
 */
export function untrackLines(patch: CoreDoc, id: string): string[] {
    if (patch.nodes.get(id)?.kind !== TRACK_KIND) return [];
    const strips = new Set([...patch.wires].filter(([, from]) => from === `${id}.pan` || from === `${id}.level`).map(([to]) => splitRef(to)[0]));
    /** A microphone that was heard through it is heard without it. */
    const monitored = Number(patch.nodes.get(id)?.sets.get('monitor') ?? 1) >= 0.5;
    /** What an output of what goes stands for: where its signal comes from. */
    const source = (from: string): string | undefined => {
        const [node, port] = splitRef(from);
        if (node === id) return port === 'notes' ? patch.wires.get(`${id}.input`) : monitored ? patch.wires.get(`${id}.sound`) : undefined;
        if (!strips.has(node)) return from;
        const into = patch.wires.get(`${node}.audio`);
        return into && source(into);
    };
    const lines: string[] = [];
    for (const [to, from] of patch.wires) {
        const target = splitRef(to)[0];
        if (target === id || strips.has(target)) continue;
        const before = source(from);
        if (before && before !== from) lines.push(`unwire ${to}`, `wire ${before} -> ${to}`);
    }
    lines.push(`del ${id}`, ...[...strips].map((strip) => `del ${strip}`));
    return [...lines, ...tidyLines(patch, lines)];
}

/** The ops that take away the transport the tracks `gone` were the last to listen to, which would come out on the canvas now. One that has a place there stays. */
export function idleTransportLines(patch: CoreDoc, layout: CoreDoc, gone: ReadonlySet<string>): string[] {
    const hidden = backstage(patch);
    const heard = new Set([...patch.wires].filter(([to]) => !gone.has(splitRef(to)[0])).map(([, from]) => splitRef(from)[0]));
    const left = new Set([...patch.wires].filter(([to]) => gone.has(splitRef(to)[0])).map(([, from]) => splitRef(from)[0]));
    return [...patch.nodes].flatMap(([id, { kind }]) => (kind === TRANSPORT_KIND && hidden.has(id) && left.has(id) && !heard.has(id) && !layout.nodes.has(id) ? [`del ${id}`] : []));
}

// ---- recording ----------------------------------------------------------------------

/** The kinds a track hears live through its `input`, the hardware's first. */
const INPUT_KINDS = ['midi.in', 'keys.in'] as const;

/** The tracks of the arrangement whose `timeline.track` node is armed, by arrangement id. */
export function armedTracks(patch: CoreDoc): string[] {
    const armed: string[] = [];
    for (const [id, n] of patch.nodes) {
        if (n.kind !== TRACK_KIND) continue;
        const value = read(n, 'arm');
        if (value?.type === 'number' && value.value >= 0.5) armed.push(idOfName(id));
    }
    return armed.sort();
}

/**
 * The patch ops that arm the track node `node` or disarm it. Armed, a track
 * hears what is wired into its `input`; when nothing is, the patch's first
 * `midi.in`, else its first `keys.in`, is wired there, and when it has
 * neither a `keys.in` is made for it, which the page's keys and piano play.
 */
export function armLines(patch: CoreDoc, node: string, on: boolean): string[] {
    if (!on) return [`set ${node}.arm 0`];
    const lines: string[] = [];
    if (!patch.wires.has(`${node}.input`)) {
        let source: string | undefined;
        for (const kind of INPUT_KINDS) {
            source = [...patch.nodes].find(([, n]) => n.kind === kind)?.[0];
            if (source) break;
        }
        if (!source) {
            source = freeId(patch, 'keys', new Set());
            lines.push(`node ${source} keys.in`);
        }
        lines.push(`wire ${source}.notes -> ${node}.input`);
    }
    lines.push(`set ${node}.arm 1`);
    return lines;
}

/** The `audio.recorder` that records the sound of the track node `node`: the one its `start` leads to. */
export function trackRecorder(patch: CoreDoc, node: string): string | null {
    for (const [to, from] of patch.wires) {
        const [target, port] = splitRef(to);
        if (from === `${node}.start` && port === 'start' && patch.nodes.get(target)?.kind === RECORDER_KIND) return target;
    }
    return null;
}

/**
 * The patch ops that make the track node `node` record sound, or disarm
 * it. Armed, each pass it records is recorded by an `audio.recorder` that
 * its `start` and `stop` lead to, fed by the microphone the track is of or
 * the patch's first `audio.in` (one is made when there is none), and the
 * track's own sound is heard
 * ({@link soundLines}); what is there already is kept. A recorder
 * holds ten minutes, the longest pass it records. A page's engine leaves the
 * sound of a pass out: a track that takes a microphone there needs no recorder
 * (`recorder` false), for what it hears is kept from the ink (`song/playInk.ts`).
 */
export function armAudioLines(patch: CoreDoc, node: string, on: boolean, kinds: ReadonlyMap<string, Kind> = new Map(), recorder = true): string[] {
    if (!on) return [`set ${node}.arm 0`];
    const lines: string[] = [];
    const taken = new Set<string>();
    if (!trackRecorder(patch, node) && (recorder || !patch.wires.has(`${node}.sound`))) {
        const first = [...patch.nodes].find(([, n]) => n.kind === AUDIO_IN_KIND)?.[0];
        const mic = first ?? freeId(patch, 'mic', taken);
        if (!first) lines.push(`node ${mic} ${AUDIO_IN_KIND}`);
        const rec = freeId(patch, `${node}-rec`, taken);
        lines.push(
            `node ${rec} ${RECORDER_KIND} seconds=600`,
            `wire ${patch.wires.get(`${node}.sound`) ?? `${mic}.audio`} -> ${rec}.audio`,
            `wire ${node}.start -> ${rec}.start`,
            `wire ${node}.stop -> ${rec}.stop`,
        );
    }
    lines.push(...soundLines(patchAfter(patch, lines), node, kinds, taken), `set ${node}.arm 1`);
    return lines;
}

/**
 * The patch ops that let the sounds on the track node `node` be heard: its
 * `audio` through its mix, a pan and a level of its own, into the speaker on
 * the canvas beside what plays there, or into a new one. None when something
 * hears it already.
 */
export function soundLines(patch: CoreDoc, node: string, kinds: ReadonlyMap<string, Kind>, taken: Set<string> = new Set(), like?: Like): string[] {
    if (patch.nodes.get(node)?.kind !== TRACK_KIND || [...patch.wires.values()].includes(`${node}.audio`)) return [];
    return heardLines(patch, node, `${node}.audio`, kinds, taken, like);
}

/** What a new track is made like. */
interface Like {
    /** The track node, and the sound of it. */
    track: string;
    sound: string;
    /** The effects that clips of the song alone go through. */
    named: ReadonlySet<string>;
    /** Those that the clips of the new track name: each stands where the one it is like does. */
    brings: ReadonlySet<string>;
    /** Is told each effect made, and the one it is like. */
    made: Map<string, string>;
    /** What they are to be called, by the ones they are like. */
    called?: Readonly<Record<string, string>>;
}

/**
 * The patch ops that lead the sound `from` through the mix of the track node
 * `node` to where the sound it is `like` goes, through effects of its own and
 * with as much of it to those that tracks share. Else into the speaker on the
 * canvas, or into a new one.
 */
function heardLines(patch: CoreDoc, node: string, from: string, kinds: ReadonlyMap<string, Kind>, taken: Set<string>, like?: Like): string[] {
    const { effects, to: there } = like ? effectsAlone({ patch, kinds }, like.sound) : { effects: [], to: [] };
    if (like && there.length) {
        const lines: string[] = [];
        let after = patch;
        const say = (more: readonly string[]) => {
            lines.push(...more);
            after = patchAfter(after, more);
        };
        const name = (base: string) => freeId(after, base, taken);
        let sound = from;
        for (const effect of effects) {
            const passes = effectOf(kinds.get(patch.nodes.get(effect)!.kind))!;
            const brought = like.named.has(effect) ? [...like.brings].find((id) => rootOf(id) === rootOf(effect) && !after.nodes.has(id)) : undefined;
            if (like.named.has(effect) && brought === undefined) continue;
            const copy = brought ?? name(like.called?.[effect] ?? copyName(effect));
            like.made.set(copy, effect);
            say([nodeLine(copy, patch.nodes.get(effect)!), `wire ${sound} -> ${copy}.${passes.in.name}`, ...turnedLike(patch, patch, effect, copy, passes.in.name, name)]);
            sound = `${copy}.${passes.out.name}`;
        }
        const mix = mixLines(after, node, sound, taken);
        say(mix.lines);
        // Beside whatever is there: a duck of its own listens to what the first does, and that plays on.
        for (const to of there) say(wireLines(after, kinds, mix.after, to, name, () => true));
        for (const [shared, tracks] of sendsOf(patch)) {
            const [send] = tracks.get(like.track) ?? [];
            if (send) say(sendLines({ patch: after, kinds }, node, shared, send.amount, (base, now) => freeId(now, base, new Set())));
        }
        return lines;
    }
    const hidden = backstage(patch);
    const speaker = [...patch.nodes].find(([id, { kind }]) => kind === TRACK_OUT_KIND && !hidden.has(id))?.[0];
    const out = speaker ?? freeId(patch, 'out', taken);
    const mix = mixLines(patch, node, from, taken);
    const lines = [...(speaker ? [] : [`node ${out} ${TRACK_OUT_KIND}`]), ...mix.lines];
    return [...lines, ...wireLines(patchAfter(patch, lines), kinds, mix.after, heardThrough(patch, out), (base) => freeId(patch, base, taken))];
}

/** What a copy of the effect `id` is called, before a number tells it from others. */
const copyName = (id: string): string => id.replace(/-?\d+$/, '') || id;

/**
 * What another track like `track`, called `name`, has its own of, by what each
 * is like: the instrument `like`, where it gets one, and the effects its sound
 * goes through alone. A clip's own effect goes by the name its clips have it
 * by, in `brought`. Of a track made a moment ago only what it is `coming` with is known.
 */
export function calledLike(patch: CoreDoc, kinds: ReadonlyMap<string, Kind>, { track, like, name, brought, coming, taken }: { track: string; like?: string; name: string; brought: ReadonlyMap<string, string>; coming: readonly string[]; taken: Set<string> }): Record<string, string> {
    const own = (id: string): [string, string] => [id, brought.get(id) ?? freeId(patch, copyName(id), taken)];
    if (coming.some((id) => !patch.nodes.has(id))) return Object.fromEntries(coming.map(own));
    const kind = like === undefined ? undefined : kinds.get(patch.nodes.get(like)?.kind ?? '');
    const sound = kind ? `${like}.${kind.out.find(isSound)?.name ?? 'audio'}` : `${track}.audio`;
    return Object.fromEntries([...(kind ? [[like!, freeId(patch, instrumentId(name), taken)]] : []), ...effectsAlone({ patch, kinds }, sound).effects.map(own)]);
}

/** Whether `lines` still go into the patch as it is: what they make is not there, and what they wire is, with nothing else in its place. */
function fits(patch: CoreDoc, lines: readonly string[]): boolean {
    const after = patchAfter(patch, lines);
    return lines.every((line) => {
        const [word, id] = line.split(' ');
        if (word === 'node') return !patch.nodes.has(id!);
        const wire = line.match(/^wire (\S+) -> (\S+)$/);
        return !wire || [wire[1]!, wire[2]!].every((end) => after.nodes.has(splitRef(end)[0]));
    });
}

/** How much of a track goes to an effect it shares until a hand says otherwise: 12 dB softer than it is. */
const FIRST_SEND = 0.25;

/** The id of an instrument made for a track: the track's name, as an id is written. */
const instrumentId = (name: string): string => name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^[-0-9]+|-+$/g, '') || 'part';

/**
 * The patch ops that give each new track its instrument ({@link ArrangementTrack.voice}),
 * cabled to the speaker through the track's mix, with its card on the canvas. One
 * made `beside` an instrument is heard where that is, and turned by what turns it.
 * An effect that tracks share stands on the track's sound, and the tracks it
 * `hears` from the start let some of theirs go there.
 */
export function instrumentLines(patch: CoreDoc, layout: CoreDoc, tracks: ReadonlyArray<{ node: string; name: string; voice: string; beside?: { track: string; instrument: string }; brings?: ReadonlySet<string>; called?: Readonly<Record<string, string>>; hears?: readonly string[] }>, kinds: ReadonlyMap<string, Kind>, named: ReadonlySet<string> = new Set()): string[] {
    const taken = new Set<string>();
    const lines: string[] = [];
    /** What is made, and what its card has to be told that it is called: it is not called like its track by itself. */
    const made = new Map<string, string | undefined>();
    let after = patch;
    for (const { node, name, voice, beside: like, brings = new Set<string>(), called, hears } of tracks) {
        const kind = kinds.get(voice.split(' ')[0]!);
        const effect = hears && effectOf(kind);
        const leads = effect ? `${node}.audio` : `${node}.notes`;
        if (after.nodes.get(node)?.kind !== TRACK_KIND || [...after.wires.values()].includes(leads)) continue;
        const id = freeId(after, (like && called?.[like.instrument]) ?? instrumentId(name), taken);
        // Made a moment ago, the track may not have been told yet what it plays.
        const beside = like && { ...like, instrument: after.nodes.get(like.instrument)?.kind === TRACK_KIND ? playedBy(wiresOut(after), like.track)[0] ?? like.instrument : like.instrument };
        const into = effect?.in.name ?? kind?.in.find(isNotes)?.name ?? 'notes';
        const sound = effect?.out.name ?? kind?.out.find(isSound)?.name ?? 'audio';
        const one = [`node ${id} ${voice}`, `wire ${leads} -> ${id}.${into}`];
        for (const [to, from] of beside ? after.wires : []) {
            const [turned, port] = splitRef(to);
            if (turned === beside?.instrument && kind?.in.find((input) => input.name === port)?.flow === 'value') one.push(`wire ${from} -> ${id}.${port}`);
        }
        const effects = new Map<string, string>();
        one.push(...heardLines(patchAfter(after, one), node, `${id}.${sound}`, kinds, taken, beside && { track: beside.track, sound: `${beside.instrument}.${sound}`, named, brings, made: effects, called }));
        after = patchAfter(after, one);
        for (const track of hears ?? []) {
            const some = sendLines({ patch: after, kinds }, track, node, FIRST_SEND, (base, patch) => freeId(patch, base, new Set()));
            after = patchAfter(after, some);
            one.push(...some);
        }
        lines.push(...one);
        for (const [effect, like] of [...effects].reverse()) made.set(effect, givenName(layout, like));
        made.set(id, name && kind && (chosenName(kinds, kind, id) ?? kindTitle(kind)) !== name ? name : undefined);
    }
    const [one] = made.keys();
    const size = made.size === 1 ? restingSize({ kinds, patch: after, layout }, after.nodes.get(one!)!.kind, one) : INSTRUMENT_CARD;
    return lines.length ? [...lines, ...cardPlaces(after, layout, [...made.keys()], size, { called: made })] : [];
}

/**
 * The patch ops that take the track nodes `gone` out, those of `withTheirs`
 * with the instrument made for them, and those of `withCards` with the
 * instrument whose card went. One of `shared` goes with its effect, and what
 * others let go there goes nowhere; one made `like` another goes with the
 * effects it got, unless another sound goes through them too.
 */
export function takenOutLines(patch: CoreDoc, layout: CoreDoc, gone: readonly string[], withTheirs: readonly string[] = [], withCards: ReadonlySet<string> = new Set(), shared: { of: readonly string[]; kinds: ReadonlyMap<string, Kind>; like?: readonly string[] } = { of: [], kinds: new Map() }): string[] {
    const lines = idleTransportLines(patch, layout, new Set(gone));
    let after = patch;
    for (const node of gone) {
        const goes = withCards.has(node) || withTheirs.includes(node);
        const reach = goes ? notesReach(wiresOut(after), node) : undefined;
        const theirs = shared.of.includes(node) ? effectsOn(after, shared.kinds, node) : reach ? [...reach.on, ...reach.ends] : [];
        const made = shared.like?.includes(node) ? mixesOf(after, node).flatMap((mix) => {
            const way = wayTo(after, shared.kinds, mix);
            const from = way.pop();
            return from === node || (from !== undefined && theirs.includes(from)) ? way : [];
        }) : [];
        const played = [...made, ...theirs].flatMap((id) => [`del ${id}`, ...((withCards.has(node) || shared.of.includes(node)) && layout.nodes.has(id) ? [`layout del ${id}`] : [])]);
        const one = [...withoutSends(after, node)];
        one.push(...played);
        one.push(...untrackLines(patchAfter(after, one), node));
        after = patchAfter(after, one);
        lines.push(...one);
    }
    return [...lines, ...tidyLines(patch, lines)];
}

/** The effects that stand on the sound of the shared track `node`, the last first. */
const effectsOn = (patch: CoreDoc, kinds: ReadonlyMap<string, Kind>, node: string): string[] => [...new Set(mixesOf(patch, node).flatMap((mix) => wayTo(patch, kinds, mix)))].filter((id) => id !== node);

/** The room the cards of instruments that come in together take, each: the largest is the kit's. */
const INSTRUMENT_CARD = { width: 302, height: 278 };

/** How far cards that come in together stand under one another, up to how tall a column of them, before the next stands beside it. */
const STACKED = 14;
const COLUMN = 440;

/**
 * A place on the canvas for each of the cards `nodes` that has none: in line with the instrument in front of the speaker, under what is there,
 * or in the speaker's own place, which moves on, when that shows the canvas from nearer.
 * The cards that are there without a place of their own keep the one they are seen at: once one card has a place, the rest would stand elsewhere the next time.
 * `sooner` are the lines before these in the same edit: where they put a card, it is not drawn yet.
 */
function cardPlaces(patch: CoreDoc, was: CoreDoc, nodes: readonly string[], { width, height }: { width: number; height: number } = SOUND_TRACK_CARD, { called, sooner = [] }: { called?: ReadonlyMap<string, string | undefined>; sooner?: readonly string[] } = {}): string[] {
    const put = sooner.flatMap((line) => (line.startsWith('layout ') ? [line.slice('layout '.length)] : []));
    const layout = patchAfter(was, put);
    const cards = new Map(cardsAt(null));
    for (const id of put.map((line) => line.split(' ')[1]!.split('.')[0]!)) {
        const place = layout.nodes.get(id)?.sets;
        if (place) cards.set(id, { ...(cards.get(id) ?? (isSoundTrack(patch, id) ? SOUND_TRACK_CARD : INSTRUMENT_CARD)), x: Number(place.get('x')), y: Number(place.get('y')) });
    }
    const stand: CardBox[] = [...cards.values()];
    const apart = width + BESIDE * 2;
    const end = [...cards].find(([id]) => patch.nodes.get(id)?.kind === TRACK_OUT_KIND);
    // What is new goes into the master where there is one, so it stands before that.
    const master = end && masterOf(patch, end[0]);
    const through = master === undefined ? undefined : cards.get(master);
    const [out, speaker] = through ? [master, through] : end ?? [undefined, { x: apart, y: 0, width: 0, height: 0 }];
    const instrument = stand.filter((card) => card.x + card.width <= speaker.x && card.y < speaker.y + speaker.height && speaker.y < card.y + card.height).sort((a, b) => b.x - a.x)[0];
    const x = instrument && instrument.x + width <= speaker.x ? instrument.x : speaker.x - apart;
    const placeless = nodes.filter((node) => (patch.nodes.get(node)?.kind !== TRACK_KIND || isSoundTrack(patch, node)) && !layout.nodes.has(node));
    const inColumn = Math.floor(COLUMN / (height + STACKED));
    const rows = Math.min(inColumn, placeless.length);
    const block = { width: width + apart * (Math.ceil(placeless.length / inColumn) - 1), height: rows * (height + STACKED) - STACKED };
    // Right under the row the speaker stands in, or the nearest free place from there. The first cards of all begin that row.
    const row = stand.filter((card) => card.y < speaker.y + speaker.height && speaker.y <= card.y + card.height);
    const y = row.length ? Math.max(...row.map((card) => card.y + card.height)) + BELOW : speaker.y;
    const under = freePlace({ x: x + width - block.width, y }, block, stand);
    const view = out !== undefined && placeless.length ? canvasInSight() : undefined;
    const aside = view && nextColumn(cards, [out!], { ...under, ...block }, view, pebbleCorner(view));
    const at = aside?.at ?? under;
    // What stands behind the canvas has none, nor do the song's own transport and tracks: they are cards only until all is wired.
    const hidden = backstage(patch, layout);
    const seen = placeless.length ? [...cards].filter(([id]) => {
        const kind = patch.nodes.get(id)?.kind;
        return kind && kind !== TRANSPORT_KIND && kind !== TRACK_KIND && !hidden.has(id) && !layout.nodes.has(id) && !nodes.includes(id);
    }) : [];
    return [
        ...seen.map(([id, card]) => {
            const mode = unkeptMode({ patch, layout }, id);
            return `layout node ${id} place x=${Math.round(card.x)} y=${Math.round(card.y)}${mode === undefined ? '' : ` key=${mode}`}`;
        }),
        ...[...(aside?.moved ?? [])].filter(([id]) => patch.nodes.has(id) && !hidden.has(id)).map(([id, box]) => `layout set ${id}.x ${Math.round(box.x)}`),
        ...placeless.map((node, index) => {
            const column = Math.floor(index / inColumn);
            const name = called?.get(node);
            return `layout node ${node} place x=${Math.round(at.x + block.width - width - apart * column)} y=${Math.round(at.y + (index % inColumn) * (height + STACKED))}${name ? ` text=${quoteText(name)}` : ''}`;
        }),
    ];
}

/** {@link soundLines} for several tracks in one edit, each with its card on the canvas. One that stands beside the song is led to the master. */
export function soundCardLines(patch: CoreDoc, layout: CoreDoc, tracks: ReadonlyArray<{ node: string; aside?: boolean; beside?: string; brings?: ReadonlySet<string>; called?: Readonly<Record<string, string>> }>, kinds: ReadonlyMap<string, Kind>, sooner: readonly string[] = [], named: ReadonlySet<string> = new Set()): string[] {
    const taken = new Set<string>();
    const called = new Map<string, string | undefined>();
    const lines: string[] = [];
    let after = patch;
    for (const { node, aside, beside, brings = new Set<string>(), called: own } of tracks) {
        const made = new Map<string, string>();
        const heard = aside ? besideLines(after, node) : soundLines(after, node, kinds, taken, beside === undefined ? undefined : { track: beside, sound: `${beside}.audio`, named, brings, made, called: own });
        after = patchAfter(after, heard);
        for (const [effect, like] of [...made].reverse()) called.set(effect, givenName(layout, like));
        called.set(node, undefined);
        lines.push(...heard);
    }
    return lines.length ? [...lines, ...cardPlaces(after, layout, [...called.keys()], called.size > tracks.length ? INSTRUMENT_CARD : SOUND_TRACK_CARD, { called, sooner })] : [];
}

/** {@link armAudioLines} with the track's card on the canvas. */
function recordCardLines(session: CoreSession, node: string, on: boolean): string[] {
    const lines = armAudioLines(session.patch, node, on, session.kinds, !inWebCore());
    return [...lines, ...cardPlaces(patchAfter(session.patch, lines), session.layout, [node])];
}

const trackOf = (track: ArrangementTrack) => track.id ?? track.ref;

/** The tracks that go with the instrument they play, as its card was taken off the canvas: a redo takes both out again. */
const goWithTheirs = new Set<string>();

/** What the track node `track` plays, where it plays notes and no sound of its own. */
function playedOnly(patch: CoreDoc, track: string): string[] {
    const out = wiresOut(patch);
    return out(track).some(([output]) => output === 'audio') ? [] : playedBy(out, track);
}

/**
 * Take the tracks of the song that `cards` are of out of it, each with its
 * card: one step of undo. The card of an instrument is its track's when that
 * plays nothing else, and so is that of the effect a track is there for. Returns the cards that were.
 */
export function takeOutTracks(patch: CoreDoc, cards: readonly string[]): Set<string> {
    const nodes = new Set(cards);
    const taken = new Set<string>();
    const tracks = (useArrangementStore.getState().arrangement?.tracks ?? []).filter((track) => {
        const node = songId(trackOf(track));
        const played = track.shared ? effectsOn(patch, useCoreRuntime.getState().binding?.session.kinds ?? new Map(), node) : playedOnly(patch, node);
        const withTheirs = played.length > 0 && played.every((id) => nodes.has(id));
        if (withTheirs) goWithTheirs.add(node);
        const own = nodes.has(node) ? [node] : withTheirs ? played : [];
        for (const card of own) taken.add(card);
        return own.length > 0;
    });
    const { arrangement, apply } = useArrangementStore.getState();
    if (arrangement && tracks.length) apply(removeTracks(arrangement, tracks.map(trackOf)));
    return taken;
}

/** The tracks of `arr` with a clip of sound that they had not in `before`. */
function tracksWithNewSound(arr: Arrangement, before?: Arrangement | null): ArrangementTrack[] {
    const had = new Map((before?.tracks ?? []).map((track) => [trackOf(track), new Set(track.clips.map((clip) => clip.id))]));
    return arr.tracks.filter((track) => track.clips.some((clip) => arr.sources?.[clip.sourceId]?.kind === 'audio' && !had.get(trackOf(track))?.has(clip.id)));
}

/** The tracks of `arr` that held only sounds in `before`, and now have notes. */
function tracksWithFirstNotes(arr: Arrangement, before?: Arrangement | null): ArrangementTrack[] {
    if (!before) return [];
    const sounds = new Set(before.tracks.filter((track) => onlySounds(before, track)).map((track) => track.id));
    return arr.tracks.filter((track) => sounds.has(track.id) && holds(arr, track, 'midi'));
}

/** The click's nodes, as the page makes them: a click that follows the transport, and one heard only while counting in. */
interface ClickNodes {
    click?: string;
    clickOut?: string;
    count?: string;
    countOut?: string;
}

/** The nodes the page's click and count-in use, found by what they are wired to. */
export function clickNodes(patch: CoreDoc, transport: string | null): ClickNodes {
    const found: ClickNodes = {};
    const outOf = (node: string) => {
        for (const [to, from] of patch.wires) if (from === `${node}.audio` && patch.nodes.get(splitRef(to)[0])?.kind === TRACK_OUT_KIND) return splitRef(to)[0];
        return undefined;
    };
    for (const [id, n] of patch.nodes) {
        if (n.kind !== 'audio.click') continue;
        const level = patch.wires.get(`${id}.level`);
        if (transport && level === `${transport}.counting`) {
            if (!found.count) Object.assign(found, { count: id, countOut: outOf(id) });
        } else if (!level && !patch.wires.has(`${id}.click`) && !found.click) {
            Object.assign(found, { click: id, clickOut: outOf(id) });
        }
    }
    return found;
}

function muted(patch: CoreDoc, node: string | undefined): boolean {
    const value = node ? read(patch.nodes.get(node) ?? { kind: '', sets: new Map() }, 'mute') : undefined;
    return value?.type === 'number' && value.value >= 0.5;
}

/** The click among what is switched: no node has a dot in its name. */
const CLICK = '.click';

/** Whether the page's click is heard while playing. */
export function clickOn(patch: CoreDoc, transport: string | null): boolean {
    const nodes = clickNodes(patch, transport);
    return Boolean(nodes.click && nodes.clickOut && !muted(patch, nodes.clickOut));
}

/**
 * The patch ops that turn the click on or off, making its nodes the first
 * time: an `audio.click` that follows the transport, into an `audio.out` of
 * its own, muted when the click is off; and an `audio.click` whose level is
 * the transport's `counting`, into another output, heard only while the
 * transport counts in and the click is off, so a count-in is always heard
 * and never twice.
 */
export function clickLines(patch: CoreDoc, transport: string, on: boolean): string[] {
    const lines: string[] = [];
    const taken = new Set<string>();
    const nodes = clickNodes(patch, transport);
    let { click, clickOut, count, countOut } = nodes;
    if (!click) {
        click = freeId(patch, 'click', taken);
        lines.push(`node ${click} audio.click`);
    }
    if (!clickOut) {
        clickOut = freeId(patch, `${click}-out`, taken);
        lines.push(`node ${clickOut} ${TRACK_OUT_KIND}`, `wire ${click}.audio -> ${clickOut}.audio`);
    }
    if (!count) {
        count = freeId(patch, 'count-in', taken);
        lines.push(`node ${count} audio.click`, `wire ${transport}.counting -> ${count}.level`);
    }
    if (!countOut) {
        countOut = freeId(patch, `${count}-out`, taken);
        lines.push(`node ${countOut} ${TRACK_OUT_KIND}`, `wire ${count}.audio -> ${countOut}.audio`);
    }
    lines.push(`set ${clickOut}.mute ${on ? 0 : 1}`, `set ${countOut}.mute ${on ? 1 : 0}`);
    return lines;
}

// ---- sound files brought into the song -------------------------------------------------

/** What `song sound <hash>` says of a sound kept beside the patch. */
interface SoundFacts {
    hash: string;
    frames: number;
    rate: number;
    channels: number;
    peaks: string;
}

/** Read a `sound <hash> frames=<n> rate=<n> channels=<n> peaks="<hex>"` line (after `sound `). */
export function parseSoundLine(rest: string): SoundFacts | null {
    const m = /^([0-9a-f]{64}) frames=(\d+) rate=(\d+) channels=(\d+) peaks="([0-9a-f]*)"$/.exec(rest.trim());
    if (!m) return null;
    const [frames, rate, channels] = [Number(m[2]), Number(m[3]), Number(m[4])];
    if (!(rate > 0) || !(channels >= 1)) return null;
    return { hash: m[1]!, frames, rate, channels, peaks: m[5]! };
}

/**
 * The audio source a sound kept beside the patch is in the song: named by
 * its bytes (`src:audio:<hash>`, as a recorded take's sound is), so the same
 * file brought in twice, or recorded, is one source.
 */
export function soundSource(facts: SoundFacts, file: string, name: string): AudioSource {
    const source: AudioSource = {
        id: `src:audio:${facts.hash}`,
        kind: 'audio',
        name,
        assetId: facts.hash,
        frames: facts.frames,
        sampleRate: facts.rate,
        channels: facts.channels,
        blob: `blob:${facts.hash}:${file}`,
    };
    if (facts.peaks) source.peaks = facts.peaks;
    return source;
}

/**
 * Make a dropped sound a source the song can play: a file is kept beside the
 * patch first, as it was made (a WAV of it when it is not one the
 * engine reads), then the engine reads the bytes for their length and
 * picture. The source, or why it cannot be.
 */
export async function bringSound(session: CoreSession, what: SoundDrop): Promise<AudioSource | string> {
    let hash: string;
    let file: string;
    let name: string;
    if ('file' in what) {
        const [added] = await addToLibrary(session, [what.file], 'song');
        if (!added) return 'nothing was added';
        if ('why' in added) return added.why;
        const item = useLibraryStore.getState().items[itemIdOf(added.hash)];
        file = item?.relativePath || blobName(what.file.name);
        name = what.name ?? (what.file.name.replace(/\.[^.]+$/, '') || file);
        // A kind of file whose head the core knows, and not what is in it.
        const read = await soundFacts(session, added.hash);
        const ref = typeof read === 'string' ? parseBlobRef(await asSample(session, `blob:${added.hash}:${file}`)) : null;
        hash = ref?.hash ?? added.hash;
        file = ref?.name ?? file;
        if (typeof read !== 'string') useLibraryStore.getState().updateItem(itemIdOf(hash), { duration: read.frames / read.rate });
    } else {
        const given = parseBlobRef(what.blob);
        // The song plays a file as it was made, and a WAV of it where the core does not read that.
        const read = given && await soundFacts(session, given.hash);
        const ref = typeof read === 'string' ? parseBlobRef(await asSample(session, what.blob)) : given;
        if (!ref) return 'not a sound of the library';
        hash = ref.hash;
        file = ref.name || 'sound.wav';
        name = what.name || soundCalled(ref).replace(/\.[^.]+$/, '');
    }
    const facts = await soundFacts(session, hash);
    return typeof facts === 'string' ? facts : soundSource(facts, file, name);
}

/** What the engine said of the sounds that were brought in: a whole song takes it a moment to read. */
const soundsKnown = new WeakMap<CoreSession, Map<string, SoundFacts>>();

/** What the engine says of a sound, or why it cannot play it. */
async function soundFacts(session: CoreSession, hash: string): Promise<SoundFacts | string> {
    let known = soundsKnown.get(session);
    if (!known) soundsKnown.set(session, (known = new Map()));
    const said = known.get(hash);
    if (said) return said;
    const answer = await session.askApart(`song sound ${hash}`);
    if (!answer.ok) return answer.reasons.join('; ') || 'the engine cannot play it in the song';
    const line = answer.lines.find((l) => l.head === 'sound');
    const facts = line ? parseSoundLine(line.rest) : null;
    if (facts?.hash !== hash) return 'the engine said nothing of it';
    known.set(hash, facts);
    return facts;
}

/** The beats a minute of a sound that is a loop, looked for in its name and in what the engine hears in it; 0 for any other. */
async function soundBpm(session: CoreSession, source: AudioSource): Promise<number> {
    if (source.frames > LONGEST_LOOP * source.sampleRate) return 0;
    return loopBpm(source, 0) || loopBpm(source, (await findSong(session, source.assetId, 3000))?.bpm ?? 0);
}

/** Whether the click is on, or a node of the canvas goes with the transport: a sequencer, an arpeggiator. */
function beatHeard(patch: CoreDoc, transport: string | null): boolean {
    return clickOn(patch, transport) || [...patch.wires].some(([to, from]) => {
        const kind = patch.nodes.get(splitRef(to)[0])?.kind;
        return splitRef(from)[0] === transport && kind !== TRACK_KIND && kind !== 'audio.click';
    });
}

// ---- following the engine ------------------------------------------------------------

/** A transport's position in beats as the sample the arrangement's own tempo map puts it on. */
function sampleOf(arr: Arrangement, beats: number): number {
    return tickToSample(buildTempoMap(arr), Math.max(0, beats) * (arr.ppq ?? PPQ));
}

/** The song `read` with the tracks of `made` after its own, or nothing where the two use one name for two things. */
function besides(read: Arrangement, made: Arrangement): Arrangement | null {
    const names = (arr: Arrangement) => [...arr.tracks.flatMap((track) => [trackOf(track), ...track.clips.map((clip) => clip.id)]), ...Object.keys(arr.sources ?? {})];
    const there = new Set(names(read));
    if (names(made).some((name) => there.has(name))) return null;
    return { ...read, tracks: [...read.tracks, ...made.tracks], sources: { ...read.sources, ...made.sources } };
}

/**
 * Follow the song on one session: send what the arrangement changes, take
 * in what others change, and play the song on the patch's transport.
 * Returns the function that stops following.
 */
export function attachCoreSong(session: CoreSession, passOver?: (line: string, undo: string[]) => void): () => void {
    const store = useArrangementStore;
    begunTracks.clear();
    /** The song as the engine holds it once every op sent so far is taken. */
    let sent: CoreDoc = emptyDoc();
    /** Song ops sent here and not answered yet. */
    let inflight = 0;
    /** Stopped following: work queued or awaited before then changes nothing. */
    let disposed = false;
    /** Advanced by each play and pause: a play whose seek is answered after a pause does not play. */
    let playGeneration = 0;
    /** Taking in the engine's song: the change to the arrangement is not an edit to send. */
    let adopting = false;
    /** A song from the engine to take in once the open gesture closes. */
    let waiting = false;
    let loaded = false;
    /** What a hand or an agent wrote before the song of this document was first read, on an arrangement that held nothing. */
    let early: Arrangement | null = null;
    let opening = !store.getState().arrangement?.tracks.length;
    /** Tracks whose nodes were asked for. */
    const asked = new Set<string>();
    /** Those of them whose edit is not answered yet: until it is, the track plays what it was made for. */
    const coming = new Set<string>();
    let status: CoreTransportStatus | null = null;
    let tempoSent: number | null = null;
    /** The tempos and meters of the song that are on their way into the patch, and how many edits of them. */
    let mapSent: string | null = null;
    let mapInflight = 0;
    /** The transport was made for this song and has not said its time yet. */
    let madeHere = false;
    let meterSent: string | null = null;
    let loopSent: string | null = null;
    /** Turns of the loop made here that the engine has not answered yet. */
    let loopInflight = 0;
    /** Whether the transport looped when it last said so, `null` before it did. */
    let loopHeard: boolean | null = null;
    /** The song was just read: whether it loops is what the transport says next. */
    let loopDue = false;
    let queue: Promise<void> = Promise.resolve();
    /** The edits queued, answered and refused, for an export that waits for them. */
    const edits = new EditLog();
    /** Track nodes asked for and not made yet, to arm once they are. */
    const armWhenMade = new Map<string, 'midi' | 'audio'>();
    /** Of those, the ones whose node came, with their arming queued. */
    const armQueued = new Set<string>();
    /** Passes the engine recorded, waiting for their clip to be in the arrangement to get an undo step. */
    let tookWaiting: Array<{ track: string; clip: string; source: string; made: boolean }> = [];
    /** The song's tempo was moved by hand, or by another program, while the engine records: what it takes has no one tempo. */
    let tempoTurned = false;
    /** Sound sources the engine made since its last `took`: a take made the one it names only if it is among them. */
    const soundsMade = new Set<string>();
    /**
     * A fader or pan moved while song ops were on their way: what it moved
     * to is sent once they are answered. This is the arrangement before the
     * first move held back, so that the send sees every track whose mix
     * moved since, and gives a track without a strip its strip.
     */
    let levelsDue: Arrangement | null = null;

    const transportNode = (): string | null => firstTransport(session.patch);

    /** The tempo map the patch's transport has, as its text. */
    const mapThere = (): string => {
        const transport = session.patch.nodes.get(transportNode() ?? '');
        return transport ? text(transport, 'map') : '';
    };

    /** The tempo and the meter of the song and where they change: the patch's, but for what is on its way there. */
    const songTime = (): Omit<SongContext, 'patch'> => {
        const { arrangement: arr } = store.getState();
        if (mapSent !== null || !transportNode()) return { tempoBpm: arr?.tempoBpm, tempos: arr?.tempos, timeSignature: status && !arr?.meters && mapSent === null ? status.meter : arr?.timeSignature, meters: arr?.meters };
        const { tempos, meters } = readMap(mapThere(), arr?.ppq) ?? { tempos: [], meters: [] };
        const [first] = meters;
        // What the transport says is the tempo and the meter at the playhead, which are the song's where it has only one.
        return {
            tempoBpm: tempos[0]?.bpm ?? status?.bpm ?? arr?.tempoBpm, tempos: tidyTempos(tempos),
            timeSignature: first ? [first.beats, first.unit] : status?.meter ?? arr?.timeSignature, meters: tidyMeters(meters, arr?.ppq),
        };
    };

    const context = (): SongContext => ({ patch: session.patch, ...songTime() });

    /** Take in the tempo and meter the patch has, where the song has others. */
    const adoptTime = () => {
        const arr = store.getState().arrangement;
        if (!arr || adopting) return;
        const { tempos, meters, tempoBpm = arr.tempoBpm, timeSignature = [4, 4] } = songTime();
        if (tempoBpm === arr.tempoBpm && timeSignature.join('/') === (arr.timeSignature ?? [4, 4]).join('/') && mapText({ ...arr, tempos, meters }) === mapText(arr)) return;
        const { tempos: _tempos, meters: _meters, ...rest } = arr;
        adopting = true;
        try {
            store.getState().adoptArrangement({ ...rest, tempoBpm, timeSignature, ...(tempos && { tempos }), ...(meters && { meters }) });
        } finally {
            adopting = false;
        }
    };

    /** Take in the engine's song, or wait for the open gesture to close. */
    const adopt = () => {
        const state = store.getState();
        const arr = arrangementFromSong(session.song, context());
        for (const track of arr.tracks) if (coming.has(songId(trackOf(track)))) track.ref = state.arrangement?.tracks.find((own) => trackOf(own) === trackOf(track))?.ref ?? track.ref;
        adopting = true;
        try {
            if (!loaded || !state.arrangement) {
                const read = arr.tracks.length || arr.sources || arr.locations ? arr : null;
                const both = early && (read ? besides(read, early) : early);
                early = null;
                opening = false;
                if (both) {
                    // What was written while the song was on its way is an edit of it, and is sent as one.
                    state.setArrangement(both, { history: 'keep' });
                    loaded = true;
                    waiting = false;
                    follow(cloneDoc(session.song));
                    send(store.getState().arrangement!, arr);
                    return;
                }
                const held = read;
                // The first read is a document opened, not an edit: no undo across it.
                // Read again (the engine was away), it opens nothing: what was done here can still be undone.
                if (!loaded || held) state.setArrangement(held, loaded ? { history: 'keep' } : undefined);
                loaded = true;
                waiting = false;
            } else {
                waiting = !state.adoptArrangement(arr);
            }
            if (!waiting) follow(cloneDoc(session.song));
        } finally {
            adopting = false;
        }
        if (!waiting) settleTakes();
    };

    /** Follow `song`: read anew from the engine, or (with `keep`) written from the arrangement, whose ids stay. */
    function follow(song: CoreDoc, keep?: SongNames) {
        sent = song;
        setSongNames(songNames(song.nodes.keys(), keep));
    }

    const settle = () => {
        if (!disposed && inflight === 0 && !sameSong(session.song, sent)) adopt();
    };

    // Each request is counted until its own answer comes: another client's
    // op, told while ours wait, answers none of ours. Many ops go as few
    // `song ops` requests as their bound allows, each taken all or none: a
    // song of tens of thousands of ops reaches the engine in a dozen.
    const say = (line: string) => sayGroup([line]);
    const sayAll = (lines: readonly string[]) => {
        for (const group of songOpGroups(lines)) sayGroup(group);
    };
    const sayGroup = (ops: readonly string[]) => ask(ops, () => session.songOps(ops));
    /**
     * A loop was laid out in the song, or that was taken back: heard as one
     * change with the loop as it is now, and what plays goes on where it is
     * in the music (`words`, for the transport `node`).
     */
    const sayAlong = (lines: readonly string[], words: string, node: string) => ask(lines, () => session.songAtOnce(songOpGroups(lines), () => {
        tellLoop();
        void session.transport(`along ${words}`, node);
    }));
    const ask = (ops: readonly string[], asking: () => Promise<CoreEditResult>) => {
        inflight += 1;
        const at = edits.queue();
        queue = queue.then(async () => {
            if (disposed) return;
            const answer = await asking();
            inflight = Math.max(0, inflight - 1);
            const why = answer.ok ? undefined : `The song refused an edit: ${answer.reasons.join('; ') || ops.join('; ')}`;
            edits.answer(at, why);
            if (disposed) return;
            if (why) useArrangementStore.setState({ transportError: why });
            if (inflight === 0 && levelsDue) {
                const before = levelsDue;
                levelsDue = null;
                const arr = store.getState().arrangement;
                if (arr) send(arr, before);
            }
            settle();
        });
    };

    /**
     * Edit the patch after what is queued before. Ops made from the patch
     * (`lines` as a function) are made when the edit's turn comes, from the
     * patch as the edits before it left it: two arms asked at once make one
     * input between them, not two.
     */
    /** What undoes a track's leaving of the patch, by its node, with the ones that left in the same step. */
    const wasThere = new Map<string, { with: readonly string[]; lines: string[] }>();
    const effects = new EffectsFollow();
    const patchEdit = (lines: string[] | (() => string[]), then?: (back: string[]) => void, done?: () => void) => {
        if (Array.isArray(lines) && !lines.length) return;
        const at = edits.queue();
        queue = queue.then(() => session.inTurn(async () => {
            if (disposed) return;
            const ops = typeof lines === 'function' ? lines() : lines;
            if (!ops.length) {
                edits.answer(at);
                done?.();
                return;
            }
            // Asked a few ahead of their answers: a hundred tracks' nodes are 1,101 lines.
            const result = await session.edit(ops, passOver, { ahead: EDIT_LINES_AHEAD });
            const why = result.ok ? undefined : `The patch refused: ${result.reasons.join('; ')}`;
            edits.answer(at, why);
            if (disposed) return;
            if (why) useArrangementStore.setState({ transportError: why });
            else then?.(result.undo);
            done?.();
        }));
    };

    /**
     * Give the tracks `ids` (arrangement ids) their strips where they lack
     * one, after what is queued: a track made before the mixer was on the
     * core, whose mix, or a lane of whose gain or pan, is now changed. An output's own volume that the
     * track's gain takes over is put in the song as the track's gain, when
     * the track has none of its own.
     */
    const giveStrips = (ids: readonly string[]) => {
        const names = followedNames();
        let carried: Array<[string, string, number]> = [];
        patchEdit(() => {
            const taken = new Set<string>();
            const lines: string[] = [];
            carried = [];
            for (const id of ids) {
                const node = songId(id, names);
                const edit = stripLines(session.patch, node, taken, session.kinds);
                lines.push(...edit.lines);
                const track = store.getState().arrangement?.tracks.find((item) => (item.id ?? item.ref) === id);
                if (edit.carried !== undefined && track && track.gainDb === undefined) carried.push([id, node, edit.carried]);
            }
            return lines;
        }, () => {
            // A gain set while the edit was on its way (a fader moved) is the
            // one the track keeps: the output's old volume is carried only
            // into a track that still has no gain of its own.
            const now = store.getState().arrangement;
            for (const [id, node, volume] of carried) {
                const track = now?.tracks.find((item) => (item.id ?? item.ref) === id);
                if (!track || track.gainDb !== undefined) continue;
                say(`set ${node}.gain ${formatNumber(Math.max(0, Math.min(4, volume)))}`);
            }
        });
    };

    /** A song that is played before it has a track gets its transport by then, unless one is on its way with a first track. */
    const makeTransport = (arr: Arrangement) => {
        let made = arr;
        patchEdit(() => {
            // The tempo and the meter as they are by then.
            made = store.getState().arrangement ?? arr;
            return transportNode() ? [] : [transportLine(freeId(session.patch, 'transport', new Set()), made)];
        }, () => transportCame(made));
    };

    /** Tell a transport that was just made: it is in the patch a block or two before it runs, and until then it refuses what it is told. */
    const tellNew = async (words: string, node: string, cancelled: () => boolean): Promise<CoreAnswer> => {
        for (const until = performance.now() + STARTS_MS; ;) {
            const answer = await session.transport(words, node);
            if (answer.ok || cancelled() || performance.now() > until) return answer;
            await new Promise((resolve) => { setTimeout(resolve, 5); });
        }
    };

    /** A transport made here started at the tempo and meter of `arr`. */
    const transportCame = (arr: Arrangement) => {
        const node = transportNode();
        if (!node) return;
        tempoSent = arr.tempoBpm;
        meterSent = (arr.timeSignature ?? [4, 4]).join('/');
        if (store.getState().loopEnabled) tellLoop();
    };

    /** Tell the transport the tempo and meter of the song, where they are others than it said. */
    const tellTime = (arr: Arrangement, node: string) => {
        const map = mapText(arr);
        const [perBar, unit] = arr.timeSignature ?? [4, 4];
        const meter = `${perBar}/${unit}`;
        const there = mapSent ?? mapThere();
        // A map written by hand that the song cannot show stays until the song has changes of its own.
        if (map !== there && (map || mapSent !== null || readMap(there, arr.ppq))) {
            mapSent = map;
            mapInflight += 1;
            tempoSent = arr.tempoBpm;
            const begins = [`set ${node}.bpm ${formatNumber(arr.tempoBpm)}`];
            // The first meter goes with the others, and is the one there is without them.
            if (arr.meters || readMap(there, arr.ppq)?.meters.length) {
                meterSent = meter;
                begins.push(`set ${node}.per_bar ${int(perBar)}`, `set ${node}.unit ${int(unit)}`);
            }
            patchEdit(() => [...(map ? [`set ${node}.map ${quoteText(map)}`] : mapThere() ? [`unset ${node}.map`] : []), ...begins], undefined, () => {
                mapInflight -= 1;
                if (mapInflight) return;
                mapSent = null;
                // With one tempo again, the transport says which once it goes at it.
                if (map) adoptTime();
            });
        } else if (!map && status && arr.tempoBpm !== status.bpm && arr.tempoBpm !== tempoSent) {
            tempoSent = arr.tempoBpm;
            void session.transport(`tempo ${formatNumber(arr.tempoBpm)}`, node);
        }
        // In a song that changes its meter, the transport says the one at the playhead.
        if (!arr.meters && status && meter !== status.meter.join('/') && meter !== meterSent) {
            meterSent = meter;
            void session.transport(`meter ${meter}`, node);
        }
    };

    /** What plays goes on where it is in the music when time was put into the song before it, or taken out. */
    const timeCame = (arr: Arrangement): { by: number } | null => {
        const tick = store.getState().currentTick();
        const by = goneTo(arr, tick) - tick;
        return by ? { by } : null;
    };

    /** Send what the arrangement changed: the song, new tracks' nodes, and the tempo, meter and loop. `before` is what it was, for the strips a change of the mix needs */
    const send = (arr: Arrangement, before?: Arrangement | null) => {
        // What the arrangement does not show is kept as it is, not deleted.
        // The ids the arrangement holds stay the names they were read from.
        const names = songNames(sent.nodes.keys(), followedNames());
        const want = keepGains(keepHidden(songFromArrangement(arr, names, songHeader(sent), hiddenNodes(sent).keys()), sent), sent);
        const lines = songOps(sent, want);
        const beats = (ticks: number) => formatNumber(ticks / (arr.ppq ?? PPQ));
        const along = before?.tracks !== arr.tracks && isRolling(status?.state) ? goesAlong(loopIn(sent), loopIn(want)) ?? timeCame(arr) : null;
        const playing = transportNode();
        follow(want, names);
        if (along && playing) sayAlong(lines, 'by' in along ? beats(along.by) : `into ${beats(along.into.startTick)} ${beats(along.into.endTick)}`, playing);
        else sayAll(lines);
        // A track taken out of the song leaves the patch as it was without it.
        const stay = new Set(arr.tracks.map((track) => track.id ?? track.ref));
        const left = (before?.tracks ?? []).filter((track) => !stay.has(trackOf(track)));
        const gone = left.map((track) => songId(trackOf(track), names));
        const withTheirs = left.filter((track) => track.voice || hasOwnVoice(session.patch, songId(trackOf(track), names))).map((track) => songId(trackOf(track), names));
        // The effects that clips alone go through are where the clips are, behind the mix of the track.
        const alongside = before && before.tracks !== arr.tracks ? effectsAlong(before, arr) : undefined;
        const goAlong = () => {
            if (alongside && (alongside.come.length || alongside.go.length)) patchEdit(() => effects.lines(session, alongside, placesOnCanvas()), (lines) => effects.done(alongside, lines, session.patch.wires));
        };
        // Those of a track that goes are taken off it first: an undo has the track before them, cabled as it is without them.
        const goFirst = gone.length > 0 && !alongside?.come.some(({ track }) => !before?.tracks.some((other) => trackOf(other) === track));
        if (goFirst) goAlong();
        if (gone.length) {
            for (const id of gone) asked.delete(id);
            patchEdit(() => handedOn(session, takenOutLines(session.patch, session.layout, gone, withTheirs, goWithTheirs, { of: left.filter((track) => track.shared).map((track) => songId(trackOf(track), names)), like: left.filter((track) => track.beside !== undefined).map((track) => songId(trackOf(track), names)), kinds: session.kinds })), (back) => {
                for (const id of gone) wasThere.set(id, { with: gone, lines: back });
            });
        }
        // One that comes back (an undo) is cabled as it was when it went.
        const had = new Set((before?.tracks ?? []).map((track) => track.id ?? track.ref));
        const returning = before ? [...stay].filter((id) => !had.has(id)).map((id) => songId(id, names)) : [];
        if (returning.length) patchEdit(() => {
            const kept = wasThere.get(returning[0]!);
            for (const id of returning) wasThere.delete(id);
            if (!kept || kept.with.length !== returning.length || !kept.with.every((id) => returning.includes(id)) || !fits(session.patch, kept.lines)) return [];
            // The transport that comes back with them went at another tempo, when the same step had changed that.
            const now = store.getState().arrangement ?? arr;
            const [perBar, unit] = now.timeSignature ?? [4, 4];
            const map = mapText(now);
            const transport = kept.lines.find((line) => line.startsWith('node ') && line.split(' ')[2] === TRANSPORT_KIND)?.split(' ')[1];
            return transport ? [...kept.lines, `set ${transport}.bpm ${formatNumber(now.tempoBpm)}`, `set ${transport}.per_bar ${int(perBar)}`, `set ${transport}.unit ${int(unit)}`, ...(map ? [`set ${transport}.map ${quoteText(map)}`] : kept.lines.some((line) => line.startsWith(`set ${transport}.map `) || (line.startsWith(`node ${transport} `) && line.includes(' map='))) ? [`unset ${transport}.map`] : [])] : kept.lines;
        });
        const askedBefore = new Set(asked);
        const made = trackPatchLines(arr, session.patch, askedBefore, names, session.kinds);
        for (const id of made.tracks) {
            asked.add(id);
            coming.add(id);
            if (!before?.tracks.length) begunTracks.add(id);
        }
        // A change of a track's mix, or of a lane of its gain or pan, is heard through its strip.
        const mixed = before ? [...new Set([...mixChanged(before, arr), ...mixLanesChanged(before, arr)])].filter((id) => !made.tracks.includes(songId(id, names))) : [];
        // A track that begins the song with a sound is made first and gets the sound right after: by its turn it holds it, and needs no voice.
        const asItIsNow = (): Arrangement => {
            const now = store.getState().arrangement;
            const there = new Map(now?.tracks.map((track) => [trackOf(track), track]));
            return { ...arr, sources: now?.sources ?? arr.sources, tracks: arr.tracks.map((track) => ({ ...track, ...there.get(trackOf(track)), ref: track.ref, also: track.also, voice: track.voice, hears: track.hears, called: track.called })) };
        };
        // A new card stands under the instrument, which can be out of sight: behind the timeline, say, which it was asked for on.
        const showCards = (back: string[]) => {
            const made = back.flatMap((line) => /^layout del (\S+)$/.exec(line)?.[1] ?? []).filter((id) => back.includes(`del ${id}`) || session.patch.nodes.get(id)?.kind === TRACK_KIND);
            // With what moved on to make room for it.
            const moved = back.flatMap((line) => /^layout set (\S+)\.x /.exec(line)?.[1] ?? []);
            // A frame later they are drawn as what they are now.
            if (made.length) requestAnimationFrame(() => useCanvasNavigationStore.getState().currentViewNodeId === null && stepBackForCards([...made, ...moved]));
        };
        // A transport made here starts at the song's tempo and meter.
        // Made when its turn comes: of two tracks asked for at once the first brings the transport of both.
        // The instruments made with their tracks come in the same edit, and so do the cables of the sounds they hold by then:
        // no track is seen as a card of its own first, nor the transport that drives it.
        const nodeOf = (track: ArrangementTrack) => songId(trackOf(track), names);
        // The clips of a new track bring effects of their own, those of a clip that has just left its track too.
        const named = new Set([...effectsNamed(before), ...effectsNamed(arr)]);
        const broughtTo = (track: ArrangementTrack) => new Set(track.clips.flatMap((clip) => clip.through ?? []));
        const heardOnCards = (tracks: readonly ArrangementTrack[], sooner: readonly string[] = []) =>
            soundCardLines(patchAfter(session.patch, sooner), session.layout, tracks.map((track) => ({ node: nodeOf(track), aside: track.aside, ...(track.beside === undefined ? {} : { beside: songId(track.beside, names), brings: broughtTo(track), called: track.called }) })), session.kinds, sooner, named);
        const besideOf = (track: ArrangementTrack) => {
            const like = arr.tracks.find((other) => trackOf(other) === track.beside);
            return like && { beside: { track: nodeOf(like), instrument: like.ref }, brings: broughtTo(track), called: track.called };
        };
        const voiced = arr.tracks.flatMap((track) => (track.voice && made.tracks.includes(nodeOf(track)) ? [{ node: nodeOf(track), name: track.name ?? '', voice: track.voice, ...besideOf(track), ...(track.shared ? { hears: (track.hears ?? []).map((id) => songId(id, names)) } : {}) }] : []));
        if (made.tracks.length) patchEdit(() => {
            const now = asItIsNow();
            const { lines } = trackPatchLines(now, session.patch, askedBefore, names, session.kinds);
            if (!transportNode()) madeHere = true;
            const played = voiced.length ? [...lines, ...instrumentLines(patchAfter(session.patch, lines), session.layout, voiced, session.kinds, named)] : lines;
            const sounding = tracksWithNewSound(now).filter((track) => made.tracks.includes(nodeOf(track)));
            return givenToNew(session, sounding.length ? [...played, ...heardOnCards(sounding, played)] : played);
        }, (back) => {
            showCards(back);
            transportCame(arr);
        }, () => {
            for (const id of made.tracks) coming.delete(id);
            refreshBindings();
        });
        const sounding = tracksWithNewSound(arr, before);
        if (sounding.length) patchEdit(() => heardOnCards(sounding), showCards);
        const noted = tracksWithFirstNotes(arr, before);
        if (noted.length) patchEdit(() => givenToNew(session, noted.filter((track) => !trackLeads(session.patch)(nodeOf(track), 'notes')).flatMap((track) => voiceLines(session.patch, nodeOf(track), track, new Set()))));
        // Into another group, or out of one: its sound goes there, after its own mix.
        const were = new Map(before?.tracks.map((track) => [trackOf(track), track.into]));
        const moved = arr.tracks.filter((track) => track.into !== were.get(trackOf(track)));
        const strips = [...new Set([...mixed, ...moved.map(trackOf), ...alongside?.come.map(({ track }) => track) ?? []])];
        if (strips.length) giveStrips(strips);
        if (moved.length) patchEdit(() => groupLines(session, moved.map((track) => ({ node: nodeOf(track), into: track.into === undefined ? undefined : songId(track.into, names) })), (base, patch) => freeId(patch, base, new Set())));
        if (!goFirst) goAlong();
        const node = transportNode();
        if (!node) return;
        tellTime(arr, node);
        if (store.getState().loopEnabled) loopMoved();
    };

    /** From where to where the song loops now, in beats, or nothing while it does not. */
    const loopNow = (): string | undefined => {
        const { arrangement: arr, loopEnabled } = store.getState();
        const loop = loopEnabled ? arr?.locations?.find((location) => location.kind === 'loop' && location.endTick !== undefined) : undefined;
        const ppq = arr?.ppq ?? PPQ;
        return loop && `${formatNumber(loop.startTick / ppq)} ${formatNumber(loop.endTick! / ppq)}`;
    };

    /** Tell the transport the loop as it is now. */
    const tellLoop = () => {
        const node = transportNode();
        if (disposed || !node || !store.getState().arrangement) return;
        const loop = loopNow();
        sayLoop(loop ? `loop ${loop}` : 'loop off', node);
    };

    const sayLoop = (words: string, node: string) => {
        if (words === loopSent) return;
        loopSent = words;
        loopInflight += 1;
        void session.transport(words, node).finally(() => { loopInflight -= 1; });
    };

    /**
     * The loop's switch from the transport: as it is when the song is read
     * (by a page that came back while the engine looped on), and then when
     * someone else turns it. What was turned here is on its way, not news.
     */
    const followLoop = () => {
        if (!status || !loaded) return;
        const news = loopDue || (loopHeard !== null && loopHeard !== status.loop);
        loopHeard = status.loop;
        loopDue = false;
        const { arrangement, loopEnabled } = store.getState();
        if (!news || loopInflight > 0 || loopEnabled === status.loop) return;
        // Without a stretch in the song there is no switch to show.
        if (status.loop && !arrangement?.locations?.some((location) => location.kind === 'loop' && location.endTick !== undefined)) return;
        // The next stretch or switch set here is said, whatever was said before.
        loopSent = null;
        store.setState({ loopEnabled: status.loop, loopOn: status.loop, ...(status.loop && { punchEnabled: false }) });
    };

    /** The loop changed. A transport of an edit on its way is here before the engine runs it, and would refuse to hear of it. */
    const loopMoved = () => {
        if (!edits.busy) {
            tellLoop();
            return;
        }
        loopInflight += 1;
        queue = queue.then(() => {
            loopInflight -= 1;
            tellLoop();
        });
    };

    /**
     * The lines that arm `node`, armed before it came, now that it is here,
     * and it no longer waits; none when it does not wait or is not here. A
     * track waits until those lines are asked for, so that a Record queued
     * before them asks for them first (see `record`).
     */
    const armMade = (node: string): string[] => {
        const as = armWhenMade.get(node);
        if (as === undefined || session.patch.nodes.get(node)?.kind !== TRACK_KIND) return [];
        armWhenMade.delete(node);
        return as === 'audio' ? recordCardLines(session, node, true) : armLines(session.patch, node, true);
    };

    /**
     * What a hand switched whose edit is on its way, by the track's node or
     * `CLICK`: until it is answered the patch still says the switch is as it
     * was, and a second press would go by that.
     */
    const switching = new Map<string, { on: boolean }>();
    const switched = (what: string, on: boolean, lines: () => string[]) => {
        const asked = { on };
        switching.set(what, asked);
        patchEdit(lines, undefined, () => {
            if (switching.get(what) !== asked) return;
            switching.delete(what);
            syncRecording();
        });
    };

    /** What the patch says of recording, and what a hand just asked for: the armed tracks and the click. */
    const syncRecording = () => {
        for (const node of armWhenMade.keys()) {
            if (armQueued.has(node) || session.patch.nodes.get(node)?.kind !== TRACK_KIND) continue;
            armQueued.add(node);
            patchEdit(() => {
                armQueued.delete(node);
                return armMade(node);
            });
        }
        const state = store.getState();
        const arms = new Set([...armedTracks(session.patch), ...[...armWhenMade.keys()].map(arrangementId)]);
        for (const [node, { on }] of switching) if (node !== CLICK) arms[on ? 'add' : 'delete'](arrangementId(node));
        const armed = [...arms].sort();
        const click = switching.get(CLICK)?.on ?? clickOn(session.patch, transportNode());
        const next: Partial<ReturnType<typeof store.getState>> = {};
        if (armed.join('\n') !== [...state.armedTrackIds].sort().join('\n')) next.armedTrackIds = armed;
        if (click !== state.clickEnabled) next.clickEnabled = click;
        if (Object.keys(next).length) store.setState(next);
    };

    /**
     * A pass the engine recorded is in the arrangement: one undo step takes
     * it out (and redo puts it back), as if it had been drawn here.
     */
    const settleTakes = () => {
        const arr = store.getState().arrangement;
        if (!arr || !tookWaiting.length) return;
        tookWaiting = tookWaiting.filter((take) => {
            const trackId = idOfName(take.track);
            const clipId = idOfName(take.clip);
            const sourceId = idOfName(take.source);
            const track = arr.tracks.find((item) => (item.id ?? item.ref) === trackId);
            const clip = track?.clips.find((item) => item.id === clipId);
            const source = arr.sources?.[sourceId];
            if (!track || !clip || !source) return true;
            // A sound is one source however many takes recorded the same bytes: undo keeps it while another clip
            // plays it, and keeps one that was in the song before the take.
            const shared = !take.made || arr.tracks.some((item) => item.clips.some((other) => other.sourceId === sourceId && other.id !== clipId));
            // A sound sung or played to the song goes along with its tempo from now on.
            const bpm = !shared && !tempoTurned && source.kind === 'audio' && !source.naturalBpm ? tempoPlayedTo(clip.startTick, clip.startTick + clip.lengthTick, trackId) : 0;
            const history = useHistoryStore.getState();
            history.begin(`Record ${clip.name ?? 'take'}`, 'arrangement');
            history.record(
                shared
                    ? [{ domain: 'arrangement', verb: { kind: 'addClip', trackId, clip } }]
                    : [{ domain: 'arrangement', verb: { kind: 'addSource', source } }, { domain: 'arrangement', verb: { kind: 'addClip', trackId, clip } }],
                shared
                    ? [{ domain: 'arrangement', verb: { kind: 'removeClip', clipId } }]
                    : [{ domain: 'arrangement', verb: { kind: 'removeClip', clipId } }, { domain: 'arrangement', verb: { kind: 'removeSource', sourceId } }],
                undefined, 'arrangement',
            );
            if (bpm) store.getState().apply({ kind: 'setSourceBpm', sourceId, bpm });
            history.commit();
            return false;
        });
    };

    /** The patch changed: the tracks' instruments may have, and a track's node may be there now. */
    const refreshBindings = () => {
        const arr = store.getState().arrangement;
        if (!arr || !loaded) return;
        // By the ids the page holds: a node that once stood beside another
        // keeps its own. Only the tracks are read: a song of forty thousand
        // notes is not read again for each op of the patch.
        const next = trackBindings(sent, session.patch, followedNames());
        const refOf = (track: ArrangementTrack) => (coming.has(songId(trackOf(track))) ? undefined : next.refs.get(track.id)) ?? track.ref;
        const changed = arr.tracks.some((track) => refOf(track) !== track.ref)
            || next.graph.nodes.map((n) => `${n.ref}:${n.type}`).join() !== arr.graph.nodes.map((n) => `${n.ref}:${n.type}`).join();
        if (!changed) return;
        adopting = true;
        try {
            // A track whose ref stays is the same object: what shows it is not drawn again.
            const tracks = arr.tracks.map((track) => {
                const ref = refOf(track);
                return ref === track.ref ? track : { ...track, ref };
            });
            // A lane of a track's gain or pan is addressed by the track's ref, which follows its instrument.
            const lanes = laneRefsToFollow({ ...arr, tracks });
            const moved = (track: ArrangementTrack) => track.automation?.some((lane) => lane.id && lanes.has(lane.id));
            // Only refs and the graph change: the arrangement is taken as it is, not normalized again.
            store.getState().adoptArrangement({
                ...arr,
                graph: next.graph,
                tracks: lanes.size ? tracks.map((track) => (moved(track) ? { ...track, automation: track.automation!.map((lane) => (lane.id && lanes.has(lane.id) ? { ...lane, ref: lanes.get(lane.id)! } : lane)) } : track)) : tracks,
            }, { asIs: true });
        } finally {
            adopting = false;
        }
    };

    /** The playhead from the transport: its status, and its position while it rolls. */
    const frame = (position: number, motion: CoreTransportState | undefined) => {
        const rolling = isRolling(motion);
        const state = store.getState();
        const arr = state.arrangement;
        if (!arr) return;
        // Played or paused by someone else (the top pill, another client): the arrangement follows.
        if (rolling && !state.isPlaying && state.transportPending === null) store.setState({ isPlaying: true, playOriginTick: position * (arr.ppq ?? PPQ) });
        // Held where someone else left it (a seek from another client, the place
        // it was in when this page came): the playhead shows it there.
        if (!rolling && !state.isPlaying && state.transportPending === null) {
            // Said before it came to the place it was last asked for: the playhead stays there, and the answer is on its way.
            if (state.transportAwaitedCommand === 'seek' && Math.abs(sampleOf(arr, position) - state.transportSample) > 256) return;
            store.setState({
                playheadTick: Math.max(0, position) * (arr.ppq ?? PPQ),
                transportSample: sampleOf(arr, position),
                // The answer that was late: what was said of it is over.
                ...(state.transportAwaitedCommand !== null && { transportAwaitedCommand: null, transportError: null }),
            });
            return;
        }
        state.receiveTransportFrame({
            sample: sampleOf(arr, position),
            tick: Math.max(0, position) * (arr.ppq ?? PPQ),
            bar: status?.bar ?? 1,
            beat: status?.beat ?? 1,
            phase: 0,
            motion: motion === 'counting' ? COUNTING_IN : rolling ? 1 : 0,
            rec: false,
            loop_on: state.loopEnabled,
        });
    };

    /** Where the song goes next, in ticks. */
    const sayNext = (goes: CoreTransportStatus['goes']) => {
        const { arrangement: arr, comesNext } = store.getState();
        const ppq = arr?.ppq ?? PPQ;
        const next = goes ? { toTick: Math.round(goes.to * ppq), atTick: Math.round(goes.at * ppq) } : null;
        if (next?.toTick !== comesNext?.toTick || next?.atTick !== comesNext?.atTick) store.setState({ comesNext: next });
    };

    /** The edits of the song that wait for a beat, the nearest first. */
    let waits: { beat: number; ops: CoreOp[] }[] = [];
    let waitsSaid: ReturnType<typeof setTimeout> | undefined;
    /** How many of the page's own are on their way: what they do is shown already, and the engine does not know of it yet. */
    let waitsAsked = 0;
    /** The engine says all that waits, line by line (`off`, and then each edit): it is shown once the last one is here. */
    const hearWaits = (rest: string) => {
        const [, beat, ops] = /^(\S+) (.*)$/.exec(rest) ?? [];
        waits = beat === undefined ? [] : [...waits, { beat: Number(beat), ops: splitOps(ops!).flatMap((op) => parseOp(op) ?? []) }];
        waitsSaid ??= setTimeout(showWaits, WAITS_SAID_MS);
    };
    const showWaits = () => {
        clearTimeout(waitsSaid);
        waitsSaid = undefined;
        if (waitsAsked) return;
        const { arrangement: arr, comesIn } = store.getState();
        // Each is an edit of the song that those before it have made.
        const then = cloneDoc(session.song);
        const ids = new Map((arr?.tracks ?? []).map((track) => [songId(trackOf(track)), trackOf(track)]));
        const next = waits.flatMap(({ beat, ops }) => {
            const said = tracksIn(then, ops);
            for (const op of ops) applyOp(then, op);
            const tracks = said.flatMap(([name, how]) => (ids.has(name) ? [[ids.get(name)!, how] as const] : []));
            return tracks.length ? [{ atTick: Math.round(beat * (arr?.ppq ?? PPQ)), tracks: Object.fromEntries(tracks) }] : [];
        });
        if (!disposed && JSON.stringify(next) !== JSON.stringify(comesIn)) store.setState({ comesIn: next });
    };
    /** The song from a beat on, once what waits before it came, and what waits for it too if `itself`. */
    const songFrom = (beat: number, itself: boolean): CoreDoc => {
        const song = cloneDoc(sent);
        for (const { beat: at, ops } of waits) if (at < beat || (itself && at === beat)) for (const op of ops) applyOp(song, op);
        return song;
    };
    /** `song` with `verbs` done, and nothing else in it changed. */
    const doneTo = (song: CoreDoc, verbs: readonly Verb[]): CoreDoc => {
        const names = songNames(song.nodes.keys(), followedNames());
        const written = (arr: Arrangement) => keepGains(keepHidden(songFromArrangement(arr, names, songHeader(song), hiddenNodes(song).keys()), song), song);
        const arr = arrangementFromSong(song, context());
        const done = cloneDoc(song);
        for (const op of songOps(written(arr), written(applyVerbs(arr, [...verbs]).next))) applyOp(done, parseOp(op)!);
        return done;
    };

    /** The transport went with the last track: nothing plays, and what it was asked last it does not answer. A play asked for makes the next one. */
    const standStill = () => {
        const { isPlaying, isRecording, transportPending, playOriginTick } = store.getState();
        if (isRecording || transportPending === 'play' || (!isPlaying && transportPending === null)) return;
        store.setState({ isPlaying: false, playheadTick: playOriginTick, transportMotion: 0, transportPending: null, pendingSeekSample: null, comesNext: null, comesIn: [] });
    };

    let reading: Promise<boolean> | null = null;
    const read = async () => {
        if (disposed || session.status !== 'live') return;
        if (loaded) return readSong();
        const first = readSong().then(() => loaded && !disposed).finally(() => { if (reading === first) reading = null; });
        reading = first;
        await first;
    };
    const readSong = async () => {
        const song = await session.loadSong();
        if (disposed) return;
        if (!song) {
            loaded = false;
            return;
        }
        asked.clear();
        coming.clear();
        adopt();
        // What waits for its beat was said before this page came, or came back.
        void session.cue();
        // The first song read is a document opened, which arms nothing: the
        // patch says what is armed.
        syncRecording();
        // Whether the engine records already (another client started it
        // before this page came): its answer is told as any `record` line.
        void session.request('record');
        // Where the transport is, and whether it loops, now that there is a song to show it on.
        loopDue = transportNode() !== null;
        followLoop();
        if (status) {
            frame(status.position, status.state);
            sayNext(status.goes);
        }
    };

    /** The engine took a seek to `sample` and has said another place since: someone else moved it right after, and that is where the song is. */
    const movedOn = (sample: number | null) => {
        const { transportPending, pendingSeekSample, isPlaying } = store.getState();
        if (disposed || !status || transportPending !== 'seek' || pendingSeekSample !== sample || (isRolling(status.state) && !isPlaying)) return;
        store.setState({ transportPending: null, pendingSeekSample: null });
        if (!isRolling(status.state)) frame(status.position, status.state);
    };

    /** Takes being ended: a jump of the playhead before one has ended would begin another pass of it, so it waits. */
    let endingTake = 0;
    const driver: SongTransportDriver = {
        opening: () => reading,
        clock: () => status && { tempoBpm: status.bpm, timeSignature: status.meter },
        play: (arr, tick, beat) => {
            const beats = formatNumber(Math.round(tick) / (arr.ppq ?? PPQ));
            const generation = ++playGeneration;
            const cancelled = () => disposed || generation !== playGeneration;
            const go = async (node: string, fresh = false) => {
                const loop = loopNow();
                if (beat && loop && !store.getState().countInBars) {
                    // As far into a round as the hand is, however long the edits before this took: it was there without a gap.
                    const gone = ((performance.now() - beat.since) * tempoAt(arr, tick)) / 60_000;
                    await session.songAtOnce([], () => {
                        void session.transport(`seek ${formatNumber(Number(loop.split(' ')[1]) + gone)}`, node);
                        void session.transport('play', node);
                        void session.transport(`seek into ${loop}${beat.late ? ' late' : ''}`, node);
                    });
                    return;
                }
                if (fresh) await tellNew(`seek ${beats}`, node, cancelled);
                else await session.transport(`seek ${beats}`, node);
                if (!cancelled()) await session.transport('play', node);
            };
            const node = transportNode();
            // After the edits before it: what was just played is heard from its first note on.
            if (node && !endingTake && !edits.busy) {
                void go(node);
                return;
            }
            if (!node) makeTransport(arr);
            queue = queue.then(async () => {
                if (cancelled()) return;
                const made = transportNode();
                if (made) await go(made, !node);
                else store.setState({ isPlaying: false, transportPending: null, transportError: 'Playback could not start: the patch took no transport' });
            });
        },
        pause: () => {
            playGeneration += 1;
            const node = transportNode();
            if (node) void session.transport('pause', node);
        },
        seek: (arr, tick) => {
            const node = transportNode();
            // Whole ticks, as the song keeps them: a tick that went through
            // samples and back (a play's origin) is a hair off its own.
            const say = async (at: number, to: string) => {
                const { pendingSeekSample } = store.getState();
                const { ok } = await session.transport(`seek ${formatNumber(Math.round(at) / (arr.ppq ?? PPQ))}`, to);
                const before = status;
                if (ok) setTimeout(() => { if (status !== before) movedOn(pendingSeekSample); }, SAYS_WHERE_MS);
            };
            if (node && !endingTake && !edits.busy) {
                void say(tick, node);
                return;
            }
            // A first track still on its way brings the transport: the playhead is put where it was asked for last.
            queue = queue.then(async () => {
                const state = store.getState();
                if (disposed || state.transportPending !== 'seek') return;
                const made = transportNode();
                if (made) await say(state.playOriginTick, made);
                else standStill();
            });
        },
        goOn: (arr, toTick, atTick) => {
            const node = transportNode();
            const beat = (tick: number) => formatNumber(Math.round(tick) / (arr.ppq ?? PPQ));
            if (node) void session.transport(toTick === null ? 'stay' : `seek ${beat(toTick)} at ${beat(atTick)}`, node);
        },
        later: async (arr, atTick, verbs) => {
            let refused: string[] = [];
            waitsAsked++;
            // Behind the edits before it: a track made a moment ago is in the engine's song by then.
            queue = queue.then(async () => {
                if (disposed) return;
                try {
                    const beat = Number(formatNumber(Math.round(atTick) / (arr.ppq ?? PPQ)));
                    // What waits is heard with the answer: what the engine tells of it by itself may still be on its way.
                    await session.cue();
                    const ops = verbs ? songOps(songFrom(beat, false), doneTo(songFrom(beat, true), verbs)) : [];
                    const answer = await session.cue(verbs ? `${beat} ${ops.join('; ')}`.trim() : 'off');
                    if (!answer.ok) refused = answer.reasons.length ? answer.reasons : ['the engine went away before it answered'];
                    else await session.cue();
                } catch (error) {
                    refused = [error instanceof Error ? error.message : String(error)];
                } finally {
                    waitsAsked--;
                }
                if (disposed) return;
                if (!refused.length) return showWaits();
                store.setState({ transportError: `The song refused that: ${refused.join('; ')}` });
                // What was shown ahead of the answer is not so.
                void session.cue();
            });
            await queue;
            return refused;
        },
        songAt: (atTick) => arrangementFromSong(songFrom(atTick / (store.getState().arrangement?.ppq ?? PPQ), true), context()),
        loop: loopMoved,
        comeRound: (late) => {
            // Behind the edits that make the loop, however long they take: the engine knows where it is by then.
            queue = queue.then(() => {
                const [node, loop] = [transportNode(), loopNow()];
                if (!disposed && node && loop) void session.transport(`seek into ${loop}${late ? ' late' : ''}`, node);
            });
        },
        lacks: (feature) => CORE_SONG_LACKS[feature],
        bringSound: (what) => bringSound(session, what),
        soundBpm: (source) => soundBpm(session, source),
        beatHeard: () => beatHeard(session.patch, transportNode()),
        // The track's own node sounds the key on whatever it plays: the
        // engine never records it, and it is no edit.
        audition: (trackId, pitch, velocity, on) => {
            const node = songId(trackId);
            if (session.patch.nodes.get(node)?.kind !== TRACK_KIND) return;
            void session.note(noteLine(node, on ? { what: 'on', key: pitch, velocity: velocity / 127 } : { what: 'off', key: pitch }));
        },
        arm: (arr, trackId, on, as) => {
            const node = songId(trackId);
            const there = session.patch.nodes.get(node);
            if (there && there.kind !== TRACK_KIND) return `The node ${node} is not this track's timeline.track, so this track cannot record. ${CORE_SONG_LACKS.instrument}`;
            // A track just added has its node on the way: it is armed once the node is there.
            if (!there) {
                if (!asked.has(node)) return `This track has no timeline.track node yet. ${CORE_SONG_LACKS.instrument}`;
                const { ref } = arr.tracks.find((track) => (track.id ?? track.ref) === trackId) ?? {};
                if (on) armWhenMade.set(node, as ?? (session.patch.nodes.get(ref ?? '')?.kind === AUDIO_IN_KIND ? 'audio' : 'midi'));
                else armWhenMade.delete(node);
                return null;
            }
            // What is asked now is what counts, not an arm that waited for the node.
            armWhenMade.delete(node);
            // A track that records sound is armed for it: by its recorder or its microphone, or as asked.
            switched(node, on, () => {
                const audio = as === 'audio' || (as === undefined && (trackRecorder(session.patch, node) !== null || session.patch.wires.has(`${node}.sound`)));
                return audio ? recordCardLines(session, node, on) : armLines(session.patch, node, on);
            });
            return null;
        },
        listen: (trackIds) => {
            const open = () => {
                const opening = trackIds.flatMap((id) => (session.patch.wires.has(`${songId(id)}.sound`) ? openInputFor(session, songId(id)) ?? [] : []));
                return opening.length ? Promise.all(opening).then((shut) => shut.find((one) => one !== null)?.why ?? null) : null;
            };
            // The microphone of a track that was only just added is wired once the track is there.
            const toSing = trackIds.some((id) => armWhenMade.get(songId(id)) === 'audio');
            return toSing ? songEditsSent().then(open) : open();
        },
        record: (arr, tick, punch) => {
            const fresh = !transportNode();
            if (fresh) makeTransport(arr);
            const ppq = arr.ppq ?? PPQ;
            const range = punch && punch.endTick > punch.startTick ? ` punch=${formatNumber(punch.startTick / ppq)}-${formatNumber(punch.endTick / ppq)}` : '';
            // A pause (a Stop, another document opened) or a detach before it
            // plays cancels it; recording the engine began for it is ended.
            const generation = ++playGeneration;
            const cancelled = () => disposed || generation !== playGeneration;
            queue = queue.then(async () => {
                if (cancelled()) return;
                // A track armed before its node came, whose node came while
                // this waited, is armed before the engine records: its arm,
                // otherwise queued when the ops are next followed, would come
                // after the take began.
                for (const node of [...armWhenMade.keys()]) {
                    const armed = await session.inTurn(async () => {
                        const ops = armMade(node);
                        return ops.length ? session.edit(ops, undefined, { ahead: EDIT_LINES_AHEAD }) : null;
                    });
                    if (armed && !armed.ok && !disposed) useArrangementStore.setState({ transportError: `The patch refused: ${armed.reasons.join('; ')}` });
                }
                if (cancelled()) return;
                const node = transportNode();
                if (!node) {
                    useArrangementStore.setState({ isRecording: false, isPlaying: false, transportPending: null, recordError: 'Recording could not start: the patch took no transport' });
                    return;
                }
                const answer = await session.request(`record on${range}`);
                if (!answer.ok) {
                    if (!cancelled()) useArrangementStore.setState({ isRecording: false, isPlaying: false, transportPending: null, recordError: `Recording could not start: ${answer.reasons.join('; ')}` });
                    return;
                }
                // A seek or play refused (the transport went) ends the
                // recording the engine began, and says why.
                const refused = (why: CoreAnswer) => {
                    if (!cancelled()) useArrangementStore.setState({ isRecording: false, isPlaying: false, transportPending: null, recordError: `Recording could not start: ${why.reasons.join('; ') || 'the transport refused'}` });
                };
                if (!cancelled()) {
                    const to = `seek ${formatNumber(tick / ppq)}`;
                    const seek = await (fresh ? tellNew(to, node, cancelled) : session.transport(to, node));
                    if (!seek.ok) {
                        refused(seek);
                        await session.request('record off');
                        return;
                    }
                }
                if (cancelled()) {
                    await session.request('record off');
                    return;
                }
                const play = await session.transport('play', node);
                if (!play.ok) {
                    refused(play);
                    await session.request('record off');
                }
            });
        },
        stopRecording: () => {
            const node = transportNode();
            // A start still waiting in the queue does not start.
            playGeneration += 1;
            endingTake += 1;
            queue = queue.then(async () => {
                await session.request('record off');
                if (node) await session.transport('pause', node);
            }).finally(() => { endingTake -= 1; });
        },
        click: (on) => {
            const node = transportNode();
            if (!node) {
                useArrangementStore.setState({ clickEnabled: false, transportError: 'The click follows a ctl.transport: add a track here, or a transport on the canvas.' });
                return;
            }
            switched(CLICK, on, () => clickLines(session.patch, node, on));
        },
        countIn: (bars) => {
            const node = transportNode();
            if (!node) {
                useArrangementStore.setState({ countInBars: 0, transportError: 'Count-in is the transport\'s: add a track here, or a transport on the canvas.' });
                return;
            }
            // A count-in is heard even with the click off.
            if (bars > 0) patchEdit(() => clickLines(session.patch, node, clickOn(session.patch, node)));
            void session.transport(`count ${bars}`, node);
        },
    };
    setSongTransportDriver(driver);
    const levelsOff = attachCoreMixerLevels(session);
    const sendsOff = attachSends(session);
    // What a lane can move is the patch's: the inputs a track's sound reaches.
    setTrackParamSource((_arr, track) => coreTrackParams(session.patch, session.kinds, track, followedNames(), session.insides));

    let positionOff: (() => void) | null = null;
    const followPosition = () => {
        positionOff?.();
        positionOff = null;
        const node = transportNode();
        const hub = useCoreRuntime.getState().hub;
        if (!node || !hub) return;
        const ref = `${node}.position`;
        positionOff = hub.subscribe(ref, () => {
            const value = Number(hub.get(ref));
            if (Number.isFinite(value) && isRolling(status?.state)) frame(value, status?.state);
        });
    };

    /**
     * What the patch's ops change here, followed once for the ops of an edit
     * (see `settledOps`): reading the tracks' bindings costs the tracks and
     * the wires, and a hundred tracks bound are 1,101 ops.
     */
    let positionDue = false;
    let wiringDue = false;
    const patchOps = settledOps(session, () => {
        if (positionDue) {
            positionDue = false;
            followPosition();
        }
        if (wiringDue) {
            wiringDue = false;
            refreshBindings();
            // What a lane can move, and whether it is heard, is the patch's wiring.
            trackParamsChanged();
        }
        syncRecording();
    });

    /** The song as it was when the gesture that is under way began. */
    let beforeGesture: Arrangement | null = null;
    const offs = [
        session.on('loaded', () => {
            followPosition();
            syncRecording();
            void read();
        }),
        session.on('songReloaded', () => void read()),
        // A port of a group came or went, or what it leads to inside: the dials its card has are what a lane can move.
        session.on('kinds', () => trackParamsChanged()),
        session.on('inside', (_kind, line) => {
            if (!/^(set|unset|layout) /.test(line)) trackParamsChanged();
        }),
        session.on('took', (track, clip, source) => {
            tookWaiting.push({ track, clip, source, made: soundsMade.has(source) || !source.startsWith('src_3aaudio_3a') });
            soundsMade.clear();
            settleTakes();
        }),
        session.on('record', (on) => {
            const state = store.getState();
            if (on) tempoTurned = false;
            if (!on && state.isRecording) {
                // The transport stopped, here or elsewhere: the take is the engine's to finish.
                store.setState({ isRecording: false, recordStartTick: null, ghostNotes: [] });
            } else if (on && !state.isRecording && state.arrangement) {
                store.setState({ isRecording: true, recordStartTick: state.currentTick() });
            }
        }),
        session.on('cue', hearWaits),
        () => clearTimeout(waitsSaid),
        session.on('song', (op) => {
            if (op.op === 'node' && op.kind === 'audio') soundsMade.add(op.id);
            settle();
        }),
        session.on('op', (op, _line, echoOfEdit) => {
            if (op.op === 'node' || op.op === 'del' || op.op === 'kind') positionDue = true;
            // The next transport was told nothing yet, and said nothing.
            if (op.op === 'del' && !transportNode()) {
                loopSent = loopHeard = tempoSent = meterSent = status = null;
                madeHere = false;
                standStill();
            }
            // Its tempos were changed by someone else, or an undo of theirs.
            if ((op.op === 'set' || op.op === 'unset') && loaded && mapSent === null && op.ref === `${transportNode()}.map`) adoptTime();
            if (op.op === 'wire' || op.op === 'unwire' || op.op === 'del' || op.op === 'node' || op.op === 'kind') wiringDue = true;
            patchOps.op(echoOfEdit);
        }),
        patchOps.stop,
        session.on('transport', (node, rest) => {
            if (node !== transportNode()) return;
            const next = parseTransportLine(rest);
            if (!next) return;
            const tempoMoved = status && (status.bpm !== next.bpm || status.meter.join('/') !== next.meter.join('/'));
            const arrNow = store.getState().arrangement;
            if (store.getState().isRecording && status && status.bpm !== next.bpm && !arrNow?.tempos) tempoTurned = true;
            status = next;
            if (madeHere && arrNow) {
                // It says what it was made with, and the song may have been given another tempo or meter while it was on its way.
                madeHere = false;
                tellTime(arrNow, node);
                status = { ...next, bpm: arrNow.tempoBpm, meter: arrNow.timeSignature ?? [4, 4] };
            }
            const count = /\bcount=(\d+)/.exec(rest);
            if (count) {
                const bars = Math.min(2, Number(count[1])) as 0 | 1 | 2;
                if (store.getState().countInBars !== bars) store.setState({ countInBars: bars });
            }
            if (tempoMoved || (loaded && store.getState().arrangement?.tempoBpm !== status.bpm)) {
                if (store.getState().arrangement && !adopting) {
                    tempoSent = next.bpm;
                    meterSent = next.meter.join('/');
                    adoptTime();
                }
            }
            followLoop();
            frame(next.position, next.state);
            sayNext(next.goes);
        }),
        store.subscribe((state, before) => {
            if (adopting) return;
            if (!loaded) {
                if (opening && state.arrangement !== before.arrangement) early = state.arrangement?.tracks.length ? state.arrangement : null;
                return;
            }
            // A gesture's previews are not edits yet: what it commits is. A
            // fader, a pan or a line of automation is heard as it moves, though: it is
            // sent while it moves, one request at a time, and the gesture is
            // still one step of undo.
            if (state.isGestureOpen()) {
                beforeGesture ??= before.arrangement;
                if (state.arrangement && onlyLevelsMoved(before.arrangement, state.arrangement)) {
                    if (inflight > 0) levelsDue ??= before.arrangement;
                    else send(state.arrangement, before.arrangement);
                }
                return;
            }
            // What a gesture changed is told by how the song was before it, not by its last preview: a sound pulled
            // onto a track was shown there already, and is new to it all the same.
            const was = beforeGesture ?? before.arrangement;
            beforeGesture = null;
            if (state.arrangement !== before.arrangement && state.arrangement) send(state.arrangement, was);
            // A song from the engine waited for the gesture: it is taken in
            // once what the gesture made is sent and told back.
            if (waiting) {
                waiting = false;
                settle();
            }
        }),
    ];
    // An export waits for what is queued: the refusals among those edits, not older ones.
    const drainQueue = () => edits.wait(queue);
    setSongQueue(drainQueue, undefined, () => edits.busy);
    if (session.status === 'live') {
        followPosition();
        syncRecording();
        void read();
    }
    return () => {
        disposed = true;
        setSongQueue(null, drainQueue);
        for (const off of offs) off();
        levelsOff();
        sendsOff();
        positionOff?.();
        setTrackParamSource(null);
        setSongNames(new Map());
        if (songTransportDriven()) setSongTransportDriver(null);
    };
}
