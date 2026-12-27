/**
 * The generic face of a core kind: the existing AutoParamPanel for the number
 * inputs a person sets, plus what that panel cannot show.
 *
 * - Every input is on the face once, with its socket at its control. One a wire
 *   feeds is DRIVEN: it holds what the wire brings, so its dial moves by itself
 *   and its field shows what came. Only an input the face has no control for is
 *   listed as driven, with where from ({@link CoreDrivenList}).
 * - A text input is a text field, a colour input a colour well. Each is written
 *   when the person is done (Enter or leaving the field; the well on change).
 * - Saving and making are two things (`coreConfirm.ts`): a change is sent at
 *   once and runs no worker's job; Enter in a field, or on a focused dial, is
 *   also the confirm, `make <node>`, which makes every worker's job this node
 *   feeds. When one of those waits for a press, the node's header shows one
 *   small Make ({@link CoreMakeDownstream}, placed by `NodeWrapper`).
 * - A `bytes` input (a sampler's zone, a SoundFont, an impulse response) is a
 *   well: drop a file on it or choose one, and it becomes a blob the engine
 *   keeps; a blob the patch names whose bytes are not here can be supplied.
 * - A trigger input (a looper's record, a transport's play) is a small button
 *   that fires it (`fire <node.port>`): beside whatever a wire brings, and not
 *   an edit, so nothing goes into undo. An input that follows another node's
 *   output (`from`, a looper's beat) is a clock, not a press, and has none.
 */

import { memo, useCallback, useContext, useMemo, useRef, useState, type DragEvent, type KeyboardEvent } from 'react';
import { Button, IconButton, Input, Hint, NodeFold, useFoldShut, useNodeRest, type HintEntry } from '@openjammer/oj-ui';
import type { GraphNode, NodeData } from '../../engine/types';
import type { PluginManifest } from '../../engine/manifest';
import { CORE_DRIVEN_KEY, isBytesInput, isColourInput, isNumberInput, isTextInput } from '../../core/projection';
import { parseBlobRef, soundCalled } from '../../core/coreLive';
import { useCoreLive } from '../../core/coreLiveStore';
import { loadBlob, SOUND_ACCEPT, soundLetGo, WAV_KINDS, type SampleLoad } from '../../core/coreSamples';
import { colourOfHex, cssOfColour, hexOfColour } from '../../core/colourLight';
import { splitRef, type Kind, type KindPort } from '../../core/protocol';
import { portWords, refWords } from '../../core/portWords';
import { Choice } from '../params/Choice';
import { useCoreRuntime } from '../../core/coreRuntime';
import { readout } from '../../core/readout';
import { triggerInputs } from '../../core/projection';
import { useSeenValue } from '../../core/useCoreValue';
import { padsOf, zonesOf } from '../../core/coreSampler';
import { isEmptyCard } from '../../core/emptyCard';
import { dialGroups, folded } from '../../core/liveFaces';
import { faceInputs, onGenericFace } from '../../core/faceInputs';
import { carriesFiles } from '../../utils/droppedFiles';
import { useGraphStore } from '../../store/graphStore';
import { AutoParamPanel } from '../params/AutoParamPanel';
import { PLAYED_ALONG, pluginFaceParams, useCorePlugins } from '../../core/corePlugins';
import { goInside } from '../Canvas/goInside';
import { CorePluginFace } from './CorePluginFace';
import { SocketContext, useSocket } from './sockets';
import { confirmAt, useBehindDownstream } from '../../core/coreConfirm';
import { HINTS } from '../../hints';
import './CoreFace.css';

const DrivenRow = memo(function DrivenRow({ nodeId, port, from, source }: { nodeId: string; port: KindPort; from: string; source: KindPort | undefined }) {
    const shut = useFoldShut();
    // Only a value can be watched. Where it comes from is the wire, and the hint.
    const value = useSeenValue(source?.flow === 'value' ? from : null, shut);
    return <li className="core-face__driven" data-driven-input={port.name}>
        <Hint hint={`From ${refWords(from)}`}><span className="core-face__name">{portWords(port.name)}</span></Hint>
        {source?.flow === 'value' && <output className="core-face__value" aria-label={`${nodeId} ${port.name} now`}>{readout(source, value)}</output>}
    </li>;
});

