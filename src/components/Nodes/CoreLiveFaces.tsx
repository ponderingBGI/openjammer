/**
 * Live panels for the core kinds a person plays or loads: `keys.in` and
 * `midi.in` (a piano, Play, MIDI), the instruments that play notes
 * (`instrument.*`, `audio.poly`, `audio.voice`, `audio.sampler`, `audio.soundfont`,
 * `audio.string`: the keys sounding, and which instrument it is), `audio.sample`
 * (the sample, dropped or chosen, and a missing one supplied), `audio.in`
 * (what the engine hears), `audio.recorder` (record, and the takes kept),
 * `video.in` and `video.out` (the live picture, and where from or as what),
 * `audio.looper` (`drawn/LoopTape.tsx`) and `audio.player` (`drawn/SongDeck.tsx`). A plugin kind has none: its editor,
 * learn, its other parameters and a restart are part of its face
 * (`CorePluginFace.tsx`) and its header.
 *
 * A newer kind has its panel in a file of its own, `faces/<kind>.tsx`.
 *
 * They sit above the generic face's dials. A
 * `keys.in` shows the number that switches it on (2 to 9, `keysModes.ts`). Notes go out as `note` requests (`coreKeys`), not
 * as edits; a sample goes to the engine as a blob and the input names it.
 */

