/**
 * What a hosted plugin's node adds to the generic face, so that it plays like
 * any other node rather than a window with a wrapper round it:
 *
 * - its exposed parameters are the face's own dials and ports (the generic
 *   face draws them; nothing here);
 * - "Learn" opens the plugin's editor and gives the next control touched
 *   there a port and a dial on this node; pressed again, the engine stops
 *   waiting (`unlearn`);
 * - the face shows a few parameters (`pluginFaceParams`): the first ones
 *   unless taken off by hand, those the patch sets or wires, and those put
 *   there by hand. "More" lists
 *   every parameter from `params`: one press puts one on the node (a port of
 *   the kind already, or exposed then), and one takes it off again;
 * - a node whose plugin stopped says why where its dials are, with Restart;
 * - the footer says what is true of the plugin and nowhere else: how late its
 *   sound comes out (lined up by the engine).
 */

import { useEffect, useState, type KeyboardEvent } from 'react';
import { HINTS } from '../../hints';
import { Button, Callout, Input, StatusPill, Toggle, Hint, IconChevronRight } from '@openjammer/oj-ui';
import type { GraphNode, NodeData } from '../../engine/types';
import type { Kind } from '../../core/protocol';
import { useCoreLive } from '../../core/coreLiveStore';
import { useCoreRuntime } from '../../core/coreRuntime';
import { goToSound, nextSound } from '../../core/nextSound';
import { usePluginSounds } from '../../core/pluginSounds';
import { songId } from '../../core/coreSongNotes';
import { nodeName } from '../../engine/registry';
import { dropParam, exposeParam, hideParam, learnControl, isPluginParam, paramLabel, pinParam, pluginFaceParams, readParams, restartPlugin, stopLearning, useCorePlugins } from '../../core/corePlugins';
import type { CoreParam, CoreSession } from '../../core/CoreSession';
import { useGraphStore } from '../../store/graphStore';
import { sentence } from '../Bench/coreBench';
import { CoreMissingPlugin } from './CoreMissingPlugin';
import './CorePluginFace.css';

const EMPTY: readonly CoreParam[] = [];

/** Above this many, the More list has a filter. */
const FILTER_FROM = 12;

/** Parameters past this index are not ports until one is exposed (`MAX_PARAMS` in `core/oj/src/plugins.rs`). */
const FIRST_PORTS = 128;

/** Whether another node of this one's kind has a port on its face by hand: the kind's ports are theirs too. */
function pinnedElsewhere(session: CoreSession | undefined, node: string, port: string): boolean {
    const kind = session?.patch.nodes.get(node)?.kind;
    if (!session || !kind) return false;
    const pinned = useCorePlugins.getState().pinned;
    for (const [other, placed] of session.patch.nodes) {
        if (other !== node && placed.kind === kind && pinned[other]?.includes(port)) return true;
    }
    return false;
}

/** Space and Enter on a focused button press it, and reach no canvas shortcut (as `TriggerRow` in CoreFace). */
function keepActivation(event: KeyboardEvent<HTMLElement>): void {
    if (event.target instanceof HTMLButtonElement && (event.key === ' ' || event.key === 'Enter')) event.stopPropagation();
}

