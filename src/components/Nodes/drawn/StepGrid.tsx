/**
 * The face of `note.steps`: a column for each step, drawn in by hand. A press
 * puts a note there or takes it away, up and down is its pitch, and a hand that
 * goes across paints one step after the other. The strip under them is how many
 * steps are played, and its end is pulled. What sounds is lit, as the engine
 * says it. A step that a cable sets moves with the cable, and no hand draws it.
 */

import { useContext, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent } from 'react';
import { NodeFold, useNodeRest } from '@openjammer/oj-ui';
import type { GraphNode, NodeData } from '../../../engine/types';
import { CORE_DRIVEN_KEY } from '../../../core/nodeKeys';
import { stepInput } from '../../../core/liveFaces';
import { useCoreValue } from '../../../core/useCoreValue';
import { useGraphStore } from '../../../store/graphStore';
import { isBlackKey, noteLabel } from '../../controls/noteNames';
import { useGestureBracket } from '../nodeControls';
import { SocketContext } from '../sockets';
import { useDialled } from '../useDialled';
import { COLUMN, GRID, HEIGHT, keyAt, lengthAt, passed, stepAt, STEPS, STRIP, viewOf, WIDTH, yOf, type View } from './steps';
import './StepGrid.css';

const REST = -1;
/** How far a hand may shake before it moves a note instead of pressing it. */
const SHAKE = 4;
/** How near a note's middle a press is on the note. */
const REACH = 7;
/** With more half steps than this the rows of the black keys are too thin to read. */
const FAINT = 36;
const COLUMNS = Array.from({ length: STEPS }, (_, i) => i);

interface Hold {
    pointer: number;
    /** Where the hand was last, and from where the note is as far as it was when it was taken. */
    at: readonly [number, number];
    lift: number;
    view: View;
    /** A note that was pressed, silenced if the hand lifts where it is. */
    pressed: number | null;
    start: readonly [number, number];
}

