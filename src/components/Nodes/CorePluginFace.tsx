/**
 * What a hosted plugin's node adds to the generic face, so that it plays like
 * any other node rather than a window with a wrapper round it:
 *
 * - its exposed parameters are the face's own dials and ports (the generic
 *   face draws them; nothing here);
 * - "Learn" opens the plugin's editor and gives the next control touched
 *   there a port and a dial on this node;
 * - "More" lists the parameters that are not ports yet, from `params`: each
 *   can be made a port (and so a dial) with one press, and a port the patch
 *   does not set or wire can be given back;
 * - a node whose plugin stopped says why where its dials are, with Restart;
 * - the footer says what is true of the plugin and nowhere else: how late its
 *   sound comes out (lined up by the engine), and whether it may hold
 *   settings that were not saved yet (Ctrl+S keeps them).
 */

import { useEffect, useState } from 'react';
import { Button, Callout, Input, Toggle } from '@openjammer/oj-ui';
import type { GraphNode, NodeData } from '../../engine/types';
import type { Kind } from '../../core/protocol';
import { useCoreLive } from '../../core/coreLiveStore';
import { useCoreRuntime } from '../../core/coreRuntime';
import { exposeParam, forgetLearning, hideParam, learnControl, paramLabel, readParams, restartPlugin, useCorePlugins } from '../../core/corePlugins';
import type { CoreParam } from '../../core/CoreSession';
import { useGraphStore } from '../../store/graphStore';
import './CorePluginFace.css';

const EMPTY: readonly CoreParam[] = [];

/** Above this many, the More list has a filter. */
const FILTER_FROM = 12;

function MoreList({ node, kind, driven }: { node: GraphNode; kind: Kind; driven: Record<string, string> }) {
    const params = useCorePlugins((state) => state.params[node.id] ?? EMPTY);
    const [query, setQuery] = useState('');
    const [busy, setBusy] = useState<string | null>(null);
    useEffect(() => {
        void readParams(node.id);
    }, [node.id, kind]);
    const session = useCoreRuntime((state) => state.binding?.session);
    // The ports the patch sets or wires: the engine refuses to hide them.
    const sets = session?.patch.nodes.get(node.id)?.sets;
    const set = new Set([...Object.keys(driven), ...(sets ? sets.keys() : [])]);
    const q = query.trim().toLowerCase();
    const shown = params.filter((param) => !q || param.name.toLowerCase().includes(q) || paramLabel(param.name).toLowerCase().includes(q));
    const more = shown.filter((param) => !param.port);
    const ports = shown.filter((param) => param.port);
    const act = async (param: CoreParam) => {
        setBusy(param.name);
        await (param.port ? hideParam(node.id, param.name) : exposeParam(node.id, param.index));
        setBusy(null);
    };
    const row = (param: CoreParam) => (
        <li key={param.index} className="core-plugin-more__row" data-plugin-param={param.name} data-plugin-param-port={param.port ? 'port' : 'more'}>
            <span className="core-plugin-more__name" title={`${param.name} (parameter ${param.index})`}>{paramLabel(param.name)}</span>
            <Button
                variant="ghost"
                className="core-plugin-more__act"
                aria-label={param.port ? `Hide ${paramLabel(param.name)} from the node` : `Show ${paramLabel(param.name)} on the node`}
                title={param.port
                    ? set.has(param.name) ? 'Set or wired in the patch: unset or unwire it to hide it' : 'Give this dial and port back to the list'
                    : 'Make this a dial and a port of the node'}
                disabled={busy !== null || (param.port && set.has(param.name))}
                loading={busy === param.name}
                onClick={() => void act(param)}
            >
                {param.port ? '−' : '+'}
            </Button>
        </li>
    );
    return <div className="core-plugin-more" role="region" aria-label={`${node.id} parameters`}>
        {params.length > FILTER_FROM && (
            <Input
                aria-label="Filter parameters"
                placeholder="filter parameters"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => event.stopPropagation()}
            />
        )}
        {params.length === 0 && <p className="core-plugin-more__empty">Reading the parameters…</p>}
        {more.length > 0 && <ul className="core-plugin-more__list" aria-label="Not on the node">{more.map(row)}</ul>}
        {ports.length > 0 && <>
            <h4 className="core-plugin-more__heading">On the node</h4>
            <ul className="core-plugin-more__list" aria-label="On the node">{ports.map(row)}</ul>
        </>}
        {params.length > 0 && shown.length === 0 && <p className="core-plugin-more__empty">Nothing matches.</p>}
    </div>;
}

/** The plugin parts of a plugin node's face: learn, the More list, a stopped plugin, the footer. */
export function CorePluginFace({ node, kind, driven }: { node: GraphNode; kind: Kind; driven: Record<string, string> }) {
    const plugin = useCoreLive((state) => state.plugins[node.id]);
    const learning = useCorePlugins((state) => state.learning[node.id] === true);
    const unsaved = useCorePlugins((state) => state.unsaved[node.id] === true);
    const others = useCorePlugins((state) => state.params[node.id]?.filter((param) => !param.port).length);
    const updateNodeData = useGraphStore((state) => state.updateNodeData);
    const [open, setOpen] = useState(false);
    const state = plugin?.state ?? 'starting';
    const ramp = (node.data as Record<string, unknown>).ramp === 1;
    const running = state === 'running';
    return <div className="core-plugin-face" data-plugin-state={state} onMouseDown={(event) => event.stopPropagation()} onDoubleClick={(event) => event.stopPropagation()}>
        {state === 'stopped' && (
            <Callout variant="warning" title={kind.plugin?.instrument ? 'Stopped: silent' : 'Stopped: sound passes through'} className="core-plugin-face__stopped">
                <span>{plugin?.said || 'Its plugin host ended.'} The rest of the patch plays on.</span>
                <Button variant="primary" onClick={() => void restartPlugin(node.id)}>Restart</Button>
            </Callout>
        )}
        {state === 'missing' && (
            <Callout variant="info" title="Not on this computer" className="core-plugin-face__stopped">
                The node keeps its values, wires and state. Install the plugin and scan again in the Browser.
            </Callout>
        )}
        <div className="core-plugin-face__bar">
            <Button
                variant={learning ? 'primary' : 'secondary'}
                aria-pressed={learning}
                disabled={!running}
                title={learning ? 'Touch a control in the plugin’s window: it becomes a dial here. Press again to stop waiting.' : 'Give the next control you touch in the plugin’s window a dial and a port on this node'}
                onClick={() => void (learning ? forgetLearning(node.id) : learnControl(node.id))}
            >
                {learning ? 'Touch a control…' : 'Learn'}
            </Button>
            <Button
                variant="ghost"
                aria-expanded={open}
                title="The parameters that are not dials yet"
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
                {plugin?.latency ? <span title="The engine delays the paths beside it to match">+{plugin.latency} smp aligned</span> : <span>{kind.plugin?.format.toUpperCase()}</span>}
                {plugin && running && !plugin.confined && <span className="core-plugin-face__unconfined" title="This plugin's host runs without confinement"> · unconfined</span>}
            </span>
            <i className={unsaved ? 'is-dirty' : ''} title={unsaved ? 'The plugin may hold settings not saved yet: Ctrl+S keeps them with the patch' : 'Its settings are kept with the patch'} aria-label={unsaved ? 'Unsaved plugin settings' : undefined} />
        </footer>
    </div>;
}
