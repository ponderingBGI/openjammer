import { useMemo, useState } from 'react';
import { Input, Knob, ParamRow, Hint, type HintEntry } from '@openjammer/oj-ui';
import type { GraphNode, NodeData } from '../../engine/types';
import type { ParamDecl, PluginManifest } from '../../engine/manifest';
import { useGraphStore } from '../../store/graphStore';
import { CORE_DRIVEN_KEY } from '../../core/nodeKeys';
import { useGestureBracket } from '../Nodes/nodeControls';
import { PortDial } from '../Nodes/PortDial';
import './AutoParamPanel.css';
import { choiceAt, isSwitch } from '../../core/portWords';
import { Choice } from './Choice';
import { OpenNumber } from './OpenNumber';
import { formatParam, KNOB_LIMIT, KNOBS_IN_A_ROW, LONG_TABLE, onStep, seededParamIds, stepFor, togglePinnedParam } from './paramModel';

/*
 * Above KNOB_LIMIT parameters the panel is a TABLE and rows are the right shape:
 * a hosted plugin with sixty controls needs a scannable list, not sixty dials.
 * At or below it the node is an instrument and deserves to look like one, so the
 * controls become real `Knob`s — the thing that makes a node read as something
 * you play rather than something you configure. Only a LONG_TABLE scrolls: a
 * shorter one shows every row, so no card ends halfway through a slider.
 *
 * What is no amount is no dial: a value that chooses is a `Choice` (above the
 * dials, a switch below them), and one with no ends an `OpenNumber`, below them too.
 */