export function StepGrid({ node }: { node: GraphNode }) {
    const data = node.data as Record<string, unknown>;
    const from = (data[CORE_DRIVEN_KEY] ?? {}) as Record<string, string>;
    const steps = useSteps(node.id, from, data);
    const keys = steps.map(({ value }) => (value >= 0 ? Math.trunc(value) : REST));
    const long = useDialled(node.id, 'length', from.length, Number(data.length ?? STEPS));
    const length = Math.min(STEPS, Math.max(1, Math.trunc(long.value)));
    const playing = Number(useCoreValue(`${node.id}.at`) ?? 0) - 1;

    const updateNodeData = useGraphStore((state) => state.updateNodeData);
    const { begin, end } = useGestureBracket();
    const svgRef = useRef<SVGSVGElement>(null);
    const hold = useRef<Hold | null>(null);
    /** What each step played before it was silenced. */
    const before = useRef<number[]>([]);
    const [near, setNear] = useState<number | 'length' | null>(null);
    const [inHand, setInHand] = useState(false);
    /** The step the keys of the computer are at. */
    const [chosen, setChosen] = useState(0);
    const [focused, setFocused] = useState(false);

    const used = keys.filter((key) => key >= 0);
    const [kept, setKept] = useState(() => viewOf(used));
    const view = viewOf(used, kept);
    // A note pulled past the edge takes the view along, and back again, until it is let go.
    if (!inHand && view !== kept) setKept(view);

    const set = (wanted: ReadonlyArray<readonly [step: number, key: number]>) => {
        const own: Record<string, number> = {};
        for (const [step, key] of wanted) {
            const { driven, turn } = steps[step]!;
            if (driven || key === keys[step]) continue;
            if (key === REST) before.current[step] = keys[step]!;
            if (turn) turn(key);
            else own[stepInput(step + 1)] = key;
        }
        if (!Object.keys(own).length) return;
        begin();
        updateNodeData<NodeData>(node.id, own);
    };
    const setLength = (next: number) => {
        if (long.driven || next === length) return;
        if (long.turn) return long.turn(next);
        begin();
        updateNodeData<NodeData>(node.id, { length: next });
    };

    /** The hand, in the drawing's units. */
    const place = (event: PointerEvent): [number, number] => {
        const box = svgRef.current!.getBoundingClientRect();
        return [((event.clientX - box.left) / (box.width || WIDTH)) * WIDTH, ((event.clientY - box.top) / (box.height || HEIGHT)) * HEIGHT];
    };
    const under = ([x, y]: readonly [number, number]) => (y >= GRID ? 'length' as const : stepAt(x));
    const down = (event: PointerEvent<SVGSVGElement>) => {
        if (event.button !== 0 || hold.current) return;
        const at = place(event);
        const on = under(at);
        // The press is the grid's, so the card neither moves nor lets go of its choice.
        event.preventDefault();
        event.stopPropagation();
        event.currentTarget.setPointerCapture?.(event.pointerId);
        setNear(on);
        setInHand(true);
        const now: Hold = { pointer: event.pointerId, at, lift: 0, view, pressed: null, start: at };
        hold.current = now;
        if (on === 'length') {
            now.lift = NaN;
            setLength(lengthAt(at[0]));
            return;
        }
        focusStep(on);
        const y = keys[on]! >= 0 ? yOf(keys[on]!, view) : NaN;
        if (Math.abs(y - at[1]) <= REACH) {
            now.pressed = steps[on]!.driven ? null : on;
            now.lift = y - at[1];
        } else set([[on, keyAt(at[1], view)]]);
    };
    const move = (event: PointerEvent<SVGSVGElement>) => {
        const at = place(event);
        const now = hold.current;
        if (!now || now.pointer !== event.pointerId) {
            if (event.buttons === 0) setNear(under(at));
            return;
        }
        if (Number.isNaN(now.lift)) return setLength(lengthAt(at[0]));
        if (now.pressed !== null && Math.hypot(at[0] - now.start[0], at[1] - now.start[1]) < SHAKE) return;
        now.pressed = null;
        set(passed(now.at, at).map(([step, y]) => [step, keyAt(y + now.lift, now.view)] as const));
        now.at = at;
        setNear(stepAt(at[0]));
        setChosen(stepAt(at[0]));
    };
    const up = () => {
        const now = hold.current;
        if (!now) return;
        hold.current = null;
        if (now.pressed !== null) set([[now.pressed, REST]]);
        setInHand(false);
        end();
    };
    const keep = (event: MouseEvent) => event.stopPropagation();

    /** A note for a silent step: the one it had, else the one before it. */
    const noteFor = (step: number) => before.current[step] ?? keys.slice(0, step).filter((key) => key >= 0).at(-1) ?? used[0] ?? 60;
    const focusStep = (step: number) => svgRef.current?.querySelector<SVGGElement>(`[data-step="${step + 1}"]`)?.focus({ preventScroll: true });
    const type = (event: KeyboardEvent, step: number) => {
        const key = keys[step]!;
        const by = (more: number) => set([[step, key < 0 ? noteFor(step) : Math.min(127, Math.max(0, key + more))]]);
        switch (event.key) {
            case 'ArrowLeft': focusStep(Math.max(0, step - 1)); break;
            case 'ArrowRight': focusStep(Math.min(STEPS - 1, step + 1)); break;
            case 'Home': focusStep(0); break;
            case 'End': focusStep(STEPS - 1); break;
            case 'ArrowUp': by(event.shiftKey ? 12 : 1); break;
            case 'ArrowDown': by(event.shiftKey ? -12 : -1); break;
            case 'PageUp': by(12); break;
            case 'PageDown': by(-12); break;
            case 'Enter': if (!event.repeat) set([[step, key < 0 ? noteFor(step) : REST]]); break;
            case 'Delete':
            case 'Backspace': set([[step, REST]]); break;
            default: return;
        }
        event.preventDefault();
        event.stopPropagation();
    };
    const typeLength = (event: KeyboardEvent) => {
        const next = { ArrowLeft: length - 1, ArrowDown: length - 1, ArrowRight: length + 1, ArrowUp: length + 1, Home: 1, End: STEPS }[event.key];
        if (next === undefined) return;
        event.preventDefault();
        event.stopPropagation();
        setLength(Math.min(STEPS, Math.max(1, next)));
    };

    const row = GRID / (view.span + 1);
    const lines = Array.from({ length: view.span + 1 }, (_, i) => view.low + i);
    const named = near !== null || focused ? (near ?? chosen) : null;
    const reads = named !== null && named !== 'length' && keys[named]! >= 0 ? named : null;
    return <div className="step-grid" data-core-live-panel="note.steps">
        <svg
            ref={svgRef}
            className={`step-grid__draw${inHand ? ' is-held' : ''}${near === 'length' ? ' is-at-length' : near !== null && steps[near]!.driven ? ' is-at-driven' : ''}`}
            viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
            role="group"
            aria-label={`${node.id} steps`}
            onPointerDown={down}
            onPointerMove={move}
            onPointerUp={up}
            onPointerCancel={up}
            onLostPointerCapture={up}
            onPointerLeave={() => { if (!hold.current) setNear(null); }}
            onMouseDown={keep}
            onClick={keep}
            onDoubleClick={keep}
            onKeyUp={end}
            onFocus={(event) => setFocused(event.target.matches(':focus-visible'))}
            onBlur={() => { setFocused(false); if (!hold.current) end(); }}
        >
            {view.span <= FAINT && lines.filter(isBlackKey).map((key) => <rect key={key} className="step-grid__black" x={0} y={yOf(key, view) - row / 2} width={WIDTH} height={row} />)}
            {lines.filter((key) => key % 12 === 0 && key > view.low).map((key) => <path key={key} className="step-grid__octave" d={`M0 ${yOf(key, view) + row / 2}H${WIDTH}`} />)}
            {COLUMNS.map((step) => {
                const key = keys[step]!;
                // All of a note is seen, also in the first and the last row.
                const y = Math.min(GRID - 6, Math.max(6, yOf(key, view)));
                const { driven } = steps[step]!;
                return <g
                    key={step}
                    className={`step-grid__step${step >= length ? ' is-past' : ''}${step === playing ? ' is-playing' : ''}${driven ? ' is-driven' : ''}${step === near ? ' is-near' : ''}`}
                    data-step={step + 1}
                    role="slider"
                    tabIndex={step === chosen ? 0 : -1}
                    aria-label={`Step ${step + 1}`}
                    aria-orientation="vertical"
                    aria-valuemin={REST}
                    aria-valuemax={127}
                    aria-valuenow={key}
                    aria-valuetext={key < 0 ? 'silent' : noteLabel(key)}
                    aria-disabled={driven || undefined}
                    onFocus={() => setChosen(step)}
                    onKeyDown={(event) => type(event, step)}
                >
                    <rect className="step-grid__column" x={step * COLUMN + 1} y={1} width={COLUMN - 2} height={GRID - 2} rx={5} />
                    {key >= 0 && <>
                        <rect className="step-grid__stem" x={step * COLUMN + 4} y={y} width={COLUMN - 8} height={Math.max(0, GRID - 4 - y)} rx={3} />
                        <rect className="step-grid__note" x={step * COLUMN + 4} y={y - 4} width={COLUMN - 8} height={8} rx={3} />
                    </>}
                </g>;
            })}
            <g
                className={`step-grid__length${long.driven ? ' is-driven' : ''}`}
                role="slider"
                tabIndex={0}
                aria-label="Length"
                aria-valuemin={1}
                aria-valuemax={STEPS}
                aria-valuenow={length}
                aria-disabled={long.driven || undefined}
                onKeyDown={typeLength}
            >
                <rect className="step-grid__track" x={4} y={GRID + STRIP / 2 - 1.5} width={WIDTH - 8} height={3} rx={1.5} />
                <rect className="step-grid__played" x={4} y={GRID + STRIP / 2 - 1.5} width={length * COLUMN - 8} height={3} rx={1.5} />
                <rect className="step-grid__end" x={length * COLUMN - 8} y={GRID + 2} width={6} height={STRIP - 4} rx={3} />
            </g>
            {reads !== null && <text className="step-grid__reads" x={(reads + 0.5) * COLUMN} y={yOf(keys[reads]!, view) < 22 ? yOf(keys[reads]!, view) + 18 : yOf(keys[reads]!, view) - 8}>{noteLabel(keys[reads]!)}</text>}
        </svg>
        <StepSockets from={from} />
    </div>;
}

/** The socket of each step under its column, once the card is open or a cable has one. */
function StepSockets({ from }: { from: Readonly<Record<string, string>> }) {
    const socketOf = useContext(SocketContext);
    const { tucked } = useNodeRest();
    const ports = COLUMNS.map((step) => stepInput(step + 1));
    return <NodeFold shown={ports.some((port) => port in from && !tucked?.(port))}>
        <div className="step-grid__sockets">{ports.map((port) => <span key={port}>{socketOf(port)}</span>)}</div>
    </NodeFold>;
}

/** What each step holds, and who sets it. */
function useSteps(node: string, from: Readonly<Record<string, string>>, data: Readonly<Record<string, unknown>>): ReadonlyArray<ReturnType<typeof useDialled>> {
    const of = (n: number): Parameters<typeof useDialled> => [node, stepInput(n), from[stepInput(n)], Number(data[stepInput(n)] ?? (n === 1 ? 60 : REST))];
    // There are always eight: a hook is asked for the same number of times.
    return [useDialled(...of(1)), useDialled(...of(2)), useDialled(...of(3)), useDialled(...of(4)), useDialled(...of(5)), useDialled(...of(6)), useDialled(...of(7)), useDialled(...of(8))];
}