function MoreList({ node, kind, driven }: { node: GraphNode; kind: Kind; driven: Record<string, string> }) {
    const listed = useCorePlugins((state) => state.params[node.id]);
    const params = listed ?? EMPTY;
    const pinned = useCorePlugins((state) => state.pinned[node.id]);
    const dropped = useCorePlugins((state) => state.dropped[node.id]);
    const [query, setQuery] = useState('');
    const [busy, setBusy] = useState<string | null>(null);
    useEffect(() => {
        void readParams(node.id);
    }, [node.id, kind]);
    const session = useCoreRuntime((state) => state.binding?.session);
    // The ports the patch sets or wires stay on the face, and the engine refuses to hide them.
    const sets = session?.patch.nodes.get(node.id)?.sets;
    const held = new Set([...Object.keys(driven), ...(sets ? sets.keys() : [])]);
    const face = pluginFaceParams(kind, sets?.keys() ?? [], driven, pinned, dropped);
    const q = query.trim().toLowerCase();
    const shown = params.filter((param) => !q || param.name.toLowerCase().includes(q) || paramLabel(param.name).toLowerCase().includes(q));
    const off = shown.filter((param) => !face.has(param.name));
    const on = shown.filter((param) => face.has(param.name));
    const act = async (param: CoreParam) => {
        setBusy(param.name);
        if (face.has(param.name)) {
            dropParam(node.id, param.name);
            // A port exposed past the first ones goes back to the engine's list
            // too, unless another node of the kind has it on its face.
            if (param.index >= FIRST_PORTS && !pinnedElsewhere(session, node.id, param.name)) await hideParam(node.id, param.name);
        } else if (param.port) pinParam(node.id, param.name);
        else await exposeParam(node.id, param.index);
        setBusy(null);
    };
    const row = (param: CoreParam) => {
        const onFace = face.has(param.name);
        return <li key={param.index} className="core-plugin-more__row" data-plugin-param={param.name} data-plugin-param-port={onFace ? 'face' : param.port ? 'port' : 'more'}>
            <Hint hint={`${param.name} (parameter ${param.index + 1})`}><span className="core-plugin-more__name">{paramLabel(param.name)}</span></Hint>
            <Button
                variant="ghost"
                className="core-plugin-more__act"
                aria-label={onFace ? `Take ${paramLabel(param.name)} off the node` : `Put ${paramLabel(param.name)} on the node`}
                title={onFace
                    ? held.has(param.name) ? 'Set or wired in the patch, so it stays on the node: unset or unwire it first' : 'Take this dial and socket off the node; it stays here'
                    : 'Put this on the node as a dial and a socket'}
                disabled={busy !== null || (onFace && held.has(param.name))}
                loading={busy === param.name}
                onClick={() => void act(param)}
            >
                {onFace ? '−' : '+'}
            </Button>
        </li>;
    };
    // A double-click in the list is a quick press of its buttons, not the plugin's window.
    return <div className="core-plugin-more" role="region" aria-label={`${node.id} parameters`} onDoubleClick={(event) => event.stopPropagation()}>
        {params.length > FILTER_FROM && (
            <Input
                aria-label="Filter parameters"
                placeholder="Filter parameters"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => event.stopPropagation()}
            />
        )}
        {!listed && <p className="core-plugin-more__empty">Reading the parameters…</p>}
        {listed?.length === 0 && <p className="core-plugin-more__empty">This plugin has no parameters.</p>}
        {on.length > 0 && <>
            <h4 className="core-plugin-more__heading">On the node</h4>
            <ul className="core-plugin-more__list" aria-label="On the node">{on.map(row)}</ul>
        </>}
        {off.length > 0 && <>
            <h4 className="core-plugin-more__heading">More</h4>
            <ul className="core-plugin-more__list" aria-label="Not on the node">{off.map(row)}</ul>
        </>}
        {params.length > 0 && shown.length === 0 && <p className="core-plugin-more__empty">Nothing matches.</p>}
    </div>;
}

/** To the next of the sounds the plugin has, and back: with a hand, or a pad that was put on one of them. */
function Turns({ node, kind }: { node: GraphNode; kind: Kind }) {
    const many = usePluginSounds(({ sounds }) => sounds.filter((sound) => sound.kind === kind.id).length > 1);
    if (!many) return null;
    return <span className="core-plugin-face__turns">
        {([-1, 1] as const).map((by) => {
            const says = by > 0 ? 'Next sound' : 'Previous sound';
            return <Hint key={by} hint={says}>
                <button
                    type="button"
                    data-press={`${by > 0 ? 'sound' : 'before'}.${songId(node.id)}`}
                    className={`core-plugin-face__turn core-plugin-face__turn--${by > 0 ? 'on' : 'back'}`}
                    aria-label={`${nodeName(node)}: ${says.toLowerCase()}`}
                    onClick={() => void goToSound(nextSound(node.id, by), true)}
                    onDoubleClick={(event) => event.stopPropagation()}
                ><IconChevronRight /></button>
            </Hint>;
        })}
    </span>;
}

