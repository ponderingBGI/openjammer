import { Hint, Knob, ParamRow, useNodeRest, type HintEntry } from '@openjammer/oj-ui';
import type { GraphNode, NodeData } from '../../engine/types';
import type { ParamDecl, PluginManifest } from '../../engine/manifest';
import { useGraphStore } from '../../store/graphStore';
import { PLAYED_ALONG } from '../../core/corePlugins';
import { CORE_DRIVEN_KEY, CORE_KIND_KEY } from '../../core/nodeKeys';
import { useGestureBracket } from '../Nodes/nodeControls';
import { PortDial } from '../Nodes/PortDial';
import './AutoParamPanel.css';
import { dialGroups } from '../../core/liveFaces';
import { choiceAt, isSwitch } from '../../core/portWords';
import { Choice } from './Choice';
import { OpenNumber } from './OpenNumber';
import { displayName, formatParam, KNOBS_IN_A_ROW, onStep, stepFor } from './paramModel';

/*
 * A card is an instrument, so what it has is turned: a dial for each amount, however
 * many there are. A kind with very many has them in groups, as the front of a real
 * synthesizer has (`groups` in `cards/<kind>.ts`). They stand inside the card; on the
 * card are the few a hand goes to first, and the edge of the next ones, which leads in.
 *
 * What is no amount is no dial: a value that chooses is a `Choice` (above the
 * dials, a switch below them), and one with no ends an `OpenNumber`, below them too.
 */

/** In a group called Filter its attack is "Attack", not "Filter attack". */
const within = (group: string, label: string) => (label.startsWith(`${group} `) ? label[group.length + 1]!.toUpperCase() + label.slice(group.length + 2) : label);

/** A number between two ends: what a dial or a slider is for. */
const isAmount = (param: ParamDecl) => !param.choices && !param.open;

/**
 * `hints`: a few words for a parameter, by its name, shown on hover of its dial or row.
 * `rows`: each on one line (name, slider, value), at the width of what
 * holds the panel: for a panel set among other rows (a Picture card's More).
 */
export function AutoParamPanel({ node, manifest, hints, rows = false }: { node: GraphNode; manifest: PluginManifest; hints?: (name: string) => HintEntry | undefined; rows?: boolean }) {
    const updateNodeData = useGraphStore((state) => state.updateNodeData);
    // Opened by the first change, whatever made it: one turn is one step of undo.
    const gesture = useGestureBracket();
    const data = node.data as Record<string, unknown>;
    const driven = (data[CORE_DRIVEN_KEY] ?? {}) as Record<string, string>;
    const { room } = useNodeRest();
    const { front, groups } = dialGroups(String(data[CORE_KIND_KEY]));
    const params = manifest.params.filter((param) => !param.hidden && (rows || room || !front || front.has(param.name) || (param.name in driven && !PLAYED_ALONG.has(param.name))));

    const valueOf = (param: ParamDecl) => {
        const stored = data[param.name];
        return typeof stored === 'number' && Number.isFinite(stored) ? stored : param.default;
    };
    const write = (param: ParamDecl, next: number) => {
        if (Number.isFinite(next)) updateNodeData<NodeData>(node.id, { [param.name]: next });
    };

    /** A value that chooses, or one with no ends. */
    const other = (param: ParamDecl) => <PortDial key={`other:${param.id}`} node={node.id} port={param.name} from={driven[param.name]} value={valueOf(param)}>{({ value, driven: held, socket }, turn) => {
        const set = (next: number) => (turn ? turn(next) : write(param, next));
        const label = displayName(param);
        return param.choices
            ? <Choice label={label} name={`${node.id} ${label.toLowerCase()}`} words={param.choices} value={param.choices[choiceAt(param.choices, value)]!} driven={held || param.readOnly} socket={socket} hint={hints?.(param.name)} onChange={(word) => set(param.choices!.indexOf(word))} />
            : <OpenNumber param={param} label={label} value={value} driven={held || Boolean(param.readOnly)} socket={socket} onChange={set} />;
    }}</PortDial>;

    const dial = (param: ParamDecl, label = displayName(param)) => {
        const value = valueOf(param);
        // Frequencies want a log sweep; everything else is linear. A cutoff knob
        // that crawls at the bottom and leaps at the top is a knob that lies.
        const log = param.min > 0 && param.max / param.min >= 100;
        const hint = hints?.(param.name);
        return <PortDial key={`knob:${param.id}`} node={node.id} port={param.name} from={driven[param.name]} value={value} imperative>{(dialled, turn) => {
            const knob = <Knob
                {...dialled}
                label={label}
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

    const row = (param: ParamDecl) => {
        if (!isAmount(param)) return other(param);
        const value = valueOf(param);
        const label = displayName(param);
        const hint = hints?.(param.name);
        return <PortDial key={`row:${param.id}`} node={node.id} port={param.name} from={driven[param.name]} value={value}>{(dialled, turn) => {
            const element = <ParamRow {...dialled} label={label} valueText={formatParam(param, dialled.value)} min={param.min} max={param.max} step={stepFor(param)} readOnly={param.readOnly} hint={hint} onGestureStart={gesture.begin} onGestureEnd={gesture.end} onChange={(next) => (turn ?? ((to: number) => write(param, to)))(onStep(param, next))} />;
            return hint ? <Hint {...hint}>{element}</Hint> : element;
        }}</PortDial>;
    };

    if (rows) return <div className="auto-param-panel auto-param-panel--rows">{params.map(row)}</div>;

    /** Above the dials what it is, below them its switches and the numbers with no ends. */
    const dials = (own: readonly ParamDecl[], group?: string) => {
        const amounts = own.filter(isAmount);
        const others = (above: boolean) => {
            const some = own.filter((param) => !isAmount(param) && above === Boolean(param.choices && !isSwitch(param.choices)));
            return some.length > 0 && <div className="auto-param-panel__others">{some.map(other)}</div>;
        };
        return <>
            {others(true)}
            {amounts.length > 0 && <div className={group ? 'auto-param-panel__bank' : amounts.length > KNOBS_IN_A_ROW ? 'auto-param-panel__dials auto-param-panel__dials--many' : 'auto-param-panel__dials'}>{amounts.map((param) => dial(param, group && within(group, displayName(param))))}</div>}
            {others(false)}
        </>;
    };
    if (room && groups) {
        return <div className="auto-param-panel auto-param-panel__groups">
            {groups.map(([name, ports]) => {
                const own = ports.flatMap((port) => params.filter((param) => param.name === port));
                return own.length > 0 && <section key={name} aria-label={name}><h3>{name}</h3>{dials(own, name)}</section>;
            })}
        </div>;
    }
    return <div className="auto-param-panel">{dials(params)}</div>;
}
