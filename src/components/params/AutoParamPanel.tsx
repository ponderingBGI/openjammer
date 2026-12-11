import { useMemo, useState } from 'react';
import { Button, Input, Knob, ParamRow, StatusPill, Hint, type HintEntry } from '@openjammer/oj-ui';
import type { GraphNode, NodeData } from '../../engine/types';
import type { ParamDecl, PluginManifest } from '../../engine/manifest';
import { HOSTED_PLUGIN_DESCRIPTOR_KEY, type HostedPluginDescriptor } from '../../engine/dynamicRegistry';
import { getInvoke, isTauri } from '../../ai/tauri';
import { useGraphStore } from '../../store/graphStore';
import './AutoParamPanel.css';
import { formatParam, KNOB_LIMIT, LONG_TABLE, seededParamIds, stepFor, togglePinnedParam } from './paramModel';

/*
 * Above KNOB_LIMIT parameters the panel is a TABLE and rows are the right shape:
 * a hosted plugin with sixty controls needs a scannable list, not sixty dials.
 * At or below it the node is an instrument and deserves to look like one, so the
 * controls become real `Knob`s — the thing that makes a node read as something
 * you play rather than something you configure. Only a LONG_TABLE scrolls: a
 * shorter one shows every row, so no card ends halfway through a slider.
 */

function displayName(param: ParamDecl): string {
    const parts = param.module?.split('/').filter(Boolean) ?? [];
    return parts.length > 1 ? `${parts.slice(1).join(' › ')} › ${param.name}` : param.name || `Parameter ${param.id + 1}`;
}

function groupParams(params: readonly ParamDecl[]): Array<{ name: string; params: ParamDecl[] }> {
    const groups = new Map<string, ParamDecl[]>();
    for (const param of params) {
        const group = param.module?.split('/').filter(Boolean)[0] ?? '';
        groups.set(group, [...(groups.get(group) ?? []), param]);
    }
    return [...groups].map(([name, members]) => ({ name: members.length === 1 ? '' : name, params: members }));
}

function WindowGlyph({ node, descriptor }: { node: GraphNode; descriptor: HostedPluginDescriptor }) {
    const [open, setOpen] = useState(false);
    if (!descriptor.has_gui) return null;
    const toggle = async () => {
        const invoke = getInvoke();
        if (!invoke || !isTauri()) return;
        const command = open ? 'plugin_editor_close' : 'plugin_editor_open';
        await invoke(command, open ? { nodeId: node.id } : { nodeId: node.id, descriptor });
        setOpen(!open);
    };
    return <Button className="plugin-window-glyph" aria-label={`${open ? 'Close' : 'Open'} ${descriptor.name} window`} aria-pressed={open} onClick={() => void toggle()} title="Open plugin window"><span aria-hidden="true">↗</span></Button>;
}

/**
 * `hints`: a few words for a parameter, by its name, shown on hover of its dial or row.
 * `rows`: always rows, each on one line (name, slider, value), at the width of what
 * holds the panel: for a panel set among other rows (a Picture card's More).
 */