/** A row's input that a wire feeds: its socket, its name and what came. */
export const FedRow = memo(function FedRow({ nodeId, port, from }: { nodeId: string; port: KindPort; from: string }) {
    const shut = useFoldShut();
    const socket = useSocket(port.name);
    const value = useSeenValue(from, shut);
    const shown = value === undefined ? '' : readout(port, value);
    return <div className="core-face__row" data-driven-input={port.name}>
        {socket}
        <span className="core-face__name">{portWords(port.name)}</span>
        <Hint hint={shown || `From ${refWords(from)}`}>
            {port.type === 'colour'
                ? <output className="core-face__colour core-face__colour--fed" style={{ background: cssOfColour(value) }} aria-label={`${nodeId} ${port.name} now ${shown}`} />
                : <output className="core-face__file" aria-label={`${nodeId} ${port.name} now`}>{shown}</output>}
        </Hint>
    </div>;
});

export function TextRow({ node, port, value, hint, name = portWords(port.name) }: { node: GraphNode; port: KindPort; value: string; hint?: HintEntry; name?: string }) {
    const socket = useSocket(port.name);
    const updateNodeData = useGraphStore((state) => state.updateNodeData);
    const binding = useCoreRuntime((state) => state.binding);
    const [draft, setDraft] = useState(value);
    // What the engine holds changed (an undo, another client): the field follows.
    const [held, setHeld] = useState(value);
    if (held !== value) {
        setHeld(value);
        setDraft(value);
    }
    const commit = () => {
        if (draft !== value) updateNodeData<NodeData>(node.id, { [port.name]: draft });
    };
    const field = <Input
        aria-label={`${node.id} ${port.name}`}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                // Saved, and confirmed: what this node feeds is made with it, the press right behind the edit.
                commit();
                confirmAt(binding, node.id, draft !== value);
            }
            if (event.key === 'Escape') setDraft(value);
            // Typing is not playing: keys stay in the field.
            event.stopPropagation();
        }}
        onMouseDown={(event) => event.stopPropagation()}
    />;
    return <label className="core-face__row">
        {socket}
        <span className="core-face__name">{name}</span>
        {hint ? <Hint {...hint}>{field}</Hint> : field}
    </label>;
}

/** A text input with a word for each choice. A word the list lacks (a model that is gone) stays chosen. */
export function ChoiceRow({ node, port, value, words }: { node: GraphNode; port: KindPort; value: string; words: readonly string[] }) {
    const updateNodeData = useGraphStore((state) => state.updateNodeData);
    const socket = useSocket(port.name);
    return <Choice label={portWords(port.name)} name={`${node.id} ${port.name}`} words={words} verbatim={!port.choices} value={value} socket={socket} onChange={(word) => updateNodeData<NodeData>(node.id, { [port.name]: word })} />;
}

function ColourRow({ node, port, value }: { node: GraphNode; port: KindPort; value: [number, number, number, number] }) {
    const updateNodeData = useGraphStore((state) => state.updateNodeData);
    const socket = useSocket(port.name);
    return <label className="core-face__row">
        {socket}
        <span className="core-face__name">{portWords(port.name)}</span>
        <input
            type="color"
            className="core-face__colour"
            aria-label={`${node.id} ${port.name}`}
            value={hexOfColour(value)}
            onMouseDown={(event) => event.stopPropagation()}
            // The well has no alpha: the alpha the input holds is kept.
            onChange={(event) => updateNodeData<NodeData>(node.id, { [port.name]: colourOfHex(event.target.value, value[3]) })}
        />
    </label>;
}

/** What a file input offers for a kind's bytes. */
function acceptFor(kind: string): string | undefined {
    if (WAV_KINDS.has(kind)) return SOUND_ACCEPT;
    if (kind === 'audio.soundfont') return '.sf2';
    return undefined;
}