function displayName(param: ParamDecl): string {
    if (param.shownAs) return param.shownAs;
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

/** A number between two ends: what a dial or a slider is for. */
const isAmount = (param: ParamDecl) => !param.choices && !param.open;

/**
 * `hints`: a few words for a parameter, by its name, shown on hover of its dial or row.
 * `rows`: always rows, each on one line (name, slider, value), at the width of what
 * holds the panel: for a panel set among other rows (a Picture card's More).
 */
export function AutoParamPanel({ node, manifest, hints, rows = false }: { node: GraphNode; manifest: PluginManifest; hints?: (name: string) => HintEntry | undefined; rows?: boolean }) {
    const updateNodeData = useGraphStore((state) => state.updateNodeData);
    // Opened by the first change, whatever made it: one turn is one step of undo.
    const gesture = useGestureBracket();
    const data = node.data as Record<string, unknown>;
    const driven = (data[CORE_DRIVEN_KEY] ?? {}) as Record<string, string>;
    const pinned = Array.isArray(data.pinnedParams) ? data.pinnedParams.filter((id): id is number => typeof id === 'number') : [];
    const touched = Array.isArray(data.touchedParams) ? data.touchedParams.filter((id): id is number => typeof id === 'number') : [];
    const [query, setQuery] = useState('');
    const [closedGroups, setClosedGroups] = useState<Set<string>>(() => new Set(manifest.params.length > LONG_TABLE ? groupParams(manifest.params).slice(1).map((group) => group.name) : []));
    const params = useMemo(() => manifest.params.filter((param) => !param.hidden && `${param.name} ${param.module ?? ''}`.toLowerCase().includes(query.toLowerCase())), [manifest.params, query]);
    const shownPinned = seededParamIds(pinned, touched).map((id) => manifest.params.find((param) => param.id === id)).filter((param): param is ParamDecl => Boolean(param));
    const asKnobs = !rows && manifest.params.filter((param) => !param.hidden && !param.readOnly && isAmount(param)).length <= KNOB_LIMIT;
    // A filter and pins are for a long list: the ones shown, not the ones hidden.
    // A filter still filtering stays, so that it can be cleared.
    const long = manifest.params.filter((param) => !param.hidden).length > LONG_TABLE;

    const valueOf = (param: ParamDecl) => {
        const stored = data[param.name];
        return typeof stored === 'number' && Number.isFinite(stored) ? stored : param.default;
    };
    const write = (param: ParamDecl, next: number) => {
        if (Number.isFinite(next)) updateNodeData<NodeData>(node.id, { [param.name]: next, touchedParams: [...touched.filter((id) => id !== param.id), param.id].slice(-4) });
    };

    /** A value that chooses, or one with no ends. */
    const other = (param: ParamDecl) => <PortDial key={`other:${param.id}`} node={node.id} port={param.name} from={driven[param.name]} value={valueOf(param)}>{({ value, driven: held, socket }, turn) => {
        const set = (next: number) => (turn ? turn(next) : write(param, next));
        const label = displayName(param);
        return param.choices
            ? <Choice label={label} name={`${node.id} ${label.toLowerCase()}`} words={param.choices} value={param.choices[choiceAt(param.choices, value)]!} driven={held || param.readOnly} socket={socket} hint={hints?.(param.name)} onChange={(word) => set(param.choices!.indexOf(word))} />
            : <OpenNumber param={param} label={label} value={value} driven={held || Boolean(param.readOnly)} socket={socket} onChange={set} />;
    }}</PortDial>;

    const dial = (param: ParamDecl) => {
        const value = valueOf(param);
        // Frequencies want a log sweep; everything else is linear. A cutoff knob
        // that crawls at the bottom and leaps at the top is a knob that lies.
        const log = param.min > 0 && param.max / param.min >= 100;
        const hint = hints?.(param.name);
        return <PortDial key={`knob:${param.id}`} node={node.id} port={param.name} from={driven[param.name]} value={value}>{(dialled, turn) => {
            const knob = <Knob
                {...dialled}
                label={displayName(param)}
                min={param.min}
                max={param.max}
                log={log}
                step={param.step}
                defaultValue={param.default}
                disabled={param.readOnly}
                format={(next) => formatParam(param, next)}
                onChange={(next) => { gesture.begin(); (turn ?? ((to: number) => write(param, to)))(onStep(param, next)); }}
                onCommit={gesture.end}
            />;
            return hint ? <Hint {...hint}>{knob}</Hint> : knob;
        }}</PortDial>;
    };

    const row = (param: ParamDecl, inPinned = false) => {
        if (!isAmount(param)) return other(param);
        const value = valueOf(param);
        const label = displayName(param);
        const hint = hints?.(param.name);
        return <PortDial key={`${inPinned ? 'pin' : 'all'}:${param.id}`} node={node.id} port={param.name} from={driven[param.name]} value={value}>{(dialled, turn) => {
            const element = <ParamRow {...dialled} label={label} valueText={formatParam(param, dialled.value)} min={param.min} max={param.max} step={stepFor(param)} readOnly={param.readOnly} pinned={pinned.includes(param.id)} hint={hint} onLabelClick={() => updateNodeData<NodeData>(node.id, { pinnedParams: togglePinnedParam(pinned, param.id) })} onGestureStart={gesture.begin} onGestureEnd={gesture.end} onChange={(next) => (turn ?? ((to: number) => write(param, to)))(onStep(param, next))} />;
            return hint ? <Hint {...hint}>{element}</Hint> : element;
        }}</PortDial>;
    };

    const amounts = params.filter(isAmount);
    /** Above the dials what it is, below them its switches and the numbers with no ends. */
    const others = (above: boolean) => {
        const own = params.filter((param) => !isAmount(param) && above === Boolean(param.choices && !isSwitch(param.choices)));
        return own.length > 0 && <div className="auto-param-panel__others">{own.map(other)}</div>;
    };

    // A handful of parameters is an instrument FACE — real dials, sitting inside
    // the node's own body padding. Above KNOB_LIMIT it is a TABLE, and a table
    // wants the full width of the card, and its own scroller, so it
    // bleeds out to the card edges instead.
    return <div className={rows ? 'auto-param-panel auto-param-panel--rows' : asKnobs ? 'auto-param-panel auto-param-panel--dials' : 'auto-param-panel auto-param-panel--table'}>
        {(long || query !== '') && <Input aria-label="Filter parameters" placeholder="filter parameters" value={query} onChange={(event) => setQuery(event.target.value)} />}
        <div className={long ? 'auto-param-panel__scroll auto-param-panel__scroll--long' : 'auto-param-panel__scroll'}>
            {long && <section className="auto-param-panel__pinned"><h3>Pinned</h3>{shownPinned.length ? shownPinned.map((param) => row(param, true)) : <p>⌐ pin the ones you play — click a name</p>}</section>}
            {asKnobs
                ? <>
                    {others(true)}
                    {amounts.length > 0 && <div className={amounts.length > KNOBS_IN_A_ROW ? 'auto-param-panel__dials auto-param-panel__dials--many' : 'auto-param-panel__dials'}>{amounts.map((param) => dial(param))}</div>}
                    {others(false)}
                </>
                : groupParams(params).map((group) => <section key={group.name || 'ungrouped'}>
                {group.name && <button type="button" className="auto-param-panel__group" aria-expanded={!closedGroups.has(group.name)} onClick={() => setClosedGroups((current) => { const next = new Set(current); if (next.has(group.name)) next.delete(group.name); else next.add(group.name); return next; })}>{closedGroups.has(group.name) ? '▸' : '⌄'} {group.name}<span>{group.params.length} params</span></button>}
                {!closedGroups.has(group.name) && group.params.map((param) => row(param))}
            </section>)}
            {manifest.params.length === 0 && <p className="auto-param-panel__empty">No parameters</p>}
        </div>
    </div>;
}