export function AutoParamPanel({ node, manifest, hints, rows = false }: { node: GraphNode; manifest: PluginManifest; hints?: (name: string) => HintEntry | undefined; rows?: boolean }) {
    const updateNodeData = useGraphStore((state) => state.updateNodeData);
    const beginGesture = useGraphStore((state) => state.beginGesture);
    const endGesture = useGraphStore((state) => state.endGesture);
    const data = node.data as Record<string, unknown>;
    const descriptor = data[HOSTED_PLUGIN_DESCRIPTOR_KEY] as HostedPluginDescriptor | undefined;
    const pinned = Array.isArray(data.pinnedParams) ? data.pinnedParams.filter((id): id is number => typeof id === 'number') : [];
    const touched = Array.isArray(data.touchedParams) ? data.touchedParams.filter((id): id is number => typeof id === 'number') : [];
    const [query, setQuery] = useState('');
    const [closedGroups, setClosedGroups] = useState<Set<string>>(() => new Set(manifest.params.length > LONG_TABLE ? groupParams(manifest.params).slice(1).map((group) => group.name) : []));
    const params = useMemo(() => manifest.params.filter((param) => !param.hidden && `${param.name} ${param.module ?? ''}`.toLowerCase().includes(query.toLowerCase())), [manifest.params, query]);
    const shownPinned = seededParamIds(pinned, touched).map((id) => manifest.params.find((param) => param.id === id)).filter((param): param is ParamDecl => Boolean(param));
    const asKnobs = !rows && manifest.params.filter((param) => !param.hidden && !param.readOnly).length <= KNOB_LIMIT;
    // A filter and pins are for a long list: the ones shown, not the ones hidden.
    // A filter still filtering stays, so that it can be cleared.
    const long = manifest.params.filter((param) => !param.hidden).length > LONG_TABLE;

    const dial = (param: ParamDecl) => {
        const stored = data[param.name];
        const value = typeof stored === 'number' && Number.isFinite(stored) ? stored : param.default;
        // Frequencies want a log sweep; everything else is linear. A cutoff knob
        // that crawls at the bottom and leaps at the top is a knob that lies.
        const log = param.min > 0 && param.max / param.min >= 100;
        const hint = hints?.(param.name);
        const knob = <Knob
            key={`knob:${param.id}`}
            label={displayName(param)}
            value={value}
            min={param.min}
            max={param.max}
            log={log}
            defaultValue={param.default}
            disabled={param.readOnly}
            format={(next) => formatParam(param, next)}
            onChange={(next) => { if (Number.isFinite(next)) updateNodeData<NodeData>(node.id, { [param.name]: next, touchedParams: [...touched.filter((id) => id !== param.id), param.id].slice(-4) }); }}
            onCommit={() => endGesture()}
            onPointerDown={() => beginGesture()}
        />;
        return hint ? <Hint key={`knob:${param.id}`} {...hint}>{knob}</Hint> : knob;
    };

    const row = (param: ParamDecl, inPinned = false) => {
        const stored = data[param.name];
        const value = typeof stored === 'number' && Number.isFinite(stored) ? stored : param.default;
        const label = displayName(param);
        const hint = hints?.(param.name);
        const element = <ParamRow key={`${inPinned ? 'pin' : 'all'}:${param.id}`} label={label} value={value} valueText={formatParam(param, value)} min={param.min} max={param.max} step={stepFor(param)} readOnly={param.readOnly} pinned={pinned.includes(param.id)} hint={hint} onLabelClick={() => updateNodeData<NodeData>(node.id, { pinnedParams: togglePinnedParam(pinned, param.id) })} onGestureStart={beginGesture} onGestureEnd={endGesture} onChange={(next) => { if (!Number.isFinite(next)) return; updateNodeData<NodeData>(node.id, { [param.name]: next, touchedParams: [...touched.filter((id) => id !== param.id), param.id].slice(-4) }); }} />;
        return hint ? <Hint key={`${inPinned ? 'pin' : 'all'}:${param.id}`} {...hint}>{element}</Hint> : element;
    };

    // A handful of parameters is an instrument FACE — real dials, sitting inside
    // the node's own body padding. Above KNOB_LIMIT it is a TABLE, and a table
    // wants the full width of the card, its own scroller and a footer, so it
    // bleeds out to the card edges instead.
    return <div className={rows ? 'auto-param-panel auto-param-panel--rows' : asKnobs ? 'auto-param-panel auto-param-panel--dials' : 'auto-param-panel auto-param-panel--table'}>
        {descriptor && <div className="auto-param-panel__window"><span>{descriptor.vendor}</span><WindowGlyph node={node} descriptor={descriptor} /></div>}
        {(long || query !== '') && <Input aria-label="Filter parameters" placeholder="filter parameters" value={query} onChange={(event) => setQuery(event.target.value)} />}
        <div className={long ? 'auto-param-panel__scroll auto-param-panel__scroll--long' : 'auto-param-panel__scroll'}>
            {long && <section className="auto-param-panel__pinned"><h3>Pinned</h3>{shownPinned.length ? shownPinned.map((param) => row(param, true)) : <p>⌐ pin the ones you play — click a name</p>}</section>}
            {asKnobs
                ? <div className="auto-param-panel__dials">{params.map((param) => dial(param))}</div>
                : groupParams(params).map((group) => <section key={group.name || 'ungrouped'}>
                {group.name && <button type="button" className="auto-param-panel__group" aria-expanded={!closedGroups.has(group.name)} onClick={() => setClosedGroups((current) => { const next = new Set(current); if (next.has(group.name)) next.delete(group.name); else next.add(group.name); return next; })}>{closedGroups.has(group.name) ? '▸' : '⌄'} {group.name}<span>{group.params.length} params</span></button>}
                {!closedGroups.has(group.name) && group.params.map((param) => row(param))}
            </section>)}
            {manifest.params.length === 0 && <p className="auto-param-panel__empty">No parameters</p>}
        </div>
        {descriptor && <footer className="plugin-node-footer"><button type="button" aria-label={`Bypass ${descriptor.name}`} aria-pressed={data.pluginBypassed === true} onClick={() => updateNodeData<NodeData>(node.id, { pluginBypassed: data.pluginBypassed !== true })}>⊸</button>{descriptor.latency_samples > 0 && <Hint hint={`Delay-compensated at the master.`}><span>+{descriptor.latency_samples} smp aligned</span></Hint>}{data.pluginStateDirty === true && <StatusPill status="warn" className="plugin-node-footer__unsaved" title="Unsaved plugin state — Ctrl+S">Unsaved</StatusPill>}</footer>}
    </div>;
}
