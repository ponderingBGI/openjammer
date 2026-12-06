/**
 * Live panels for the core kinds a person plays or loads: `keys.in` and
 * `midi.in` (a piano, Play, MIDI), the instruments that play notes
 * (`audio.poly`, `audio.voice`, `audio.sampler`, `audio.soundfont`,
 * `audio.string`: the keys sounding, and a voice's family), `audio.sample`
 * (the sample, dropped or chosen, and a missing one supplied), `audio.in`
 * (what the engine hears), `audio.recorder` (record, and the takes kept),
 * `audio.looper` (where the loop is) and every plugin kind (how its host
 * runs, its own editor, saving its state, a restart after a crash).
 *
 * They sit above the generic face's dials. The old keyboard and sampler faces
 * are bound to the old engine's keyboard modes and buffers, so what is reused
 * is what they are drawn with: `KeyTile` keys, the sampler's slot and its
 * `WaveformView` clip card. Notes go out as `note` requests (`coreKeys`), not
 * as edits; a sample goes to the engine as a blob and the input names it.
 */

import { memo, useEffect, useMemo, useRef, useState, type DragEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { Button, Callout, Chip, KeyTile, Select, WaveformView } from '@openjammer/oj-ui';
import type { NodeData } from '../../engine/types';
import { useCoreValue } from '../../core/useCoreValue';
import { LOOPER_STATES, VOICE_FAMILIES } from '../../core/liveFaces';
import type { GraphNode } from '../../engine/types';
import { pressKey, releaseKey, labelForKey, togglePlaying, toggleWebMidi, useCoreKeys, KEY_VELOCITY } from '../../core/coreKeys';
import { useCoreLive } from '../../core/coreLiveStore';
import { useCoreRuntime } from '../../core/coreRuntime';
import { parseBlobRef } from '../../core/coreLive';
import { loadSample, peaksOf, sampleProblem, type SampleLoad } from '../../core/coreSamples';
import { noteName } from '../controls/noteNames';
import { useGraphStore } from '../../store/graphStore';
import './SamplerNode.css';
import './CoreLiveFaces.css';

const EMPTY: readonly number[] = [];
const BLACK = new Set([1, 3, 6, 8, 10]);

/** The keys a node sounds: this page's and everyone else's. */
function useHeld(node: string): ReadonlySet<number> {
    const mine = useCoreKeys((state) => state.down[node] ?? EMPTY);
    const others = useCoreLive((state) => state.heldByOthers[node] ?? EMPTY);
    return useMemo(() => new Set([...mine, ...others]), [mine, others]);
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
        // Lower on the key is louder, as on a pad: the only touch a pointer has.
        const box = (event.currentTarget as Element).getBoundingClientRect();
        const depth = box.height > 0 ? (event.clientY - box.top) / box.height : 0.8;
        pressKey(node, key, Math.max(0.2, Math.min(1, 0.3 + depth * 0.7)) || KEY_VELOCITY);
    };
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

/** `keys.in` and `midi.in`: Play with the computer keys, pass on Web MIDI, and the piano. */
export function PlayPanel({ node, kind }: { node: GraphNode; kind: string }) {
    const playing = useCoreKeys((state) => state.playing === node.id);
    const selected = useGraphStore((state) => state.selectedNodeIds.size === 1 && state.selectedNodeIds.has(node.id));
    const octave = useCoreKeys((state) => state.octave);
    const midi = useCoreKeys((state) => state.midi[node.id]);
    const midiProblem = useCoreKeys((state) => state.midiProblem[node.id]);
    const live = playing || (selected && kind === 'keys.in');
    return <div className="core-play" data-core-live-panel={kind} onMouseDown={(event) => event.stopPropagation()}>
        <div className="core-play__bar">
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
            <output className="core-play__state" aria-live="polite">
                {live ? `Keys play · octave ${octave >= 0 ? '+' : ''}${octave}` : kind === 'keys.in' ? 'Choose it to play' : 'Plays its devices'}
            </output>
        </div>
        <Piano node={node.id} />
        {midi && <p className="core-play__note">{midi.length ? `MIDI from ${midi.join(', ')}` : 'MIDI is on; no device is plugged in'}</p>}
        {midiProblem && <p className="core-play__note core-play__note--problem">{midiProblem}</p>}
    </div>;
}

/** How many voices an instrument kind holds at once, where its README says. */
const VOICES: Readonly<Record<string, number>> = { 'audio.poly': 8, 'audio.voice': 16, 'audio.sampler': 16, 'audio.string': 16 };

/** An instrument kind: the notes it sounds, from whatever plays into it. */
export function VoicesPanel({ node, kind = 'audio.poly' }: { node: GraphNode; kind?: string }) {
    const session = useCoreRuntime((state) => state.binding?.session);
    // The node whose notes come in: read off the patch, not a store subscription.
    const from = useMemo(() => {
        const from = session?.patch.wires.get(`${node.id}.notes`);
        return from ? from.slice(0, from.lastIndexOf('.')) : null;
        // eslint-disable-next-line react-hooks/exhaustive-deps -- the driven map changes when the wires into this node do
    }, [session, node.data]);
    const held = useHeld(from ?? '');
    const keys = [...held].sort((a, b) => a - b);
    const most = VOICES[kind];
    return <div className="core-voices" data-core-live-panel={kind}>
        <span className="core-voices__count">{most ? `${Math.min(most, keys.length)}/${most}` : keys.length}</span>
        <span className="core-voices__notes" aria-label={`${node.id} sounds`}>
            {keys.length ? keys.slice(0, most ?? 8).map(noteName).join(' ') : from ? 'silent' : 'nothing plays into it'}
        </span>
    </div>;
}

/** `audio.voice`: the family it plays, by name, over the notes it sounds. */
export function VoicePanel({ node }: { node: GraphNode }) {
    const updateNodeData = useGraphStore((state) => state.updateNodeData);
    const data = node.data as Record<string, unknown>;
    const family = Math.round(typeof data.family === 'number' ? data.family : 0);
    const driven = 'family' in ((data.coreDriven ?? {}) as Record<string, string>);
    return <div className="core-voice" onMouseDown={(event) => event.stopPropagation()}>
        <Select
            aria-label={`${node.id} family`}
            value={String(family)}
            disabled={driven}
            title={driven ? 'A wire drives the family' : 'The voice it plays'}
            onChange={(event) => updateNodeData<NodeData>(node.id, { family: Number(event.target.value) })}
        >
            {VOICE_FAMILIES.map((name, n) => <option key={name} value={n}>{name}</option>)}
        </Select>
        <VoicesPanel node={node} kind="audio.voice" />
    </div>;
}

/** `audio.in`: what the engine hears, or how to make it hear. */
export function InputPanel({ node }: { node: GraphNode }) {
    const input = useCoreLive((state) => state.input);
    const known = useCoreLive((state) => state.audioKnown);
    const peak = Number(useCoreValue(`${node.id}.peak`) ?? 0);
    return <div className="core-input" data-core-live-panel="audio.in">
        {input
            ? <>
                <Chip>{input.device}</Chip>
                <span className="core-input__meter" aria-label={`${node.id} level`} style={{ '--core-input-level': Math.min(1, Math.max(0, peak)) } as React.CSSProperties} />
            </>
            : <p className="core-play__note">{known ? 'The engine hears no input: serve the patch with --input default (or --input-file a.wav).' : 'Asking the engine what it hears…'}</p>}
    </div>;
}

/** `audio.recorder`: record while held open, and the takes it kept beside the patch. */
export function RecorderPanel({ node }: { node: GraphNode }) {
    const updateNodeData = useGraphStore((state) => state.updateNodeData);
    const data = node.data as Record<string, unknown>;
    const driven = (data.coreDriven ?? {}) as Record<string, string>;
    const open = typeof data.gate === 'number' && data.gate >= 0.5;
    const recording = Number(useCoreValue(`${node.id}.recording`) ?? 0) >= 0.5;
    const takes = useCoreLive((state) => state.takes[node.id] ?? EMPTY_TAKES);
    const triggered = 'start' in driven || 'stop' in driven;
    return <div className="core-recorder" data-core-live-panel="audio.recorder" onMouseDown={(event) => event.stopPropagation()}>
        <div className="core-play__bar">
            <Button
                variant={open ? 'primary' : 'secondary'}
                aria-pressed={open}
                disabled={'gate' in driven}
                title={'gate' in driven ? `The gate is driven by ${driven.gate}` : open ? 'Stop the take' : 'Record until pressed again (holds the gate open)'}
                onClick={() => updateNodeData<NodeData>(node.id, { gate: open ? 0 : 1 })}
            >
                {open ? 'Stop' : 'Record'}
            </Button>
            <output className="core-play__state" aria-live="polite">{recording ? 'Recording' : triggered ? 'Waits for start' : 'Ready'}</output>
        </div>
        {takes.length > 0 && <ul className="core-recorder__takes" aria-label={`${node.id} takes`}>
            {[...takes].reverse().slice(0, 3).map((take) => {
                const ref = parseBlobRef(take.constant);
                return <li key={take.constant} title={`${take.constant}: set an input to it to keep the take in the patch`}>
                    <span>{ref?.name || 'take'}</span>
                    <span>{take.seconds.toFixed(2)} s</span>
                </li>;
            })}
        </ul>}
    </div>;
}

const EMPTY_TAKES: readonly { constant: string; seconds: number }[] = [];

/** `audio.looper`: where the loop stands and how far round it is. */
export function LooperPanel({ node }: { node: GraphNode }) {
    const state = Math.round(Number(useCoreValue(`${node.id}.state`) ?? 0));
    const position = Number(useCoreValue(`${node.id}.position`) ?? 0);
    const driven = ((node.data as Record<string, unknown>).coreDriven ?? {}) as Record<string, string>;
    const wired = ['record', 'play', 'stop', 'clear', 'undo'].filter((port) => port in driven);
    return <div className="core-looper" data-core-live-panel="audio.looper">
        <div className="core-play__bar">
            <Chip>{LOOPER_STATES[state] ?? `state ${state}`}</Chip>
            <span className="core-looper__ring" aria-label={`${node.id} position`} style={{ '--core-looper-at': Math.min(1, Math.max(0, position)) } as React.CSSProperties} />
        </div>
        <p className="core-play__note">{wired.length ? `Played by ${wired.map((port) => `${port} ← ${driven[port]}`).join(', ')}` : 'Press record below, or wire a pulse or a controller into it'}</p>
    </div>;
}

/** A plugin kind: how its host runs, its own editor, its state saved, a restart after a crash. */
export function PluginPanel({ node }: { node: GraphNode }) {
    const session = useCoreRuntime((state) => state.binding?.session);
    const plugin = useCoreLive((state) => state.plugins[node.id]);
    const [said, setSaid] = useState<string | null>(null);
    const ask = (line: string) => {
        if (!session) return;
        setSaid(null);
        void session.request(line).then((answer) => {
            if (!answer.ok && !answer.gone) setSaid(answer.reasons.join('; ') || `the engine refused ${line}`);
        });
    };
    const state = plugin?.state ?? 'starting';
    return <div className="core-plugin" data-core-live-panel="plugin" data-plugin-state={state} onMouseDown={(event) => event.stopPropagation()}>
        <div className="core-play__bar">
            <Chip>{state}{plugin?.latency ? ` · ${plugin.latency} late` : ''}</Chip>
            {state === 'stopped'
                ? <Button variant="primary" onClick={() => ask(`restart ${node.id}`)} title={plugin?.said || 'Start its host anew'}>Restart</Button>
                : <Button
                    variant={plugin?.editor ? 'primary' : 'secondary'}
                    aria-pressed={Boolean(plugin?.editor)}
                    disabled={state !== 'running'}
                    onClick={() => ask(`${plugin?.editor ? 'editor-close' : 'editor-open'} ${node.id}`)}
                    title="The plugin's own editor, in a window of its own"
                >
                    Editor
                </Button>}
            <Button variant="secondary" disabled={state !== 'running'} onClick={() => ask(`save ${node.id}`)} title="Keep what the plugin holds now as its state, beside the patch">Save</Button>
        </div>
        {state === 'stopped' && plugin?.said && <p className="core-play__note core-play__note--problem">{plugin.said}</p>}
        {state === 'missing' && <p className="core-play__note core-play__note--problem">Not on this computer: the node is a stub that keeps its values. Install the plugin and run oj plugins scan.</p>}
        {plugin && !plugin.confined && state === 'running' && <p className="core-play__note">Runs unconfined.</p>}
        {said && <p className="core-play__note core-play__note--problem" role="alert">{said}</p>}
    </div>;
}

/** `audio.sample`: the sample it plays, a well to drop or choose another, and a missing one supplied. */
export function SamplePanel({ node }: { node: GraphNode }) {
    const binding = useCoreRuntime((state) => state.binding);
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
        take(event.dataTransfer.files[0]);
    };
    const shown = ref && peaks?.hash === ref.hash ? peaks : null;
    const problem = load?.stage === 'refused' ? load.reason : null;
    return <div className="core-sample sampler-body" data-core-live-panel="audio.sample" onMouseDown={(event) => event.stopPropagation()}>
        <div
            className={`sampler-slot${over ? ' is-drop-target' : ''}${shown && !missing ? ' has-sample' : ''}`}
            onDragOver={(event) => {
                if (!event.dataTransfer.types.includes('Files')) return;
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
                    <WaveformView
                        className="sampler-clip"
                        peaks={shown.peaks}
                        durationLabel={`${shown.seconds.toFixed(2)} s`}
                        name={ref?.name || 'sample'}
                        dropTarget={over}
                        title="Drop another file here to play it instead"
                    />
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
                    <p className="sampler-empty__hint">
                        {missing
                            ? 'Its bytes are not on this computer. Drop the file or choose it.'
                            : ref
                                ? `${ref.name || 'a sample'} is loading`
                                : 'or drop an audio file here'}
                    </p>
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
            </Callout>
        )}
        {sending && <p className="core-sample__progress" role="status">Sending {Math.round((100 * sending.sent) / Math.max(1, sending.size))}%</p>}
        {problem && <p className="core-sample__problem" role="alert">{problem}</p>}
    </div>;
}

/** The live panel for a kind, or nothing when it has none. */
export function CoreLivePanel({ kind, node, plugin = false }: { kind: string; node: GraphNode; plugin?: boolean }) {
    if (plugin) return <PluginPanel node={node} />;
    switch (kind) {
        case 'keys.in':
        case 'midi.in':
            return <PlayPanel node={node} kind={kind} />;
        case 'audio.poly':
        case 'audio.sampler':
        case 'audio.soundfont':
        case 'audio.string':
            return <VoicesPanel node={node} kind={kind} />;
        case 'audio.voice':
            return <VoicePanel node={node} />;
        case 'audio.sample':
            return <SamplePanel node={node} />;
        case 'audio.in':
            return <InputPanel node={node} />;
        case 'audio.recorder':
            return <RecorderPanel node={node} />;
        case 'audio.looper':
            return <LooperPanel node={node} />;
        default:
            return null;
    }
}