/** A `bytes` input: what it names, and a well to drop or choose a file for it. */
export function BlobRow({ node, kind, port, value, accept = acceptFor(kind), name = portWords(port.name) }: { node: GraphNode; kind: string; port: KindPort; value: string; accept?: string; name?: string }) {
    const binding = useCoreRuntime((state) => state.binding);
    const socket = useSocket(port.name);
    const ref = parseBlobRef(value);
    const missing = useCoreLive((state) => (ref ? state.missing.has(ref.hash) : false));
    const sending = useCoreLive((state) => (ref ? state.sending[ref.hash] : undefined));
    const [load, setLoad] = useState<SampleLoad | null>(null);
    const [over, setOver] = useState(false);
    const fileRef = useRef<HTMLInputElement>(null);
    const take = (file: File | undefined) => {
        if (!file || !binding) return;
        setLoad({ stage: 'reading', name: file.name });
        void loadBlob(binding, node.id, port.name, file, setLoad, WAV_KINDS.has(kind) ? 'wav' : 'raw');
    };
    const drop = (event: DragEvent) => {
        setOver(false);
        const sound = WAV_KINDS.has(kind) ? soundLetGo(event.dataTransfer) : null;
        if (WAV_KINDS.has(kind) && !sound) return;
        event.preventDefault();
        event.stopPropagation();
        if (sound && 'file' in sound) void sound.file().then(take, () => undefined);
        else take(event.dataTransfer.files[0]);
    };
    const busy = load && load.stage !== 'done' && load.stage !== 'refused';
    const shown = sending
        ? `sending ${Math.round((100 * sending.sent) / Math.max(1, sending.size))}%`
        : busy
            ? `${load.stage}…`
            : ref
                ? `${soundCalled(ref)}${missing ? ' (missing)' : ''}`
                : 'empty';
    return <div
        className={`core-face__row core-face__blob${over ? ' is-drop-target' : ''}`}
        data-core-blob={port.name}
        data-blob-state={missing ? 'missing' : ref ? 'loaded' : 'empty'}
        onDragOver={(event) => {
            if (!carriesFiles(event.dataTransfer)) return;
            event.preventDefault();
            event.stopPropagation();
            setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={drop}
        onMouseDown={(event) => event.stopPropagation()}
    >
        {socket}
        <span className="core-face__name">{name}</span>
        <Hint hint={load?.stage === 'refused' ? load.reason : ref ? soundCalled(ref) : 'Drop a file here or choose one'}><span className={`core-face__file${missing ? ' core-face__file--missing' : ''}`}>{shown}</span></Hint>
        <Button variant="secondary" className="core-face__load" aria-label={`${node.id} ${port.name}: ${missing ? 'supply' : ref ? 'replace' : 'load'}`} onClick={() => fileRef.current?.click()}>
            {missing ? 'Supply…' : ref ? 'Replace…' : 'Load…'}
        </Button>
        <input
            ref={fileRef}
            type="file"
            accept={accept}
            hidden
            data-core-blob-input={`${node.id}.${port.name}`}
            onChange={(event) => {
                take(event.target.files?.[0]);
                event.target.value = '';
            }}
        />
        {load?.stage === 'refused' && <span className="core-face__problem" role="alert">{load.reason}</span>}
    </div>;
}

/** The trigger inputs of a node, each a button that fires it, with its socket. */
function TriggerRow({ node, kind, driven }: { node: GraphNode; kind: Kind; driven: Record<string, string> }) {
    const socketOf = useContext(SocketContext);
    const session = useCoreRuntime((state) => state.binding?.session);
    const [said, setSaid] = useState<string | null>(null);
    // A trigger the live panel presses itself (a recorder's start and stop) has no second button.
    const ports = triggerInputs(kind).filter((port) => onGenericFace(kind, port));
    if (!ports.length) return null;
    const fire = (port: KindPort) => {
        if (!session) return;
        setSaid(null);
        void session.fire(`${node.id}.${port.name}`).then((answer) => {
            if (!answer.ok && !answer.gone) setSaid(answer.reasons.join('; ') || `the engine refused to fire ${port.name}`);
        });
    };
    // Space and Enter on a focused button press it: they stay here, not
    // prevented, so the canvas does not take them for its transport or a node.
    const keepActivation = (event: KeyboardEvent<HTMLDivElement>) => {
        if (event.target instanceof HTMLButtonElement && (event.key === ' ' || event.key === 'Enter')) event.stopPropagation();
    };
    const row = <div className="core-face__triggers" role="group" aria-label={`${node.id} triggers`} onMouseDown={(event) => event.stopPropagation()} onKeyDown={keepActivation}>
        {ports.map((port) => <span key={port.name} className="core-face__press">{socketOf(port.name)}<Button
            variant="secondary"
            className="core-face__trigger"
            data-core-trigger={port.name}
            aria-label={`${node.id}: fire ${port.name}`}
            hint={driven[port.name] ? `Pressed by ${refWords(driven[port.name]!)} too` : undefined}
            onClick={() => fire(port)}
        >
            {portWords(port.name)}
        </Button></span>)}
        {said && <span className="core-face__problem" role="alert">{said}</span>}
    </div>;
    // One with a cable is out, so the cable is seen to end at it.
    return ports.every((port) => folded(kind.id, port.name) && !(port.name in driven)) ? <NodeFold>{row}</NodeFold> : row;
}

/** The dials that change a sampler's pads: with its pedal down and its level held, the others do nothing one hears. */
const FOR_PADS: ReadonlySet<string> = new Set(['level', 'attack']);

/** The generic face for a node of a core kind. */
export const CoreFace = memo(function CoreFace({ node, manifest, kind }: { node: GraphNode; manifest: PluginManifest; kind: Kind }) {
    const data = node.data as Record<string, unknown>;
    const driven = (data[CORE_DRIVEN_KEY] ?? {}) as Record<string, string>;
    // A plugin shows some of its parameters (`pluginFaceParams`); the rest are in More.
    const session = useCoreRuntime((state) => state.binding?.session);
    const pinned = useCorePlugins((state) => state.pinned[node.id]);
    const dropped = useCorePlugins((state) => state.dropped[node.id]);
    const sets = session?.patch.nodes.get(node.id)?.sets;
    const faceKey = kind.plugin ? [...pluginFaceParams(kind, sets?.keys() ?? [], driven, pinned, dropped)].join(',') : '';
    // What a cable of its own goes to does not wait in the fold.
    // Inside a card whose dials stand in groups, each is in its own.
    const { tucked, room } = useNodeRest();
    const { groups, front } = dialGroups(kind.id);
    const grouped = Boolean(groups);
    const waits = useCallback((port: string) => folded(kind.id, port) && ((grouped && room) || !(tucked && !tucked(port))), [kind.id, tucked, grouped, room]);
    const pads = kind.id === 'audio.sampler' && padsOf(zonesOf(data), data.pedal).length > 0;
    const fed = Object.keys(driven).join(',');
    // What is stepped by a cable keeps no time of its own.
    const stepped = kind.id === 'note.steps' && 'step' in driven && !('beats' in driven);
    const { shown, rest } = useMemo(() => {
        const face = kind.plugin ? new Set(faceKey.split(',')) : null;
        const numbers = new Map(kind.in.filter((port) => isNumberInput(port) && onGenericFace(kind, port, face) && (!pads || FOR_PADS.has(port.name) || (!PLAYED_ALONG.has(port.name) && fed.split(',').includes(port.name))) && !(stepped && port.name === 'beats')).map((port) => [port.name, waits(port.name)]));
        const only = (inFold: boolean): PluginManifest => ({ ...manifest, params: manifest.params.map((param) => (numbers.get(param.name) === inFold ? param : { ...param, hidden: true })) });
        return { shown: only(false), rest: only(true) };
    }, [manifest, kind, faceKey, waits, pads, stepped, fed]);
    const rows = kind.in.filter((port) => (isTextInput(port) || isColourInput(port)) && onGenericFace(kind, port));
    const blobs = kind.in.filter((port) => isBytesInput(port) && onGenericFace(kind, port));
    const rowsOf = (inFold: boolean) => {
        const own = rows.filter((port) => waits(port.name) === inFold);
        return own.length > 0 && <div className="core-face__rows">
            {own.map((port) => (port.name in driven
                ? <FedRow key={port.name} nodeId={node.id} port={port} from={driven[port.name]!} />
                : port.choices
                    ? <ChoiceRow key={port.name} node={node} port={port} value={typeof data[port.name] === 'string' ? data[port.name] as string : ''} words={port.choices} />
                : isTextInput(port)
                    ? <TextRow key={port.name} node={node} port={port} value={typeof data[port.name] === 'string' ? data[port.name] as string : ''} />
                    : <ColourRow key={port.name} node={node} port={port} value={(data[port.name] as [number, number, number, number]) ?? [0, 0, 0, 1]} />))}
        </div>;
    };
    const foldedRows = rowsOf(true);
    const binding = useCoreRuntime((state) => state.binding);
    // Enter on a focused dial or slider confirms what it set (the dial sent its value as it moved).
    const confirmDial = (event: KeyboardEvent<HTMLDivElement>) => {
        if (event.key !== 'Enter' || !(event.target instanceof HTMLElement)) return;
        const dial = event.target.getAttribute('role') === 'slider' || (event.target instanceof HTMLInputElement && event.target.type === 'range');
        if (!dial || !confirmAt(binding, node.id)) return;
        event.preventDefault();
        event.stopPropagation();
    };
    if (isEmptyCard(kind.id, data)) return null;
    return <div className="core-face" onKeyDown={confirmDial}>
        <TriggerRow node={node} kind={kind} driven={driven} />
        {shown.params.some((param) => !param.hidden) && <AutoParamPanel node={node} manifest={shown} />}
        {rest.params.some((param) => !param.hidden) && <NodeFold>
            <AutoParamPanel node={node} manifest={rest} />
            {!room && front && rest.params.some((param) => !param.hidden && !front.has(param.name)) && <Hint {...HINTS.allDials}><button type="button" className="core-face__more-dials" aria-label={`${node.id}: all dials`} onClick={() => goInside(node)}><i /><i /><i /></button></Hint>}
        </NodeFold>}
        {rowsOf(false)}
        {foldedRows && <NodeFold>{foldedRows}</NodeFold>}
        {blobs.length > 0 && <div className="core-face__rows" aria-label="Stored bytes">
            {blobs.map((port) => port.name in driven ? <FedRow key={port.name} nodeId={node.id} port={port} from={driven[port.name]!} /> : <BlobRow key={port.name} node={node} kind={kind.id} port={port} value={typeof data[port.name] === 'string' ? data[port.name] as string : ''} />)}
        </div>}
        <CoreDrivenList node={node} kind={kind} skip={faceInputs(kind, kind.plugin ? new Set(faceKey.split(',')) : null)} />
        {kind.plugin && <CorePluginFace node={node} kind={kind} driven={driven} />}
    </div>;
});

/**
 * The inputs of a core node that a wire drives and its card has no control for
 * (`skip` are those it has), with where from and what the wire brings now.
 * The pedal and the wheels of an instrument come from the keyboard with its
 * notes: their sockets say so.
 */
export const CoreDrivenList = memo(function CoreDrivenList({ node, kind, skip }: { node: GraphNode; kind: Kind; skip?: ReadonlySet<string> }) {
    const driven = ((node.data as Record<string, unknown>)[CORE_DRIVEN_KEY] ?? {}) as Record<string, string>;
    const session = useCoreRuntime((state) => state.binding?.session);
    const played = kind.in.some(({ name, flow }) => name === 'notes' && flow === 'event');
    // What the card shows itself (a Picture card's references, as its slots) is not listed again.
    const rows = kind.in.filter((port) => port.flow === 'value' && port.name in driven && !skip?.has(port.name) && !(played && PLAYED_ALONG.has(port.name)));
    if (!rows.length) return null;
    // The output a wire comes from, read from the session: not a store
    // subscription, or every face would render again on any edit anywhere.
    const sourceOf = (from: string): KindPort | undefined => {
        const [id, output] = splitRef(from);
        const sourceKind = session?.patch.nodes.get(id)?.kind;
        return sourceKind ? session?.kinds.get(sourceKind)?.out.find((port) => port.name === output) : undefined;
    };
    return <NodeFold><ul className="core-face__drivens" aria-label="Driven inputs">
        {rows.map((port) => {
            const from = driven[port.name]!;
            return <DrivenRow key={port.name} nodeId={node.id} port={port} from={from} source={sourceOf(from)} />;
        })}
    </ul></NodeFold>;
});

/** Make: a filled spark, the card's Make said as a glyph. */
const MAKE_GLYPH = <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true" focusable="false"><path d="M8 1.8c.5 3.4 2.4 5.6 6.2 6.2-3.8.6-5.7 2.8-6.2 6.2-.5-3.4-2.4-5.6-6.2-6.2 3.8-.6 5.7-2.8 6.2-6.2z" fill="currentColor" /></svg>;

/**
 * One small Make on a node whose changes a worker's job downstream has not
 * made yet (it waits for a press): `make <node>`, which makes every one of
 * them with what this node holds now. Gone once nothing downstream is behind.
 */
export function CoreMakeDownstream({ nodeId }: { nodeId: string }) {
    const binding = useCoreRuntime((state) => state.binding);
    const behind = useBehindDownstream(nodeId);
    if (!behind) return null;
    return <div className="core-face__make" onMouseDown={(event) => event.stopPropagation()} onKeyDown={(event) => {
        // Space and Enter press the button; they reach no canvas shortcut.
        if (event.key === ' ' || event.key === 'Enter') event.stopPropagation();
    }}>
        <IconButton
            className="core-face__make-button"
            label={`${nodeId}: ${HINTS.makeDownstream.hint}`}
            hint={HINTS.makeDownstream}
            onClick={() => confirmAt(binding, nodeId)}
            data-core-make={nodeId}
        >
            {MAKE_GLYPH}
        </IconButton>
    </div>;
}