/** The plugin parts of a plugin node's face: learn, the More list, a stopped plugin, the footer. */
export function CorePluginFace({ node, kind, driven }: { node: GraphNode; kind: Kind; driven: Record<string, string> }) {
    const plugin = useCoreLive((state) => state.plugins[node.id]);
    const learning = useCorePlugins((state) => state.learning[node.id] === true);
    const pinned = useCorePlugins((state) => state.pinned[node.id]);
    const dropped = useCorePlugins((state) => state.dropped[node.id]);
    const listed = useCorePlugins((state) => state.params[node.id]);
    const session = useCoreRuntime((state) => state.binding?.session);
    const face = pluginFaceParams(kind, session?.patch.nodes.get(node.id)?.sets.keys() ?? [], driven, pinned, dropped);
    // Before `params` is read, the kind's own ports past the face are known.
    const others = listed ? listed.filter((param) => !face.has(param.name)).length : kind.in.filter((port) => isPluginParam(kind, port) && !face.has(port.name)).length;
    const updateNodeData = useGraphStore((state) => state.updateNodeData);
    const [open, setOpen] = useState(false);
    // Learn pressed again: waiting for the engine to take it back.
    const [stopping, setStopping] = useState(false);
    const learn = async () => {
        if (!learning) {
            await learnControl(node.id);
            return;
        }
        setStopping(true);
        try {
            await stopLearning(node.id);
        } finally {
            setStopping(false);
        }
    };
    const state = plugin?.state ?? 'starting';
    // The count on More is every parameter not on the face: read them once the plugin runs.
    const running = state === 'running';
    useEffect(() => {
        if (running && !listed) void readParams(node.id);
    }, [running, listed, node.id]);
    const ramp = (node.data as Record<string, unknown>).ramp === 1;
    return <div className="core-plugin-face" data-plugin-state={state} onMouseDown={(event) => event.stopPropagation()} onKeyDown={keepActivation}>
        {state === 'stopped' && (
            <Callout variant="warning" title={kind.plugin?.instrument ? 'Stopped: silent' : 'Stopped: sound passes through'} className="core-plugin-face__stopped">
                <span>{sentence(plugin?.said ?? '') || 'Its plugin host ended.'} The rest of the patch plays on.</span>
                <Button variant="primary" onClick={() => void restartPlugin(node.id)}>Restart</Button>
            </Callout>
        )}
        {state === 'held' && (
            <StatusPill
                status="warn"
                className="core-plugin-face__held"
                title="Held back in Safe Mode: the node keeps its values, wires and state. Start the engine normally to hear it."
            >
                Safe Mode
            </StatusPill>
        )}
        {state === 'missing' && (
            <CoreMissingPlugin node={node} kind={kind}>
                <Callout variant="info" title="Not on this computer" className="core-plugin-face__stopped">
                    Values and wires are kept. Install it, then look for plugins.
                </Callout>
            </CoreMissingPlugin>
        )}
        <div className="core-plugin-face__bar">
            <Button
                variant={learning ? 'primary' : 'secondary'}
                aria-pressed={learning}
                disabled={!running || stopping}
                loading={stopping}
                title={learning ? 'Touch a control in the plugin’s window: it becomes a dial here. Press again to stop waiting.' : 'Give the next control you touch in the plugin’s window a dial and a port on this node'}
                onClick={() => void learn()}
            >
                {learning ? 'Touch a control…' : 'Learn'}
            </Button>
            <Button
                variant="ghost"
                aria-expanded={open}
                title="Every parameter of the plugin: put one on the node, or take one off"
                onClick={() => setOpen((value) => !value)}
            >
                {open ? '⌄' : '▸'} More{others ? ` · ${others}` : ''}
            </Button>
        </div>
        {open && <>
            <MoreList node={node} kind={kind} driven={driven} />
            <div className="core-plugin-face__ramp">
                <Toggle
                    label="Smooth automation"
                    description="Moves a changed value across its block instead of jumping (ramp)"
                    checked={ramp}
                    onChange={(checked) => updateNodeData<NodeData>(node.id, { ramp: checked ? 1 : 0 })}
                />
            </div>
        </>}
        <footer className="plugin-node-footer core-plugin-face__footer">
            <span>
                {plugin?.latency ? <Hint {...HINTS.pluginLatency}><span>+{plugin.latency} smp aligned</span></Hint> : <span>{kind.plugin?.format.toUpperCase()}</span>}
                {plugin && running && !plugin.confined && <Hint {...HINTS.pluginUnconfined}><span className="core-plugin-face__unconfined"> · unconfined</span></Hint>}
            </span>
            {running && <Turns node={node} kind={kind} />}
        </footer>
    </div>;
}