import { memo, useEffect, useMemo, useRef, useState, type DragEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { EmptyCue } from './EmptyCue';
import { HINTS } from '../../hints';
import { Button, Callout, Chip, DeviceSelect, IconCheck, IconChevronRight, KeyTile, List, ListRow, NodeFold, StatusPill, WaveformView, Toggle, Hint, type DeviceSelectItem } from '@openjammer/oj-ui';
import { nodeName } from '../../engine/registry';
import type { NodeData } from '../../engine/types';
import { useCoreValue } from '../../core/useCoreValue';
import { turned } from '../../core/coreInstruments';
import { DRUM_KITS, recordedOf } from '../../core/recorded';
import { playInstrument } from '../../core/names';
import { tryOut } from '../../core/tryOut';
import type { GraphNode } from '../../engine/types';
import { pressKey, releaseKey, toggleKeys, useCoreKeys, ROW_CODES, ROW_BASES, pressPedal, releasePedal } from '../../core/coreKeys';
import { capOf, useKeyCaps } from '../../core/keyCaps';
import { sentShare, useCoreLive } from '../../core/coreLiveStore';
import { useCoreRuntime } from '../../core/coreRuntime';
import { parseBlobRef } from '../../core/coreLive';
import { whenKept } from '../../core/keptDrag';
import { carriesFiles } from '../../utils/droppedFiles';
import { formatClock } from '../../utils/audioMetadata';
import { BLOB_DRAG_TYPE, CORE_MIC_TRACK_KEY, CORE_MIC_UNHEARD_KEY, type MicTrack } from '../../core/nodeKeys';
import { loadSample, peaksOf, sampleProblem, SOUND_ACCEPT, soundLetGo, type SampleLoad } from '../../core/coreSamples';
import { asSample } from '../../core/playerSongs';
import { useCoreRelink } from '../Dialogs/coreRelinkStore';
import { noteName } from '../controls/noteNames';
import { useGraphStore } from '../../store/graphStore';
import { useHeld, useHeldOnRow, notesSourceOf } from '../../core/useHeldKeys';
import { listDevices, useCoreAudioSettings } from '../../core/coreAudioSettings';
import { chooseInput, openInput } from '../../core/coreInput';
import { pressCard, RECORDER_KIND } from '../../core/takePress';
import { openTakes } from '../../side/sideStore';
import { hearYourself } from '../../core/hearYourself';
import { InputString } from './drawn/InputString';
import { MuteButton } from './MuteButton';
import { Piano } from './Piano';
import { pointerVelocity } from './pointerVelocity';
import { DeviceFace, type Socket } from './DeviceFace';
import { useDeviceFace } from './useDeviceFace';
import { openWebMidi } from '../../midi/webMidi';
import { useDevices } from '../../midi/deviceStore';
import { SamplerPanel } from './CoreSamplerPanel';
import { VoicePicker } from './CoreVoicePicker';
import { playedBy, playedName } from './playedBy';
import { SampleCrop } from './CoreSampleCrop';
import { isCropped, type Crop } from '../../core/sampleCrop';
import { cutAtHits, SLICER } from '../../core/sampleHits';
import { cutsOf } from '../../core/slices';
import { PictureOutPanel } from './CorePicture';
import { FACES } from './faces';
import { Drawbars } from './drawn/Drawbars';
import { DrumKit } from './drawn/DrumKit';
import { LoopTape } from './drawn/LoopTape';
import { SampleSlices } from './drawn/SampleSlices';
import { MorphFader } from './drawn/MorphFader';
import { SongDeck } from './drawn/SongDeck';
import { StepGrid } from './drawn/StepGrid';
import { BODIES } from './drawn/bodies';
import { PlayedBody } from './drawn/PlayedBody';
import { SoundPicture } from './drawn/SoundPicture';
import { VideoInPanel, VideoOutPanel } from './CoreVideo';
import { TakesPad } from './TakesPad';
import './RecorderNode.css';
import './SamplerNode.css';
import './CoreLiveFaces.css';

/**
 * The old keyboard's three rows, drawn as they lie on the computer: what a
 * `keys.in` played as rows plays, those that are not chosen faint. Each key is the letter that
 * plays it, lit while it sounds; its note is its name for a screen reader.
 * Under them Space, the pedal, held while it is down. A pointer plays them
 * as the keys of the computer do.
 */
const RowKeys = memo(function RowKeys({ node, rows }: { node: string; rows: string }) {
    const octave = useCoreKeys((state) => state.octave);
    const { caps } = useKeyCaps();
    const pedal = useCoreKeys((state) => state.pedal === node);
    const held = useHeld(node);
    const pointerKeys = useRef(new Map<number, { key: number; row: number }>());
    // Whether a pointer here put the pedal down: Space on the computer may hold it too.
    const pointerPedal = useRef(false);
    // Keys and a pedal a pointer holds when the face goes (the last row wire
    // went, and the piano takes its place) are let go: no pointer-up reaches them.
    useEffect(() => {
        const held = pointerKeys.current;
        return () => {
            for (const { key, row } of held.values()) releaseKey(node, key, row);
            held.clear();
            if (pointerPedal.current && useCoreKeys.getState().pedal === node) releasePedal('pointer');
            pointerPedal.current = false;
        };
    }, [node]);
    const down = (key: number, row: number) => (event: ReactPointerEvent) => {
        event.stopPropagation();
        event.preventDefault();
        (event.currentTarget as Element).setPointerCapture?.(event.pointerId);
        pointerKeys.current.set(event.pointerId, { key, row });
        pressKey(node, key, pointerVelocity(event), row);
    };
    const up = (event: ReactPointerEvent) => {
        const held = pointerKeys.current.get(event.pointerId);
        if (held === undefined) return;
        pointerKeys.current.delete(event.pointerId);
        releaseKey(node, held.key, held.row);
    };
    const pedalDown = (event: ReactPointerEvent) => {
        event.stopPropagation();
        event.preventDefault();
        (event.currentTarget as Element).setPointerCapture?.(event.pointerId);
        pointerPedal.current = true;
        pressPedal(node, 'pointer');
    };
    const pedalUp = () => {
        // Only the pointer's hold: Space on the computer may hold the pedal still.
        if (!pointerPedal.current) return;
        pointerPedal.current = false;
        releasePedal('pointer');
    };
    return <div className="core-rows" role="group" aria-label={`${node} rows`} onMouseDown={(event) => event.stopPropagation()}>
        {ROW_CODES.map((codes, i) => <div key={i} className={`core-rows__row core-rows__row--${i + 1}${rows.includes(String(i + 1)) ? '' : ' is-off'}`} data-core-row={i + 1}>
            {codes.map((code, at) => {
                const key = ROW_BASES[i]! + at + 12 * octave;
                return <KeyTile
                    key={code}
                    variant="key"
                    size={22}
                    className="core-rows__key"
                    label={capOf(code, caps)}
                    active={held.has(key)}
                    aria-pressed={held.has(key)}
                    aria-label={`Row ${i + 1} ${capOf(code, caps)}: ${noteName(key)}`}
                    tabIndex={-1}
                    onPointerDown={down(key, i + 1)}
                    onPointerUp={up}
                    onPointerCancel={up}
                    onLostPointerCapture={up}
                    data-core-key={key}
                />;
            })}
        </div>)}
        <Hint {...HINTS.keysPedal}>
            <KeyTile
                variant="key"
                size={22}
                className="core-rows__key core-rows__space"
                label="Space"
                active={pedal}
                aria-pressed={pedal}
                aria-label={`${node} pedal`}
                tabIndex={-1}
                onPointerDown={pedalDown}
                onPointerUp={pedalUp}
                onPointerCancel={pedalUp}
                onLostPointerCapture={pedalUp}
                data-core-pedal
            />
        </Hint>
    </div>;
});

/** The rows of the computer's keyboard, each a press away from sounding on this node or staying silent; with none chosen it is a piano. */
function RowChoice({ node, rows }: { node: string; rows: string }) {
    const { caps } = useKeyCaps();
    return <>{ROW_CODES.map((codes, i) => {
        const on = rows.includes(String(i + 1));
        const name = `${capOf(codes[0]!, caps)} ${capOf(codes.at(-1)!, caps)}`;
        return <Button
            key={i}
            variant={on ? 'primary' : 'secondary'}
            aria-pressed={on}
            aria-label={`Row ${i + 1}, ${name}`}
            onClick={() => void useCoreRuntime.getState().binding?.turnRow(node, i + 1)}
            {...HINTS.keysRow}
            data-core-row-choice={i + 1}
        >{name}</Button>;
    })}</>;
}

/** How long the letters stay on the keys of a keyboard that is off, after one was pressed. */
const ASKED = 2400;

/**
 * A letter played while no keyboard is on: the number that switches one on
 * goes down by itself, and for a moment the letters stand on the keys they
 * would play (`asked`).
 */
function useNudge() {
    const button = useRef<HTMLButtonElement>(null);
    const [asked, setAsked] = useState(false);
    const over = useRef<ReturnType<typeof setTimeout>>(undefined);
    const missed = useCoreKeys((state) => state.missed);
    const seen = useRef(missed);
    useEffect(() => {
        // A card that comes later has missed nothing, and another patch counts from 0 again.
        const more = missed > seen.current;
        seen.current = missed;
        if (!more) return;
        const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
        const on = { background: 'var(--accent-primary)', color: 'var(--text-on-accent)' };
        button.current?.animate?.(
            [{}, { ...on, offset: 0.25, ...(!still && { scale: 0.86 }) }, { ...on, offset: 0.6, ...(!still && { scale: 1.12 }) }, {}],
            { duration: 620, easing: 'ease-out' },
        );
        setAsked(true);
        clearTimeout(over.current);
        over.current = setTimeout(() => setAsked(false), ASKED);
    }, [missed]);
    useEffect(() => () => clearTimeout(over.current), []);
    return { button, asked };
}

/**
 * `keys.in` and `midi.in`: a piano, or the device it hears as it is. Where a
 * device takes the keyboard's seat its card grows into the device: the keys
 * stay under the hands and the knobs come up above them. A `keys.in` is
 * switched on for the keys of the computer by its number.
 */
export function PlayPanel({ node, kind, socket }: { node: GraphNode; kind: string; socket?: Socket }) {
    const live = useCoreKeys((state) => state.played === node.id);
    const octave = useCoreKeys((state) => state.octave);
    const access = useDevices((state) => state.access);
    const number = useCoreKeys((state) => state.modes.get(node.id));
    const rows = useCoreKeys((state) => state.rows.get(node.id)) ?? '';
    /** The letters stand on the drums it hits. */
    const onDrums = useCoreKeys((state) => state.drums.has(node.id));
    const device = useDeviceFace(node);
    const { button, asked } = useNudge();
    const keyboard = kind === 'keys.in';
    // A page has to ask for the devices once; where that was allowed, or on the desktop, there is nothing to press.
    const ask = (access === 'unasked' || access === 'refused') && <Button variant="secondary" onClick={() => void openWebMidi()} {...HINTS.allowMidi}>MIDI</Button>;
    const none = access === 'none' && <StatusPill status="idle" hint={HINTS.noMidi.hint} data-testid="core-midi-pill">No MIDI</StatusPill>;
    // Said, not shown: the letters on the keys show it.
    const state = live ? `The keys of the computer play it${onDrums ? '' : `, octave ${octave}`}` : '';
    return <div className="core-play" data-core-live-panel={kind} onMouseDown={(event) => event.stopPropagation()}>
        {keyboard && <div className="core-play__bar">
            <Button
                ref={button}
                variant={live ? 'primary' : 'secondary'}
                aria-pressed={live}
                aria-label={`Play ${node.id} with the keys of the computer`}
                onClick={() => toggleKeys(node.id)}
                hint={{ ...HINTS.keysMode, keys: String(number ?? '') }}
                data-core-keys-on
            >{number}</Button>
            <NodeFold>{ask}</NodeFold>
            <output className="sr-only" aria-live="polite">{state}</output>
        </div>}
        {keyboard && <NodeFold><div className="core-play__bar"><RowChoice node={node.id} rows={rows} /></div></NodeFold>}
        {!keyboard && (ask || none) && <div className="core-play__bar">{ask || none}</div>}
        {device ? <DeviceFace node={node} device={device} socket={socket} /> : rows ? <RowKeys node={node.id} rows={rows} /> : <Piano node={node.id} live={live && !onDrums} asked={asked && !live && !onDrums} />}
    </div>;
}

/** How many notes an instrument that is not recorded sounds at once, where its README says. */
const VOICES: Readonly<Record<string, number>> = { 'audio.poly': 8, 'audio.voice': 16, 'audio.synth': 16, 'audio.sampler': 16, 'audio.string': 16 };

/** An instrument kind: the notes it sounds, from whatever plays into it. */
export function VoicesPanel({ node, kind = 'audio.poly' }: { node: GraphNode; kind?: string }) {
    // The node whose notes come in, read off its driven map in its own scope.
    const driven = (node.data as { coreDriven?: unknown }).coreDriven;
    const from = notesSourceOf(node.id, driven);
    // Fed by one row of a keys.in: the keys held on that row alone, whatever the octave is now.
    const row = rowOfDriven(driven);
    const held = useHeldOnRow(from ?? '', row);
    const keys = [...held].sort((a, b) => a - b);
    const most = VOICES[kind];
    return <NodeFold><div className="core-voices" data-core-live-panel={kind}>
        <span className="core-voices__notes" aria-label={`${node.id} sounds`}>
            {keys.slice(0, most ?? 8).map(noteName).join(' ') || <span className="sr-only">{from ? 'silent' : 'nothing plays into it'}</span>}
        </span>
    </div></NodeFold>;
}

/** The row (1 to 3) of a keys.in an instrument's notes come from, by the output its driven map names; 0 for none. */
function rowOfDriven(driven: unknown): number {
    const from = driven && typeof driven === 'object' ? (driven as Record<string, unknown>).notes : undefined;
    const match = typeof from === 'string' ? /\.row([1-3])$/.exec(from) : null;
    return match ? Number(match[1]) : 0;
}

/** An instrument as its picture, with the ones before and after it a press away: the wave turns into theirs. */
function VoicePicture({ node, kind }: { node: GraphNode; kind: string }) {
    const { family = 0 } = playedBy(node, kind);
    const driven = Boolean((node.data as { coreDriven?: Record<string, string> }).coreDriven?.family);
    const turn = (by: 1 | -1) => {
        const next = turned(kind, family, by);
        return <Hint hint={next.name}>
            <button
                type="button"
                className={`core-voice__turn core-voice__turn--${by > 0 ? 'on' : 'back'}`}
                aria-label={`${nodeName(node)}: play ${next.name} instead`}
                onMouseDown={(event) => event.stopPropagation()}
                onClick={(event) => { event.stopPropagation(); void playInstrument(node.id, next).then(() => tryOut(node.id, next)); }}
                onDoubleClick={(event) => event.stopPropagation()}
            ><IconChevronRight /></button>
        </Hint>;
    };
    const organ = kind === 'instrument.organ';
    const body = BODIES[kind];
    return <div className={`core-voice__picture${organ ? ' core-voice__picture--organ' : body ? ' core-voice__picture--body' : ''}`}>
        {organ ? <Drawbars node={node} kind={kind} /> : body ? <PlayedBody key={kind} node={node} body={body} /> : <SoundPicture node={node} kind={kind} />}
        {!driven && <>{turn(-1)}{turn(1)}</>}
    </div>;
}

/** `instrument.*`, `audio.voice`, `audio.drums` and `audio.soundfont`: what it plays, by name, a picker for it, and the notes it sounds. A name that the card has already is said once it is open. */
function VoicePanel({ node, kind }: { node: GraphNode; kind: string }) {
    return <div className="core-voice" data-core-live-panel={kind}>
        {DRUM_KITS.has(kind) || kind === 'audio.drums' ? <DrumKit node={node} kind={kind} /> : kind !== 'audio.soundfont' && <VoicePicture node={node} kind={kind} />}
        <NodeFold shown={playedName(node, kind) !== nodeName(node)}><VoicePicker node={node} kind={kind} /></NodeFold>
        <VoicesPanel node={node} kind={kind} />
    </div>;
}

/**
 * `audio.in`: what comes in, as a string it moves, and where from. The engine
 * hears one input for the whole patch; choosing it here moves the running
 * engine to it (`audio input`), as the Audio settings do.
 */
function InputPanel({ node }: { node: GraphNode }) {
    const session = useCoreRuntime((state) => state.binding?.session ?? null);
    const input = useCoreLive((state) => state.input);
    const inputs = useCoreAudioSettings((state) => state.inputs);
    const listed = useCoreAudioSettings((state) => state.listed);
    const changing = useCoreAudioSettings((state) => state.changing === 'input');
    const refused = useCoreAudioSettings((state) => state.refused);
    const [open, setOpen] = useState(false);
    const [asked, setAsked] = useState(false);
    useEffect(() => {
        if (session && !listed) void listDevices(session);
    }, [session, listed]);
    // What the engine hears now, as it said it: the device list is for the choices, and may be older.
    const heard = input?.device;
    const track = node.data[CORE_MIC_TRACK_KEY] as MicTrack | undefined;
    const hear = async () => {
        setAsked(true);
        const { binding } = useCoreRuntime.getState();
        if (binding && await openInput(binding.session)) await hearYourself(binding, node.id);
    };
    const updateNodeData = useGraphStore((state) => state.updateNodeData);
    const items = useMemo<DeviceSelectItem[]>(() => [
        { id: 'off', label: 'No input' },
        ...inputs.map((device) => ({ id: device.name, label: device.name })),
        // It may be no listed device (a file played as the input).
        ...(heard && !inputs.some((device) => device.name === heard) ? [{ id: heard, label: heard }] : []),
    ], [inputs, heard]);
    return <div className="core-input" data-core-live-panel="audio.in">
        <div className="core-input__heard">
            <MuteButton node={node.id} what={nodeName(node)} muted={numberOf(node, 'mute', 0) >= 0.5} from={((node.data as Record<string, unknown>).coreDriven as Record<string, string> | undefined)?.mute} onMute={(muted) => updateNodeData<NodeData>(node.id, { mute: muted ? 1 : 0 })} />
            <InputString from={`${node.id}.audio`} name={nodeName(node)} open={Boolean(input)} busy={!session || changing} onOpen={() => { setAsked(true); void openInput(session); }} />
        </div>
        {(asked || !input) && refused && !changing && <p className="core-play__note core-play__note--problem" role="alert">{refused}</p>}
        <NodeFold><Hint {...HINTS.inputRoute} describe={false}><div className="core-input__route" onMouseDown={(event) => event.stopPropagation()}>
            <DeviceSelect
                items={items}
                value={heard ?? 'off'}
                open={open}
                onToggle={() => {
                    // One may have been plugged in since.
                    if (!open && session) void listDevices(session);
                    setOpen((was) => !was);
                }}
                onSelect={(name) => {
                    setOpen(false);
                    setAsked(true);
                    void chooseInput(session, name);
                }}
                ariaLabel={`${node.id} input device`}
                placeholder="No input"
                disabled={!session || changing || (listed && inputs.length === 0)}
            />
            {input && input.latencyMs > 0 && <div className="oj-node__meta"><Chip tone={input.latencyMs <= 12 ? 'success' : 'neutral'} hint={HINTS.inputLatency}>{`${Math.round(input.latencyMs)} ms in`}</Chip></div>}
        </div></Hint>
        {track && <div onMouseDown={(event) => event.stopPropagation()}>
            <Toggle label="Hear yourself" hint={HINTS.inputLive} checked={track.live} disabled={!session} onChange={(live) => void useCoreRuntime.getState().binding?.setInput(track.id, 'monitor', live ? '1' : '0', live ? 'Hear yourself' : 'Stop hearing yourself')} />
        </div>}
        {node.data[CORE_MIC_UNHEARD_KEY] === true && <div onMouseDown={(event) => event.stopPropagation()}>
            <Hint {...HINTS.inputLive}><Button variant="node" disabled={!session} onClick={() => void hear()}>Hear yourself</Button></Hint>
        </div>}
        </NodeFold>
    </div>;
}

/**
 * `audio.recorder`: the old Recorder card. The clock is the take's length as
 * the engine says it; Record and Stop fire `start` and `stop`, which is a
 * performer's gesture and not an edit (nothing goes into undo, and the patch
 * keeps no "recording" in its file). Each take the engine kept beside the
 * patch is listed, and is dragged out as the bytes it is: onto the canvas as
 * a sample player, onto a sampler, onto a track.
 */
function RecorderPanel({ node }: { node: GraphNode }) {
    const session = useCoreRuntime((state) => state.binding?.session);
    const data = node.data as Record<string, unknown>;
    const driven = (data.coreDriven ?? {}) as Record<string, string>;
    const recording = Number(useCoreValue(`${node.id}.recording`) ?? 0) >= 0.5;
    const length = Number(useCoreValue(`${node.id}.length`) ?? 0);
    const takes = useCoreLive((state) => state.takes[node.id] ?? EMPTY_TAKES);
    const [said, setSaid] = useState<string | null>(null);
    const fed = 'audio' in driven;
    const press = async () => {
        if (!session) return;
        setSaid(null);
        const { refused, shut } = await pressCard(session, recording ? 'Stop' : 'Record', RECORDER_KIND, node.id);
        setSaid(refused.join('; ') || (shut?.why ?? null));
    };
    return <div className="core-recorder recorder-node" data-core-live-panel="audio.recorder" onMouseDown={(event) => event.stopPropagation()} onKeyDown={(event) => {
        if (event.target instanceof HTMLButtonElement && (event.key === ' ' || event.key === 'Enter')) event.stopPropagation();
    }}>
        <div className={`recorder-clock${recording ? ' is-recording' : ''}`}>
            <output className="recorder-clock__time" aria-label={`${node.id} take length`} aria-live="off">{formatClock(recording || takes.length ? length : 0)}</output>
        </div>
        {/* One pad begins the take and ends it. */}
        <TakesPad node={node.id} port="gate">
            <Button
                variant={recording ? 'node' : 'danger'}
                className="recorder-arm"
                aria-pressed={recording}
                disabled={!session}
                title={recording ? 'End the take' : fed ? `Record what reaches ${node.id} until Stop, or until its seconds run out` : 'Record all you hear until Stop. With a cable, only what comes through it'}
                onClick={() => void press()}
            >
                {recording ? 'Stop' : 'Record'}
            </Button>
        </TakesPad>
        {said && <p className="core-play__note core-play__note--problem" role="alert">{said}</p>}
        {takes.length > 0 && <List aria-label={`${node.id} takes`} className="recorder-takes">
            {takes.map((take, index) => {
                const ref = parseBlobRef(take.constant);
                const takeName = ref?.name || 'take';
                return <Hint key={take.constant} hint={`${takeName}: drag to play it`} explain={HINTS.recorderTake.explain}><ListRow
                    className="core-recorder__take"
                    draggable
                    onDragStart={(event) => {
                        event.dataTransfer.setData(BLOB_DRAG_TYPE, take.constant);
                        event.dataTransfer.effectAllowed = 'copy';
                    }}
                    actions={<Hint {...HINTS.recorderSaved}><span className="recorder-saved">
                        <IconCheck size={14} aria-hidden="true" />
                    </span></Hint>}
                >
                    <span className="recorder-take__name">Take {index + 1}</span>
                    <span className="recorder-take__length">{formatClock(take.seconds)}</span>
                </ListRow></Hint>;
            })}
        </List>}
        {/* So long a take is the side of a record, or a whole set. */}
        {session && !recording && (takes.at(-1)?.seconds ?? 0) + (takes.at(-2)?.seconds ?? 0) >= SIDE && <Button hint={HINTS.sideSplit} onClick={() => void openTakes(session, takes)}>Split into songs</Button>}
    </div>;
}

/** From here on, in seconds, takes may hold more than one song. */
const SIDE = 300;
const EMPTY_TAKES: readonly { constant: string; seconds: number }[] = [];

/** A number input of a node, or its default when it has none. */
function numberOf(node: GraphNode, port: string, fallback: number): number {
    const value = Number((node.data as Record<string, unknown>)[port]);
    return Number.isFinite(value) ? value : fallback;
}

/** `audio.sample` and `audio.slicer`: the sample it plays, its crop and its pieces, a well to drop or choose another, and a missing one supplied. */
function SamplePanel({ node, kind }: { node: GraphNode; kind: string }) {
    const binding = useCoreRuntime((state) => state.binding);
    const updateNodeData = useGraphStore((state) => state.updateNodeData);
    const crop: Crop = { start: numberOf(node, 'start', 0), end: numberOf(node, 'end', 1) };
    const driven = ((node.data as Record<string, unknown>).coreDriven ?? {}) as Record<string, string>;
    // The edges that moved, in one edit, so one undo puts the crop back.
    const setCrop = (next: Crop) => updateNodeData<NodeData>(node.id, {
        ...(next.start !== crop.start ? { start: next.start } : {}),
        ...(next.end !== crop.end ? { end: next.end } : {}),
    });
    // What a cable brings is what it plays: the newest take of a recorder.
    const takes = useCoreLive((state) => (driven.sample?.endsWith('.take') ? state.takes[driven.sample.slice(0, -'.take'.length)] : undefined));
    const constant = String(driven.sample ? takes?.at(-1)?.constant ?? '' : (node.data as Record<string, unknown>).sample ?? '');
    const ref = parseBlobRef(constant);
    const missing = useCoreLive((state) => (ref ? state.missing.get(ref.hash) : undefined));
    const sending = useCoreLive((state) => (ref ? sentShare(state.sending[ref.hash]) : null));
    const [load, setLoad] = useState<SampleLoad | null>(null);
    const [over, setOver] = useState(false);
    const [peaks, setPeaks] = useState<{ hash: string; peaks: number[]; seconds: number } | null>(null);
    const fileRef = useRef<HTMLInputElement>(null);

    // The shape of the sample, from the bytes the engine holds (once per hash).
    useEffect(() => {
        if (!binding || !ref || missing) return;
        let alive = true;
        void peaksOf(binding.session, ref.hash).then((shape) => {
            if (alive && shape) setPeaks({ hash: ref.hash, ...shape });
        });
        return () => {
            alive = false;
        };
    }, [binding, ref?.hash, missing]); // eslint-disable-line react-hooks/exhaustive-deps -- the hash is the identity

    const take = (file: File | undefined) => {
        if (!file || !binding) return;
        setLoad({ stage: 'reading', name: file.name });
        void loadSample(binding, node.id, file, setLoad).then(() => cutAtHits(binding, node.id));
    };
    const drop = (event: DragEvent) => {
        setOver(false);
        const sound = soundLetGo(event.dataTransfer);
        if (!sound) return;
        event.preventDefault();
        event.stopPropagation();
        if ('file' in sound) return void sound.file().then(take, () => undefined);
        // A row of the library: its bytes are beside the patch already. One that loads clears what a file that did not load left said.
        if (binding) whenKept(sound.constant, (kept) => void asSample(binding.session, kept).then((constant) => binding.setInput(node.id, 'sample', constant, 'Load sample')).then((ok) => {
            if (!ok) return;
            setLoad(null);
            void cutAtHits(binding, node.id);
        }, (error: Error) => setLoad({ stage: 'refused', name: '', reason: error.message })));
    };
    const shown = ref && peaks?.hash === ref.hash ? peaks : null;
    const said = (node.data as Record<string, unknown>).hits;
    const hits = numberOf(node, 'even', 0) >= 0.5 || typeof said !== 'string' ? [] : said.split(' ').filter(Boolean).map(Number);
    const problem = load?.stage === 'refused' ? load.reason : null;
    return <div className="core-sample sampler-body" data-core-live-panel={kind} onMouseDown={(event) => event.stopPropagation()}>
        <div
            className={`sampler-slot${over ? ' is-drop-target' : ''}${shown && !missing ? ' has-sample' : ''}`}
            onDragOver={(event) => {
                if (!carriesFiles(event.dataTransfer) && !event.dataTransfer.types.includes(BLOB_DRAG_TYPE)) return;
                event.preventDefault();
                event.stopPropagation();
                setOver(true);
            }}
            onDragLeave={() => setOver(false)}
            onDrop={drop}
            data-sample-state={missing ? 'missing' : ref ? 'loaded' : 'empty'}
        >
            {shown && !missing ? (
                <>
                    <Hint {...HINTS.samplerDrop} describe={false}><WaveformView
                        className={`sampler-clip${isCropped(crop) ? ' core-sample__clip--cropped' : ''}`}
                        // Its pieces are what is played: tall enough for a hand.
                        height={kind === SLICER ? 76 : undefined}
                        peaks={shown.peaks}
                        durationLabel={`${(shown.seconds * Math.max(0, crop.end - crop.start)).toFixed(2)} s`}
                        name={ref?.name || 'sample'}
                        dropTarget={over}
                        overlay={<>
                            {kind === SLICER && <SampleSlices
                                node={node.id}
                                cuts={cutsOf(crop, numberOf(node, 'slices', 8), hits, shown.seconds)}
                                first={numberOf(node, 'first', 36)}
                                seconds={shown.seconds / numberOf(node, 'speed', 1)}
                                from={driven.notes}
                            />}
                            <SampleCrop crop={crop} onCrop={setCrop} label={node.id} driven={{ start: driven.start, end: driven.end }} />
                        </>}
                    /></Hint>
                    {/* Dropping is not the only way: a key reaches the picker too. */}
                    {!driven.sample && <Button variant="ghost" className="core-sample__replace" onClick={() => fileRef.current?.click()}>
                        {`Replace ${ref?.name || 'the sample'}…`}
                    </Button>}
                </>
            ) : driven.sample ? (
                <div className="sampler-empty"><p className="sampler-empty__hint">{`← ${driven.sample}`}</p></div>
            ) : (
                <div className="sampler-empty">
                    <Button variant="secondary" className="sampler-load" onClick={() => fileRef.current?.click()}>
                        {missing ? `Supply ${ref?.name || 'the sample'}…` : ref ? 'Replace…' : 'Load audio…'}
                    </Button>
                    {missing || ref ? (
                        <p className="sampler-empty__hint">
                            {missing ? 'Its bytes are not on this computer. Drop the file or choose it.' : `${ref!.name || 'a sample'} is loading`}
                        </p>
                    ) : (
                        <EmptyCue className="sampler-empty__hint" glyph="⤓" words={HINTS.emptySampler} withControl>or drop</EmptyCue>
                    )}
                </div>
            )}
        </div>
        <input
            ref={fileRef}
            type="file"
            accept={SOUND_ACCEPT}
            className="sampler-file-input"
            data-core-sample-input={node.id}
            onChange={(event) => {
                take(event.target.files?.[0]);
                event.target.value = '';
            }}
        />
        {missing && (
            <Callout variant="warning" title="Sample missing" aria-label={`${node.id} sample missing`}>
                {sampleProblem(missing)}
                <Button variant="secondary" className="core-sample__relink" onClick={() => useCoreRelink.getState().show()}>
                    Find missing samples…
                </Button>
            </Callout>
        )}
        {sending !== null && <p className="core-sample__progress" role="status">Sending {sending}%</p>}
        {problem && <p className="core-sample__problem" role="alert">{problem}</p>}
    </div>;
}

/** The live panel for a kind, or nothing when it has none. */
export function CoreLivePanel({ kind, node, plugin = false, socket, sockets }: { kind: string; node: GraphNode; plugin?: boolean; socket?: Socket; /** The output sockets a card draws on its picture's edge. */ sockets?: ReactNode }) {
    // A plugin node has no panel above its dials: what it needs is part of its face (`CorePluginFace`).
    if (plugin) return null;
    const Face = FACES[kind];
    if (Face) return <Face kind={kind} node={node} socket={socket} sockets={sockets} />;
    switch (kind) {
        case 'keys.in':
        case 'midi.in':
            return <PlayPanel node={node} kind={kind} socket={socket} />;
        case 'audio.poly':
        case 'audio.synth':
        case 'audio.string':
            return <div className="core-voice"><SoundPicture node={node} kind={kind} /><VoicesPanel node={node} kind={kind} /></div>;
        case 'audio.organ':
            return <div className="core-voice"><Drawbars node={node} kind={kind} /><VoicesPanel node={node} kind={kind} /></div>;
        case 'note.steps':
            return <StepGrid node={node} />;
        case 'ctl.morph':
            return <MorphFader node={node} />;
        case 'audio.sampler':
            return <SamplerPanel node={node}><VoicesPanel node={node} kind={kind} /></SamplerPanel>;
        case 'audio.voice':
        case 'audio.drums':
        case 'audio.soundfont':
            return <VoicePanel node={node} kind={kind} />;
        case 'audio.sample':
        case 'audio.slicer':
            return <SamplePanel node={node} kind={kind} />;
        case 'audio.in':
            return <InputPanel node={node} />;
        case 'audio.recorder':
            return <RecorderPanel node={node} />;
        case 'audio.looper':
            return <LoopTape node={node} />;
        case 'audio.player':
            return <SongDeck node={node} />;
        case 'picture.out':
            return <PictureOutPanel node={node} />;
        case 'video.in':
            return <VideoInPanel node={node} sockets={sockets} />;
        case 'video.out':
            return <VideoOutPanel node={node} sockets={sockets} />;
        case 'audio.gain':
        case 'audio.isolator':
        case 'audio.tune':
        case 'audio.filter':
        case 'audio.eq':
        case 'audio.pitch':
        case 'audio.distortion':
        case 'audio.crush':
        case 'audio.delay':
        case 'audio.reverb':
        case 'audio.chorus':
        case 'audio.flanger':
        case 'audio.phaser':
        case 'audio.tremolo':
        case 'audio.compressor':
        case 'audio.duck':
        case 'audio.master':
            return <SoundPicture node={node} kind={kind} />;
        default:
            return recordedOf(kind) ? <VoicePanel node={node} kind={kind} /> : null;
    }
}
