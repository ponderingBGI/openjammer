/**
 * Live panels for the core kinds a person plays or loads: `keys.in` and
 * `midi.in` (a piano, Play, MIDI), the instruments that play notes
 * (`audio.poly`, `audio.voice`, `audio.sampler`, `audio.soundfont`,
 * `audio.string`: the keys sounding, and a voice's family), `audio.sample`
 * (the sample, dropped or chosen, and a missing one supplied), `audio.in`
 * (what the engine hears), `audio.recorder` (record, and the takes kept),
 * and `audio.looper` (where the loop is, and a mute for each layer). A plugin kind has none: its editor,
 * learn, its other parameters and a restart are part of its face
 * (`CorePluginFace.tsx`) and its header.
 *
 * They sit above the generic face's dials. The old keyboard and sampler faces
 * are bound to the old engine's keyboard modes and buffers, so what is reused
 * is what they are drawn with: `KeyTile` keys, the sampler's slot and its
 * `WaveformView` clip card, with the old clip editor's crop handles. A
 * `keys.in` shows its number key (modes 1 to 9, `keysModes.ts`). Notes go out as `note` requests (`coreKeys`), not
 * as edits; a sample goes to the engine as a blob and the input names it.
 */

import { memo, useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { EmptyCue } from './EmptyCue';
import { HINTS } from '../../hints';
import { Button, Callout, Chip, DeviceSelect, IconButton, IconCheck, IconMute, IconSpeaker, Kbd, KeyTile, List, ListRow, Meter, StatusPill, WaveformView, Hint, type DeviceSelectItem, type MeterHandle } from '@openjammer/oj-ui';
import type { NodeData } from '../../engine/types';
import { useCoreValue } from '../../core/useCoreValue';
import { LOOPER_HELD, LOOPER_LAYERS, LOOPER_STATES, looperMute } from '../../core/liveFaces';
import type { GraphNode } from '../../engine/types';
import { pressKey, releaseKey, labelForKey, togglePlaying, toggleWebMidi, useCoreKeys, KEY_VELOCITY, PLAYABLE_KINDS, ROW_CODES, ROW_BASES, capOf, pressPedal, releasePedal } from '../../core/coreKeys';
import { ROW_OUTPUTS } from '../../core/keysModes';
import { useCoreLive } from '../../core/coreLiveStore';
import { useCoreRuntime } from '../../core/coreRuntime';
import { inWebCore } from '../../core/coreSwitch';
import { parseBlobRef } from '../../core/coreLive';
import { BLOB_DRAG_TYPE, CORE_KIND_KEY, isBlobConstant } from '../../core/nodeKeys';
import { loadSample, peaksOf, sampleProblem, type SampleLoad } from '../../core/coreSamples';
import { useCoreRelink } from '../Dialogs/coreRelinkStore';
import { noteName } from '../controls/noteNames';
import { useGraphStore } from '../../store/graphStore';
import { useAudioStore } from '../../store/audioStore';
import { useHeld, notesSourceOf } from '../../core/useHeldKeys';
import { changeAudio, listDevices, useCoreAudioSettings } from '../../core/coreAudioSettings';
import { formatDb, meterScale } from '../../utils/meterScale';
import { ControllerPanel } from './CoreControllerPanel';
import { SamplerPanel } from './CoreSamplerPanel';
import { VoicePicker } from './CoreVoicePicker';
import { SampleCrop } from './CoreSampleCrop';
import { isCropped, type Crop } from '../../core/sampleCrop';
import { PictureOutPanel } from './CorePicture';
import './RecorderNode.css';
import './MicrophoneNode.css';
import './SamplerNode.css';
import './CoreLiveFaces.css';

const BLACK = new Set([1, 3, 6, 8, 10]);

/** How hard a pointer plays a key: lower on the key is louder, as on a pad, the only touch a pointer has. */
function pointerVelocity(event: ReactPointerEvent): number {
    const box = (event.currentTarget as Element).getBoundingClientRect();
    const depth = box.height > 0 ? (event.clientY - box.top) / box.height : 0.8;
    return Math.max(0.2, Math.min(1, 0.3 + depth * 0.7)) || KEY_VELOCITY;
}

/**
 * Two octaves of piano from the octave the computer keys play. Pressing a key
 * plays it until the pointer lets go or leaves; the letter on a key is the
 * key of the computer that plays it.
 */
const Piano = memo(function Piano({ node }: { node: string }) {
    const octave = useCoreKeys((state) => state.octave);
    const held = useHeld(node);
    const pointerKeys = useRef(new Map<number, number>());
    const low = 48 + 12 * octave;
    const keys = Array.from({ length: 25 }, (_, i) => low + i);
    const down = (key: number) => (event: ReactPointerEvent) => {
        event.stopPropagation();
        event.preventDefault();
        (event.currentTarget as Element).setPointerCapture?.(event.pointerId);
        pointerKeys.current.set(event.pointerId, key);
        pressKey(node, key, pointerVelocity(event));
    };
    // Keys still held when the face goes (the canvas hid, or the node went)
    // are let go: no pointer will lift them here.
    useEffect(() => {
        const held = pointerKeys.current;
        return () => {
            for (const key of held.values()) releaseKey(node, key);
            held.clear();
        };
    }, [node]);
    const up = (event: ReactPointerEvent) => {
        const key = pointerKeys.current.get(event.pointerId);
        if (key === undefined) return;
        pointerKeys.current.delete(event.pointerId);
        releaseKey(node, key);
    };
    const whites = keys.filter((key) => !BLACK.has(key % 12));
    return <div className="core-piano" role="group" aria-label={`${node} piano`} onMouseDown={(event) => event.stopPropagation()}>
        {keys.map((key) => {
            const black = BLACK.has(key % 12);
            const index = whites.filter((white) => white < key).length;
            return <KeyTile
                key={key}
                variant={black ? 'black' : 'white'}
                className="core-piano__key"
                style={{ '--core-piano-at': black ? index - 0.3 : index } as React.CSSProperties}
                active={held.has(key)}
                aria-pressed={held.has(key)}
                aria-label={noteName(key)}
                hint={labelForKey(key, octave)}
                tabIndex={-1}
                onPointerDown={down(key)}
                onPointerUp={up}
                onPointerCancel={up}
                onLostPointerCapture={up}
                data-core-key={key}
            />;
        })}
    </div>;
});

/**
 * The old keyboard's three rows, drawn as they lie on the computer: what a
 * `keys.in` whose row output is wired plays. Each key is the letter that
 * plays it, lit while it sounds; its note is its name for a screen reader.
 * Under them Space, the pedal, held while it is down. A pointer plays them
 * as the keys of the computer do.
 */
const RowKeys = memo(function RowKeys({ node }: { node: string }) {
    const octave = useCoreKeys((state) => state.octave);
    const pedal = useCoreKeys((state) => state.pedal === node);
    const held = useHeld(node);
    const pointerKeys = useRef(new Map<number, number>());
    // Whether a pointer here put the pedal down: Space on the computer may hold it too.
    const pointerPedal = useRef(false);
    // Keys and a pedal a pointer holds when the face goes (the last row wire
    // went, and the piano takes its place) are let go: no pointer-up reaches them.
    useEffect(() => {
        const held = pointerKeys.current;
        return () => {
            for (const key of held.values()) releaseKey(node, key);
            held.clear();
            if (pointerPedal.current && useCoreKeys.getState().pedal === node) releasePedal('pointer');
            pointerPedal.current = false;
        };
    }, [node]);
    const down = (key: number, row: number) => (event: ReactPointerEvent) => {
        event.stopPropagation();
        event.preventDefault();
        (event.currentTarget as Element).setPointerCapture?.(event.pointerId);
        pointerKeys.current.set(event.pointerId, key);
        pressKey(node, key, pointerVelocity(event), row);
    };
    const up = (event: ReactPointerEvent) => {
        const key = pointerKeys.current.get(event.pointerId);
        if (key === undefined) return;
        pointerKeys.current.delete(event.pointerId);
        releaseKey(node, key);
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
        {ROW_CODES.map((codes, i) => <div key={i} className={`core-rows__row core-rows__row--${i + 1}`} data-core-row={i + 1}>
            {codes.map((code, at) => {
                const key = ROW_BASES[i]! + at + 12 * octave;
                return <KeyTile
                    key={code}
                    variant="key"
                    size={22}
                    className="core-rows__key"
                    label={capOf(code)}
                    active={held.has(key)}
                    aria-pressed={held.has(key)}
                    aria-label={`Row ${i + 1} ${capOf(code)}: ${noteName(key)}`}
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

/** Whether a wire reads one of a node's row outputs: then its keys are played as rows (`coreKeys.ts`). */
function useRowsWired(node: string): boolean {
    return useGraphStore((state) => {
        for (const conn of state.connections.values()) {
            if (conn.sourceNodeId === node && ROW_OUTPUTS.includes(conn.sourcePortId)) return true;
        }
        return false;
    });
}

/** `keys.in` and `midi.in`: Play with the computer keys, pass on Web MIDI, and the piano. */
export function PlayPanel({ node, kind }: { node: GraphNode; kind: string }) {
    const playing = useCoreKeys((state) => state.playing === node.id);
    const selected = useGraphStore((state) => state.selectedNodeIds.size === 1 && state.selectedNodeIds.has(node.id));
    const octave = useCoreKeys((state) => state.octave);
    const midi = useCoreKeys((state) => state.midi[node.id]);
    const midiProblem = useCoreKeys((state) => state.midiProblem[node.id]);
    // Its number key (`keysModes.ts`), and whether that mode is the one on.
    const number = useCoreKeys((state) => (kind === 'keys.in' ? state.modes.get(node.id) : undefined));
    const mode = useAudioStore((state) => state.currentMode);
    const moded = number !== undefined && mode === number;
    // Play pressed on another node that can play takes the keys first (`playedNode`).
    const played = useCoreKeys((state) => state.playing);
    const elsewhere = useGraphStore((state) => {
        if (played === null || played === node.id) return false;
        const other = state.nodes.get(played)?.data as Record<string, unknown> | undefined;
        return PLAYABLE_KINDS.has(String(other?.[CORE_KIND_KEY] ?? ''));
    });
    const live = playing || (!elsewhere && (moded || (mode === 1 && selected && kind === 'keys.in')));
    // In a page, a midi.in plays what the browser's devices play once MIDI is pressed.
    const page = inWebCore();
    const rows = useRowsWired(node.id) && kind === 'keys.in';
    const state = live ? `Keys play · octave ${octave >= 0 ? '+' : ''}${octave}` : kind === 'keys.in' || page ? 'Choose it to play' : 'Plays its devices';
    return <div className="core-play" data-core-live-panel={kind} onMouseDown={(event) => event.stopPropagation()}>
        <div className="core-play__bar">
            {number !== undefined && <Hint {...HINTS.keysMode} keys={String(number)}>
                <Kbd custom={moded} className={`core-play__mode${moded ? ' is-on' : ''}`} aria-label={`${node.id} number key ${number}`} data-core-keys-mode={number}>{number}</Kbd>
            </Hint>}
            <Button
                variant={playing ? 'primary' : 'secondary'}
                aria-pressed={playing}
                title={playing ? 'Stop playing with the keys of the computer (Esc)' : 'Play this node with the keys of the computer'}
                onClick={() => togglePlaying(node.id)}
            >
                Play
            </Button>
            <Button
                variant={midi ? 'primary' : 'secondary'}
                aria-pressed={Boolean(midi)}
                title={midi ? 'Stop passing on the browser’s MIDI devices' : 'Pass what the browser’s MIDI devices play to this node'}
                onClick={() => void toggleWebMidi(node.id)}
            >
                MIDI
            </Button>
            <MidiPill midi={midi} problem={midiProblem} />
            {/* Cut short in a narrow bar: the hint carries the whole of it. */}
            <Hint hint={state} describe={false}><output className="core-play__state" aria-live="polite">{state}</output></Hint>
        </div>
        {kind === 'midi.in' && <ControllerPanel node={node} />}
        {rows ? <RowKeys node={node.id} /> : <Piano node={node.id} />}
    </div>;
}

/** Whether the browser's MIDI reaches the node: a pill, the devices or the reason in its hint. */
function MidiPill({ midi, problem }: { midi: readonly string[] | undefined; problem: string | undefined }) {
    if (problem) return <StatusPill status="bad" hint={problem} data-testid="core-midi-pill">No MIDI</StatusPill>;
    if (!midi) return null;
    const names = midi.length ? `MIDI from ${midi.join(', ')}` : 'MIDI is on; no device is plugged in';
    return <StatusPill status={midi.length ? 'ok' : 'idle'} hint={names} data-testid="core-midi-pill">{midi.length ? `MIDI ${midi.length}` : 'MIDI'}</StatusPill>;
}

/** How many voices an instrument kind holds at once, where its README says. */
const VOICES: Readonly<Record<string, number>> = { 'audio.poly': 8, 'audio.voice': 16, 'audio.sampler': 16, 'audio.string': 16 };

/** An instrument kind: the notes it sounds, from whatever plays into it. */
export function VoicesPanel({ node, kind = 'audio.poly' }: { node: GraphNode; kind?: string }) {
    // The node whose notes come in, read off its driven map in its own scope.
    const driven = (node.data as { coreDriven?: unknown }).coreDriven;
    const from = notesSourceOf(node.id, driven);
    const held = useHeld(from ?? '');
    // Fed by one row of a keys.in: the keys of that row alone, as this page plays it.
    const row = rowOfDriven(driven);
    const octave = useCoreKeys((state) => state.octave);
    const inRow = (key: number) => {
        if (!row) return true;
        const low = ROW_BASES[row - 1]! + 12 * octave;
        return key >= low && key < low + ROW_CODES[row - 1]!.length;
    };
    const keys = [...held].filter(inRow).sort((a, b) => a - b);
    const most = VOICES[kind];
    return <div className="core-voices" data-core-live-panel={kind}>
        <span className="core-voices__count">{most ? `${Math.min(most, keys.length)}/${most}` : keys.length}</span>
        <span className="core-voices__notes" aria-label={`${node.id} sounds`}>
            {keys.length ? keys.slice(0, most ?? 8).map(noteName).join(' ') : from ? 'silent' : 'nothing plays into it'}
        </span>
    </div>;
}

/** The row (1 to 3) of a keys.in an instrument's notes come from, by the output its driven map names; 0 for none. */
function rowOfDriven(driven: unknown): number {
    const from = driven && typeof driven === 'object' ? (driven as Record<string, unknown>).notes : undefined;
    const match = typeof from === 'string' ? /\.row([1-3])$/.exec(from) : null;
    return match ? Number(match[1]) : 0;
}

/** `audio.voice` and `audio.soundfont`: what it plays, by name, a picker for it, and the notes it sounds. */
export function VoicePanel({ node, kind = 'audio.voice' }: { node: GraphNode; kind?: 'audio.voice' | 'audio.soundfont' }) {
    return <div className="core-voice" data-core-live-panel={kind}>
        <VoicePicker node={node} kind={kind} />
        <VoicesPanel node={node} kind={kind} />
    </div>;
}

/**
 * `audio.in`: what comes in, on the old Microphone card's meter, and where
 * from. The engine hears one input for the whole patch, as the old app's one
 * microphone stream was; choosing it here moves the running engine to it
 * (`audio input`), as the Audio settings do.
 */
export function InputPanel({ node }: { node: GraphNode }) {
    const session = useCoreRuntime((state) => state.binding?.session ?? null);
    const input = useCoreLive((state) => state.input);
    const known = useCoreLive((state) => state.audioKnown);
    const inputs = useCoreAudioSettings((state) => state.inputs);
    const listed = useCoreAudioSettings((state) => state.listed);
    const changing = useCoreAudioSettings((state) => state.changing === 'input');
    const refused = useCoreAudioSettings((state) => state.refused);
    const [open, setOpen] = useState(false);
    const [asked, setAsked] = useState(false);
    const meter = useRef<MeterHandle>(null);
    const readout = useRef<HTMLSpanElement>(null);
    const hub = useCoreRuntime((state) => state.hub);
    const page = inWebCore();
    // The level and its dB on the app's one scale, with no React work per value.
    useEffect(() => {
        if (!hub) return undefined;
        let said = '';
        const show = (value: string | undefined) => {
            const level = Number(value ?? 0);
            meter.current?.setSignal(meterScale(level));
            const text = formatDb(level);
            if (text === said || !readout.current) return;
            said = text;
            readout.current.textContent = text;
        };
        show(hub.get(`${node.id}.peak`));
        return hub.subscribe(`${node.id}.peak`, show);
    }, [hub, node.id]);
    useEffect(() => {
        // A page has no devices to list: it hears no input.
        if (session && !listed && !page) void listDevices(session);
    }, [session, listed, page]);
    // What the engine hears now, as it said it: the device list is for the choices, and may be older.
    const current = input?.device ?? 'off';
    // What the engine hears may be no listed device (a file played as the input).
    const heard = input?.device;
    const items = useMemo<DeviceSelectItem[]>(() => [
        { id: 'off', label: 'No input' },
        ...inputs.map((device) => ({ id: device.name, label: device.name })),
        ...(heard && !inputs.some((device) => device.name === heard) ? [{ id: heard, label: heard }] : []),
    ], [inputs, heard]);
    const choose = (name: string) => {
        setOpen(false);
        setAsked(true);
        void changeAudio(session, 'input', name);
    };
    if (page) {
        return <div className="core-input" data-core-live-panel="audio.in">
            <StatusPill status="idle" hint={HINTS.pageNoInput}>No input</StatusPill>
        </div>;
    }
    return <div className="core-input" data-core-live-panel="audio.in" onMouseDown={(event) => event.stopPropagation()}>
        <div className={`mic-stage core-input__stage${input ? '' : ' is-muted'}`}>
            <div className="mic-level">
                <Meter ref={meter} bars={12} height={36} barWidth={5} label={`${node.id} input level`} />
                <span ref={readout} className="oj-node__readout mic-db">-∞ dB</span>
            </div>
        </div>
        <Hint {...HINTS.inputRoute} hint={!input && known ? (listed && inputs.length === 0 ? 'No sound input here' : 'No input: choose one') : HINTS.inputRoute.hint} describe={false}><div className="mic-route">
            <DeviceSelect
                items={items}
                value={current}
                open={open}
                onToggle={() => setOpen((was) => !was)}
                onSelect={choose}
                ariaLabel={`${node.id} input device`}
                placeholder={known ? 'No input' : '…'}
                disabled={!session || changing || (listed && inputs.length === 0)}
            />
            {input && input.latencyMs > 0 && <div className="oj-node__meta"><Chip tone={input.latencyMs <= 12 ? 'success' : 'neutral'} hint={HINTS.inputLatency}>{`${Math.round(input.latencyMs)} ms in`}</Chip></div>}
            {asked && refused && !changing && <p className="core-play__note core-play__note--problem" role="alert">{refused}</p>}
        </div></Hint>
    </div>;
}

/** `m:ss`, the one time format on the Recorder card. */
function formatClock(seconds: number): string {
    const safe = Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
    return `${Math.floor(safe / 60)}:${Math.floor(safe % 60).toString().padStart(2, '0')}`;
}

/**
 * `audio.recorder`: the old Recorder card. The clock is the take's length as
 * the engine says it; Record and Stop fire `start` and `stop`, which is a
 * performer's gesture and not an edit (nothing goes into undo, and the patch
 * keeps no "recording" in its file). Each take the engine kept beside the
 * patch is listed, and is dragged out as the bytes it is: onto the canvas as
 * a sample player, onto a sampler, onto a track.
 */
export function RecorderPanel({ node }: { node: GraphNode }) {
    const session = useCoreRuntime((state) => state.binding?.session);
    const data = node.data as Record<string, unknown>;
    const driven = (data.coreDriven ?? {}) as Record<string, string>;
    const recording = Number(useCoreValue(`${node.id}.recording`) ?? 0) >= 0.5;
    const length = Number(useCoreValue(`${node.id}.length`) ?? 0);
    const takes = useCoreLive((state) => state.takes[node.id] ?? EMPTY_TAKES);
    const [said, setSaid] = useState<string | null>(null);
    const fed = 'audio' in driven;
    const press = () => {
        if (!session) return;
        setSaid(null);
        const port = recording ? 'stop' : 'start';
        void session.fire(`${node.id}.${port}`).then((answer) => {
            if (!answer.ok && !answer.gone) setSaid(answer.reasons.join('; ') || `the engine refused to ${port}`);
        });
    };
    // A take is made by an engine, which keeps it beside the patch: a page records nothing.
    if (inWebCore()) {
        return <div className="core-recorder recorder-node" data-core-live-panel="audio.recorder">
            <StatusPill status="idle" hint={HINTS.pageNoRecord}>No takes</StatusPill>
        </div>;
    }
    return <div className="core-recorder recorder-node" data-core-live-panel="audio.recorder" onMouseDown={(event) => event.stopPropagation()} onKeyDown={(event) => {
        if (event.target instanceof HTMLButtonElement && (event.key === ' ' || event.key === 'Enter')) event.stopPropagation();
    }}>
        <div className={`recorder-clock${recording ? ' is-recording' : ''}`}>
            <output className="recorder-clock__time" aria-label={`${node.id} take length`} aria-live="off">{formatClock(recording || takes.length ? length : 0)}</output>
        </div>
        <Button
            variant={recording ? 'node' : 'danger'}
            className="recorder-arm"
            aria-pressed={recording}
            disabled={!session}
            title={recording ? 'End the take' : fed ? `Record what reaches ${node.id} until Stop, or until its seconds run out` : 'Wire sound into its audio input, then Record'}
            onClick={press}
        >
            {recording ? 'Stop' : 'Record'}
        </Button>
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
    </div>;
}

const EMPTY_TAKES: readonly { constant: string; seconds: number }[] = [];

/** What the looper's state chip is tinted with: a take being made, a loop held, or neither. */
function looperTone(state: number): 'danger' | 'warning' | 'neutral' {
    if (state === 1 || state === 2 || state === 4) return 'danger';
    return state === LOOPER_HELD ? 'warning' : 'neutral';
}

/**
 * One layer of a looper and its mute. A mute is the layer's `mute<n>` input,
 * so a press is an edit, undone like any other; a mute a wire drives says by
 * what, and shows what the wire brings. A muted number with no layer yet is
 * listed too: the next layer of that number comes in muted.
 */
const LooperLayer = memo(function LooperLayer({ node, n, recorded, set, from }: { node: string; n: number; recorded: boolean; set: boolean; from: string | undefined }) {
    const updateNodeData = useGraphStore((state) => state.updateNodeData);
    const brought = useCoreValue(from ?? null);
    const muted = from ? Number(brought ?? 0) >= 0.5 : set;
    const name = `Layer ${n}`;
    return <ListRow
        role="listitem"
        className={`core-looper__layer${muted ? ' is-muted' : ''}${recorded ? '' : ' is-empty'}`}
        data-looper-layer={n}
        aria-label={`${name}${muted ? ', muted' : ''}${recorded ? '' : ', not recorded yet'}`}
        actions={<IconButton
            variant="ghost"
            className="core-looper__mute"
            label={muted ? `Unmute ${name}` : `Mute ${name}`}
            aria-pressed={muted}
            disabled={Boolean(from)}
            title={from ? `Muted by ${from}` : muted ? `Unmute ${name}` : `Mute ${name}`}
            onClick={() => updateNodeData<NodeData>(node, { [looperMute(n)]: muted ? 0 : 1 })}
            icon={muted ? <IconMute size={13} /> : <IconSpeaker size={13} />}
        />}
    >
        <span className="core-looper__name">{name}</span>
        {from ? <span className="core-looper__from">← {from}</span> : !recorded && <span className="core-looper__from">next take</span>}
    </ListRow>;
});

/** `audio.looper`: where the loop stands and how far round it is, and its layers, each with a mute. */
export function LooperPanel({ node }: { node: GraphNode }) {
    const updateNodeData = useGraphStore((state) => state.updateNodeData);
    const state = Math.round(Number(useCoreValue(`${node.id}.state`) ?? 0));
    const position = Number(useCoreValue(`${node.id}.position`) ?? 0);
    const layers = Math.min(LOOPER_LAYERS, Math.max(0, Math.round(Number(useCoreValue(`${node.id}.layers`) ?? 0))));
    const data = node.data as Record<string, unknown>;
    const driven = (data.coreDriven ?? {}) as Record<string, string>;
    const wired = ['record', 'play', 'stop', 'pause', 'clear', 'undo'].filter((port) => port in driven);
    const set = (n: number) => Number(data[looperMute(n)] ?? 0) >= 0.5;
    // Every layer recorded, and past them every number muted or wired that a next take would come in under.
    const numbers = Array.from({ length: LOOPER_LAYERS }, (_, i) => i + 1);
    const shown = Math.max(layers, ...numbers.filter((n) => set(n) || looperMute(n) in driven));
    const own = numbers.filter((n) => n <= layers && !(looperMute(n) in driven));
    const allMuted = own.length > 0 && own.every(set);
    // The button moves the mutes it owns; a layer a wire mutes is the wire's, and the label says so.
    const wiredLayer = numbers.some((n) => n <= layers && looperMute(n) in driven);
    const bulk = `${allMuted ? 'Unmute' : 'Silence'} every layer${wiredLayer ? ' no wire mutes' : ''}`;
    // One edit for every layer, so one undo puts them all back.
    const silenceAll = () => updateNodeData<NodeData>(node.id, Object.fromEntries(own.map((n) => [looperMute(n), allMuted ? 0 : 1])));
    // Space and Enter on a focused control press it, and stay off the canvas keymap.
    const keepActivation = (event: KeyboardEvent<HTMLDivElement>) => {
        if (event.target instanceof HTMLButtonElement && (event.key === ' ' || event.key === 'Enter')) event.stopPropagation();
    };
    return <div className="core-looper" data-core-live-panel="audio.looper" onMouseDown={(event) => event.stopPropagation()} onKeyDown={keepActivation}>
        <div className="core-play__bar">
            <Chip tone={looperTone(state)}>{LOOPER_STATES[state] ?? `state ${state}`}</Chip>
            <span className="core-looper__ring" aria-label={`${node.id} position`} style={{ '--core-looper-at': Math.min(1, Math.max(0, position)) } as React.CSSProperties} />
            <IconButton
                variant="node"
                className="core-looper__silence"
                label={bulk}
                title={bulk}
                aria-pressed={allMuted}
                disabled={!own.length}
                onClick={silenceAll}
                icon={allMuted ? <IconMute size={16} /> : <IconSpeaker size={16} />}
            />
        </div>
        {shown > 0 && <List className="core-looper__layers" aria-label={`${node.id} layers`}>
            {numbers.slice(0, shown).map((n) => <LooperLayer key={n} node={node.id} n={n} recorded={n <= layers} set={set(n)} from={driven[looperMute(n)]} />)}
        </List>}
        <p className="core-play__note">{wired.length ? `Played by ${wired.map((port) => `${port} ← ${driven[port]}`).join(', ')}` : 'Press record below, or wire a pulse or a controller into it'}</p>
    </div>;
}

/** A number input of a node, or its default when it has none. */
function numberOf(node: GraphNode, port: string, fallback: number): number {
    const value = Number((node.data as Record<string, unknown>)[port]);
    return Number.isFinite(value) ? value : fallback;
}

/** `audio.sample`: the sample it plays and its crop, a well to drop or choose another, and a missing one supplied. */
export function SamplePanel({ node }: { node: GraphNode }) {
    const binding = useCoreRuntime((state) => state.binding);
    const updateNodeData = useGraphStore((state) => state.updateNodeData);
    const crop: Crop = { start: numberOf(node, 'start', 0), end: numberOf(node, 'end', 1) };
    const driven = ((node.data as Record<string, unknown>).coreDriven ?? {}) as Record<string, string>;
    // The edges that moved, in one edit, so one undo puts the crop back.
    const setCrop = (next: Crop) => updateNodeData<NodeData>(node.id, {
        ...(next.start !== crop.start ? { start: next.start } : {}),
        ...(next.end !== crop.end ? { end: next.end } : {}),
    });
    const constant = String((node.data as Record<string, unknown>).sample ?? '');
    const ref = parseBlobRef(constant);
    const missing = useCoreLive((state) => (ref ? state.missing.get(ref.hash) : undefined));
    const sending = useCoreLive((state) => (ref ? state.sending[ref.hash] : undefined));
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
        void loadSample(binding, node.id, file, setLoad);
    };
    const drop = (event: DragEvent) => {
        event.preventDefault();
        event.stopPropagation();
        setOver(false);
        // A row of the library: the input names its bytes, which are beside the patch already.
        const constant = event.dataTransfer.getData(BLOB_DRAG_TYPE);
        if (constant && binding) {
            // A row that loads clears what a file that did not load left said.
            if (isBlobConstant(constant)) void binding.setInput(node.id, 'sample', constant, 'Load sample').then((ok) => ok && setLoad(null));
            return;
        }
        take(event.dataTransfer.files[0]);
    };
    const shown = ref && peaks?.hash === ref.hash ? peaks : null;
    const problem = load?.stage === 'refused' ? load.reason : null;
    return <div className="core-sample sampler-body" data-core-live-panel="audio.sample" onMouseDown={(event) => event.stopPropagation()}>
        <div
            className={`sampler-slot${over ? ' is-drop-target' : ''}${shown && !missing ? ' has-sample' : ''}`}
            onDragOver={(event) => {
                if (!event.dataTransfer.types.includes('Files') && !event.dataTransfer.types.includes(BLOB_DRAG_TYPE)) return;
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
                        peaks={shown.peaks}
                        durationLabel={`${(shown.seconds * Math.max(0, crop.end - crop.start)).toFixed(2)} s`}
                        name={ref?.name || 'sample'}
                        dropTarget={over}
                        overlay={<SampleCrop crop={crop} onCrop={setCrop} label={node.id} driven={{ start: driven.start, end: driven.end }} />}
                    /></Hint>
                    {/* Dropping is not the only way: a key reaches the picker too. */}
                    <Button variant="ghost" className="core-sample__replace" onClick={() => fileRef.current?.click()}>
                        {`Replace ${ref?.name || 'the sample'}…`}
                    </Button>
                </>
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
            accept="audio/*,.wav,.mp3,.ogg,.flac,.aiff,.m4a"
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
        {sending && <p className="core-sample__progress" role="status">Sending {Math.round((100 * sending.sent) / Math.max(1, sending.size))}%</p>}
        {problem && <p className="core-sample__problem" role="alert">{problem}</p>}
    </div>;
}

/** The live panel for a kind, or nothing when it has none. */
export function CoreLivePanel({ kind, node, plugin = false }: { kind: string; node: GraphNode; plugin?: boolean }) {
    // A plugin node has no panel above its dials: what it needs is part of its face (`CorePluginFace`).
    if (plugin) return null;
    switch (kind) {
        case 'keys.in':
        case 'midi.in':
            return <PlayPanel node={node} kind={kind} />;
        case 'audio.poly':
        case 'audio.string':
            return <VoicesPanel node={node} kind={kind} />;
        case 'audio.sampler':
            return <SamplerPanel node={node}><VoicesPanel node={node} kind={kind} /></SamplerPanel>;
        case 'audio.voice':
        case 'audio.soundfont':
            return <VoicePanel node={node} kind={kind} />;
        case 'audio.sample':
            return <SamplePanel node={node} />;
        case 'audio.in':
            return <InputPanel node={node} />;
        case 'audio.recorder':
            return <RecorderPanel node={node} />;
        case 'audio.looper':
            return <LooperPanel node={node} />;
        case 'picture.out':
            return <PictureOutPanel node={node} />;
        default:
            return null;
    }
}
