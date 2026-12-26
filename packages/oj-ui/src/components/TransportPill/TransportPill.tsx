import {
    useEffect,
    useId,
    useImperativeHandle,
    useLayoutEffect,
    useRef,
    useState,
    type CSSProperties,
    type HTMLAttributes,
    type PointerEvent as ReactPointerEvent,
    type RefObject,
} from 'react';
import { Input } from '../Input/Input';
import { Hint } from '../Hint/Hint';
import type { HintEntry } from '../Hint/hintStore';
import { TRANSPORT_HINTS, type TransportHints } from './transportHints';
import './TransportPill.css';

/** Record button state. Omit the whole prop to hide the zone. */
export interface TransportRecord {
    /** True while the engine is actually recording. */
    recording: boolean;
    /** Nothing is armed (or recording is impossible here) — dimmed, with a reason. */
    disabled?: boolean;
    /** Tooltip shown when `disabled` — say WHY, never just refuse. */
    disabledReason?: string;
    /** Armed, but the playhead is outside the punch range: shown at 48%. */
    outsidePunch?: boolean;
    onToggle: () => void;
}

/** The bar.beat readout. Omit to hide the zone. */
export interface TransportPosition {
    /** Pre-formatted `bar.beat[.tick]` — the owner formats, the pill never parses. */
    display: string;
    /** A transport command is in flight and unconfirmed: the readout goes muted. */
    pending?: boolean;
    /** Commit a typed position, exactly as the player wrote it. */
    onSeek?: (text: string) => void;
}

/** The tempo scrubber. Omit to hide the zone. */
export interface TransportTempo {
    value: number;
    min?: number;
    max?: number;
    /** Fired ONCE when the gesture ends — one undo step per drag. */
    onCommit: (bpm: number) => void;
    /** Opened and confirmed with Enter as it was: this is the tempo they want. */
    onConfirm?: () => void;
    /** No song, no tempo. Dimmed and inert, with a reason instead of a shrug. */
    disabled?: boolean;
    disabledReason?: string;
    /** Opens the number to be typed, as a click does. */
    openRef?: RefObject<(() => void) | null>;
    /** What else can set the tempo: a session of programs, a drum machine. Named beside the number while it is typed. */
    inTime?: readonly TransportInTime[];
    /** One of those leads: the number is its, and is only shown here. */
    led?: boolean;
}

/** One thing outside the app to play in time with. */
export interface TransportInTime {
    name: string;
    words: HintEntry;
    on: boolean;
    /** How many programs are there, where that is known. */
    others?: number;
    /** Whether the tempo comes from it, or goes to it; both ways without. */
    way?: 'from' | 'to';
    /** It is on, and not there yet. */
    waits?: boolean;
    onToggle: () => void;
}

/** Loop toggle. Omit to hide. */
export interface TransportLoop {
    on: boolean;
    onToggle: () => void;
}

/** Metronome + count-in. Omit to hide. */
export interface TransportMetronome {
    on: boolean;
    /** The bars counted before the song: the rod stands further back for each, with their number beside it. */
    countInBars: 0 | 1 | 2;
    onToggle: () => void;
    onCountIn: (bars: 0 | 1 | 2) => void;
    /** Its rod, for the owner to swing with the beat (`swingRod`). */
    rodRef?: RefObject<SVGGElement | null>;
    /** Whether it swings now: around the middle, however many bars it counts in. */
    swings?: boolean;
}

export interface TransportPillProps extends Omit<HTMLAttributes<HTMLDivElement>, 'onPlay'> {
    /** Is the transport rolling right now? Drives the glyph and the label. */
    playing: boolean;
    /** Hover and explain words per part; missing parts use {@link TRANSPORT_HINTS}. */
    hints?: Partial<TransportHints>;
    /** The one transport gesture. Must run synchronously: it is a user gesture. Omit it to hide the button: there is nothing to play. */
    onPlayToggle?: () => void;
    /** Verb for the play button's accessible name when stopped. Default "Play". */
    playLabel?: string;
    /** Verb when rolling. Default "Stop". */
    stopLabel?: string;
    record?: TransportRecord;
    position?: TransportPosition;
    /**
     * A ref onto the bar.beat readout element. A rolling playhead moves every
     * frame, and a position that arrived through React state would put the whole
     * tree on the transport's clock. The owner writes `textContent` here from the
     * app's shared animation frame instead; `position.display` remains what React
     * renders when the transport is still, and the two never fight because React
     * leaves an unchanged text child alone. The position editor opens on what
     * the readout shows, written or rendered.
     */
    positionRef?: RefObject<HTMLSpanElement | null>;
    tempo?: TransportTempo;
    loop?: TransportLoop;
    metronome?: TransportMetronome;
    /** The key that plays, e.g. `space`, shown in Play's hover hint. Omit when it is not bound. */
    hint?: string;
    /**
     * Why the transport is not doing what it was told — the engine's silence, a
     * track with no instrument. It belongs to the PLAY BUTTON, not to the group:
     * the button is what wears the warning ring, so it is what a pointer hovers
     * and what a keyboard lands on, and a description hung on the surrounding
     * `role="group"` is read on entry and never again. Composed into the
     * button's own `title` and named by its `aria-describedby`.
     */
    faultReason?: string;
}

const PlayGlyph = () => (
    <svg viewBox="0 0 14 16" width="13" height="15" aria-hidden="true" focusable="false">
        <path d="M2 1.6 12.2 8 2 14.4Z" fill="currentColor" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
    </svg>
);

const StopGlyph = () => (
    <svg viewBox="0 0 14 14" width="12" height="12" aria-hidden="true" focusable="false">
        <rect x="1.5" y="1.5" width="11" height="11" rx="2" fill="currentColor" />
    </svg>
);

const LoopGlyph = () => (
    <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" focusable="false">
        <path d="M3 6.6A4 4 0 0 1 7 3h5.4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        <path d="M10.4 1.1 12.9 3l-2.5 1.9" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        <path d="M13 9.4A4 4 0 0 1 9 13H3.6" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        <path d="M5.6 14.9 3.1 13l2.5-1.9" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
);

/** How far the rod leans: to the right at rest, and further back for each bar counted in. */
const LEANS = [16, -12, -34] as const;
/** The way a hand pulls it for one bar. */
const PX_PER_BAR = 22;

const ClickGlyph = ({ lean, rodRef }: { lean: number; rodRef?: RefObject<SVGGElement | null> }) => (
    <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
        <path d="M5.9 5.2h4.2L12.4 14H3.6Z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
        <g className="oj-transport__lean" style={{ rotate: `${lean}deg` }}>
            <g className="oj-transport__rod" ref={rodRef}>
                <path d="M8 12V1.6" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
                <circle cx="8" cy="4.4" r="1.7" fill="currentColor" />
            </g>
        </g>
    </svg>
);

/** Which way the tempo goes between the number and the name beside it. */
const WayGlyph = ({ way }: { way: 'from' | 'to' }) => (
    <svg viewBox="0 0 12 10" width="11" height="9" aria-hidden="true" focusable="false">
        <path d={way === 'from' ? 'M11 5H1.6M5 1.4 1.4 5 5 8.6' : 'M1 5h9.4M7 1.4 10.6 5 7 8.6'} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
);

/** Tempo drag: 3px of travel per BPM (the handoff's feel). */
const PX_PER_BPM = 3;

/** How long a name that was pressed is seen lit before the pill closes. */
const LIT_MS = 420;

const hundredths = (bpm: number) => Math.round(bpm * 100) / 100;

/**
 * The names beside the number: the pill grows to the right for them, and what
 * is under the hand stays where it is. `onRoom` says how much it grows.
 */
function InTimeZone({ all, open, onRoom, onPick }: { all: readonly TransportInTime[]; open: boolean; onRoom: (px: number) => void; onPick: () => void }) {
    const row = useRef<HTMLSpanElement>(null);
    const names = all.map((one) => one.name).join('\n');
    useLayoutEffect(() => {
        onRoom(open ? Math.ceil(row.current?.getBoundingClientRect().width ?? 0) : 0);
        return () => onRoom(0);
    }, [open, names, onRoom]);
    return (
        <span className="oj-transport__in-time" inert={!open}>
            <span ref={row} className="oj-transport__in-time-row" role="group" aria-label="Play in time with">
                {all.map((one) => (
                    <Hint key={one.name} {...one.words}><button
                        type="button"
                        className={`oj-transport__in-time-name${one.on ? ' is-on' : ''}${one.waits ? ' is-waiting' : ''}`}
                        aria-pressed={one.on}
                        // The number keeps the keyboard, so that pressing here is not leaving it.
                        onPointerDown={(e) => e.preventDefault()}
                        onClick={() => { one.onToggle(); onPick(); }}
                    >
                        {one.way && <WayGlyph way={one.way} />}
                        <span>{one.name}</span>
                    </button></Hint>
                ))}
            </span>
        </span>
    );
}

function TempoZone({ tempo, words, onRoom }: { tempo: TransportTempo; words: HintEntry; onRoom: (px: number) => void }) {
    const min = tempo.min ?? 20;
    const max = tempo.max ?? 300;
    const [editing, setEditing] = useState(false);
    const [draft, setDraft] = useState('');
    // The live value during a drag. React state here is fine: it changes only
    // while a finger is down, never per audio frame.
    const [dragValue, setDragValue] = useState<number | null>(null);
    const moved = useRef(false);
    const closes = useRef<ReturnType<typeof setTimeout> | null>(null);
    useEffect(() => () => { if (closes.current) clearTimeout(closes.current); }, []);

    const inTime = tempo.inTime ?? [];
    const together = inTime.filter((one) => one.on && !one.waits);
    const lit = together.length > 0;
    const current = dragValue ?? tempo.value;
    // In time with something else its number is compared with the one shown
    // there; else whole numbers, which stand still while a tempo glides.
    const shown = lit ? hundredths(current) : Math.round(current);
    const clamp = (v: number) => Math.max(min, Math.min(max, v));

    const onPointerDown = (event: ReactPointerEvent<HTMLSpanElement>) => {
        if (tempo.disabled || editing || event.button !== 0) return;
        event.preventDefault();
        const startX = event.clientX;
        const start = tempo.value;
        moved.current = false;
        let latest = start;
        const move = (e: PointerEvent) => {
            // Shift = fine (a tenth), Alt = coarse (five times) — the same
            // modifier grammar every scrubbable value in the app uses.
            // Less than one step is a press, not a drag.
            if (tempo.led || (!moved.current && Math.abs(e.clientX - startX) < PX_PER_BPM)) return;
            const scale = e.shiftKey ? 0.1 : e.altKey ? 5 : 1;
            const next = clamp(Math.round(start + ((e.clientX - startX) / PX_PER_BPM) * scale));
            if (next !== latest) {
                latest = next;
                moved.current = true;
                setDragValue(next);
            }
        };
        const up = (event: PointerEvent) => {
            window.removeEventListener('pointermove', move);
            window.removeEventListener('pointerup', up);
            window.removeEventListener('pointercancel', up);
            setDragValue(null);
            // ONE commit per gesture — one engine write, one undo step.
            if (moved.current && latest !== start) tempo.onCommit(latest);
            // Pressed and not dragged: the number opens, unless the press was for something else.
            else if (!moved.current && !event.defaultPrevented) openEditor();
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
        window.addEventListener('pointercancel', up);
    };

    const openEditor = () => {
        if (tempo.disabled) return;
        if (closes.current) clearTimeout(closes.current);
        setDraft(String(shown));
        setEditing(true);
    };

    useImperativeHandle(tempo.openRef, () => openEditor);

    const commitEditor = (confirmed = false) => {
        const parsed = Number.parseFloat(draft);
        setEditing(false);
        // Left as it was, it asks for nothing: a number shown rounded is not a new one.
        if (tempo.led || !Number.isFinite(parsed)) return;
        if (parsed !== shown) tempo.onCommit(clamp(hundredths(parsed)));
        else if (confirmed) tempo.onConfirm?.();
    };

    const names = inTime.length > 0 && (
        <InTimeZone
            all={inTime}
            open={editing}
            onRoom={onRoom}
            onPick={() => { closes.current = setTimeout(() => setEditing(false), LIT_MS); }}
        />
    );

    if (editing) {
        return (<span
            className="oj-transport__tempo-zone"
            onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) commitEditor(); }}
            onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); setEditing(false); } }}
        >
            <span className="oj-transport__tempo is-editing">
                <Input
                    autoFocus
                    mono
                    inputMode="decimal"
                    role="spinbutton"
                    aria-valuenow={Number.parseFloat(draft) || undefined}
                    className="oj-transport__tempo-input"
                    // As wide as what is typed: the number stands where it stood.
                    style={{ width: `${Math.max(3, tempo.led ? String(shown).length : draft.length)}ch` }}
                    aria-label="Tempo in BPM"
                    readOnly={tempo.led}
                    value={tempo.led ? String(shown) : draft}
                    onChange={(e) => setDraft(e.target.value)}
                    onFocus={(e) => { if (!tempo.led) e.currentTarget.select(); }}
                    onKeyDown={(e) => {
                        const step = { ArrowUp: 1, ArrowDown: -1 }[e.key];
                        if (e.key === 'Enter') { e.preventDefault(); commitEditor(true); }
                        else if (step && !tempo.led) { e.preventDefault(); setDraft((was) => String(hundredths(clamp((Number.parseFloat(was) || current) + step)))); }
                    }}
                />
            </span>
            {names}
        </span>);
    }

    const count = ({ others }: TransportInTime) => (others === undefined ? '' : others === 1 ? ', 1 other' : `, ${others} others`);
    const company = lit && { hint: `With ${together.map((one) => `${one.name}${count(one)}`).join(' and ')}` };

    return (<span className="oj-transport__tempo-zone">
        <Hint {...(tempo.disabled ? { hint: tempo.disabledReason ?? words.hint } : company || words)}>
            <span
                className={`oj-transport__tempo${tempo.disabled ? ' is-disabled' : ''}${lit ? ' is-in-time' : ''}${tempo.led ? ' is-led' : ''}`}
                role="button"
                data-press="tap"
                tabIndex={tempo.disabled ? -1 : 0}
                aria-disabled={tempo.disabled || undefined}
                aria-label={`Tempo ${shown} BPM`}
                onPointerDown={onPointerDown}
                onKeyDown={(e) => {
                    if (tempo.disabled) return;
                    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openEditor(); return; }
                    if (tempo.led) return;
                    const step = e.shiftKey ? 10 : 1;
                    if (e.key === 'ArrowUp' || e.key === 'ArrowRight') { e.preventDefault(); tempo.onCommit(clamp(tempo.value + step)); }
                    else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') { e.preventDefault(); tempo.onCommit(clamp(tempo.value - step)); }
                }}
            >
                {shown}
            </span>
        </Hint>
        {names}
    </span>);
}

function PositionZone({ position, elementRef, words }: { position: TransportPosition; elementRef?: RefObject<HTMLSpanElement | null>; words: HintEntry }) {
    const [editing, setEditing] = useState(false);
    const [draft, setDraft] = useState('');
    const [opened, setOpened] = useState('');
    const editable = typeof position.onSeek === 'function';
    // Left as it opened, the field asks for nothing: a rolling playhead has
    // moved on from there, and going back to it is not what was meant.
    const commit = () => {
        setEditing(false);
        if (draft.trim() !== opened) position.onSeek?.(draft);
    };

    if (editing) {
        return (
            <span className="oj-transport__position is-editing">
                <Input
                    autoFocus
                    mono
                    className="oj-transport__position-input"
                    aria-label="Go to position"
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    onFocus={(e) => e.currentTarget.select()}
                    onBlur={commit}
                    onKeyDown={(e) => {
                        if (e.key === 'Enter') { e.preventDefault(); commit(); }
                        else if (e.key === 'Escape') { e.preventDefault(); setEditing(false); }
                    }}
                />
            </span>
        );
    }

    const open = () => {
        if (!editable) return;
        // What the readout shows, which the owner may have written there
        // since `display` was rendered (`positionRef`).
        const shown = elementRef?.current?.textContent?.trim() || position.display;
        setDraft(shown);
        setOpened(shown);
        setEditing(true);
    };

    return (
        <Hint {...(editable ? words : { hint: words.hint })}>
            <span
                ref={elementRef}
                className={`oj-transport__position${position.pending ? ' is-pending' : ''}`}
                role={editable ? 'button' : undefined}
                tabIndex={editable ? 0 : undefined}
                aria-label={`Playhead at ${position.display}`}
                onClick={open}
                onKeyDown={(e) => {
                    if (!editable) return;
                    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); }
                }}
            >
                {position.display}
            </span>
        </Hint>
    );
}

/**
 * A metronome: a press starts and stops it, and its rod is pulled back for the
 * bars it counts before the song begins.
 */
function MetronomeZone({ metronome, words }: { metronome: TransportMetronome; words: HintEntry }) {
    const { on, countInBars: bars, onToggle, onCountIn, rodRef, swings = false } = metronome;
    /** How far the hand has it, in bars, while it pulls. */
    const [pulled, setPulled] = useState<number | null>(null);
    const wasPulled = useRef(false);
    const count = (to: number) => { if (to !== bars && (to === 0 || to === 1 || to === 2)) onCountIn(to); };

    const onPointerDown = (event: ReactPointerEvent<HTMLButtonElement>) => {
        wasPulled.current = false;
        if (event.button !== 0) return;
        const { clientX: from, currentTarget: button, pointerId } = event;
        let said: number = bars;
        const move = (e: PointerEvent) => {
            const at = Math.max(0, Math.min(2, bars + (from - e.clientX) / PX_PER_BAR));
            // Less than a third of the way is a press.
            if (!wasPulled.current && Math.abs(at - bars) < 0.3) return;
            // What the hand passes on the way does not answer to it.
            if (!wasPulled.current) button.setPointerCapture?.(pointerId);
            wasPulled.current = true;
            setPulled(at);
            const to = Math.round(at);
            if (to === said) return;
            said = to;
            onCountIn(to as 0 | 1 | 2);
        };
        const up = () => {
            window.removeEventListener('pointermove', move);
            window.removeEventListener('pointerup', up);
            window.removeEventListener('pointercancel', up);
            setPulled(null);
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
        window.addEventListener('pointercancel', up);
    };

    // Between two bars it stands between the two; one that swings does so around the middle.
    const at = pulled ?? bars;
    const before = Math.min(1, Math.floor(at));
    const lean = swings && pulled === null ? 0 : LEANS[before]! + (LEANS[before + 1]! - LEANS[before]!) * (at - before);

    return (
        <Hint {...words}>
            <button
                type="button"
                data-press="click"
                className={`oj-transport__btn oj-transport__click${on ? ' is-on' : ''}${pulled !== null ? ' is-pulled' : ''}`}
                aria-pressed={on}
                aria-label={`Metronome${bars ? `, ${bars} bar count-in` : ''}`}
                onPointerDown={onPointerDown}
                onClick={() => { if (!wasPulled.current) onToggle(); wasPulled.current = false; }}
                onKeyDown={(e) => {
                    const step = { ArrowLeft: 1, ArrowUp: 1, ArrowRight: -1, ArrowDown: -1 }[e.key];
                    if (!step) return;
                    e.preventDefault();
                    count(bars + step);
                }}
            >
                <ClickGlyph lean={lean} rodRef={rodRef} />
                {bars > 0 && <span key={bars} className="oj-transport__count-in" aria-hidden="true">{bars}</span>}
            </button>
        </Hint>
    );
}

/**
 * The ONE transport in OpenJammer: a floating pill in the middle, the same above
 * the canvas and the timeline, so a hand learns a single place for *is it
 * running and where am I*.
 *
 * Purely presentational: every part is driven by props and the pill owns no
 * engine state. A part it is not given is not there, and whatever is left sits
 * dead centre: a round button has the same room on every side.
 */
export function TransportPill({
    playing,
    onPlayToggle,
    playLabel = 'Play',
    stopLabel = 'Stop',
    record,
    position,
    positionRef,
    tempo,
    loop,
    metronome,
    hint,
    hints,
    faultReason,
    className,
    ...rest
}: TransportPillProps) {
    const faultId = useId();
    const transportName = playing ? stopLabel : playLabel;
    const words: TransportHints = { ...TRANSPORT_HINTS, ...hints };
    const [room, setRoom] = useState(0);

    return (
        <div className={['oj-transport', className].filter(Boolean).join(' ')} role="group" aria-label="Transport" {...rest} style={{ ...rest.style, '--oj-transport-room': `${room}px` } as CSSProperties}>
            {/* A fault is said in the bubble too: it is the warning the ring stands for. */}
            {onPlayToggle && <Hint
                {...words.play}
                hint={faultReason ? `${transportName}: ${faultReason}` : transportName}
                keys={hint}
                explain={faultReason ?? words.play.explain}
                describe={!faultReason}
            >
                <button
                    type="button"
                    data-press="play"
                    className={`oj-transport__play${playing ? ' is-playing' : ''}`}
                    aria-label={transportName}
                    aria-describedby={faultReason ? faultId : undefined}
                    onClick={onPlayToggle}
                >
                    {playing ? <StopGlyph /> : <PlayGlyph />}
                </button>
            </Hint>}
            {onPlayToggle && faultReason && (
                <span id={faultId} className="oj-transport__fault-reason">
                    {faultReason}
                </span>
            )}

            {record && (
                <Hint {...(record.disabled ? { hint: record.disabledReason ?? 'Recording is unavailable' } : { ...words.record, hint: record.recording ? 'Stop recording' : words.record.hint })}>
                    <button
                        type="button"
                        data-press="record"
                        className={[
                            'oj-transport__record',
                            record.recording && 'is-recording',
                            record.outsidePunch && !record.recording && 'is-outside-punch',
                        ].filter(Boolean).join(' ')}
                        aria-pressed={record.recording}
                        disabled={record.disabled}
                        aria-label={record.recording ? 'Stop recording' : 'Record'}
                        onClick={record.onToggle}
                    >
                        <span className="oj-transport__record-dot" aria-hidden="true" />
                    </button>
                </Hint>
            )}

            {position && <PositionZone position={position} elementRef={positionRef} words={words.position} />}
            {loop && (
                <Hint {...words.loop}>
                    <button
                        type="button"
                        data-press="loop"
                        className={`oj-transport__btn${loop.on ? ' is-on' : ''}`}
                        aria-pressed={loop.on}
                        aria-label="Loop"
                        onClick={loop.onToggle}
                    >
                        <LoopGlyph />
                    </button>
                </Hint>
            )}
            {metronome && <MetronomeZone metronome={metronome} words={words.click} />}
            {tempo && <TempoZone tempo={tempo} words={words.tempo} onRoom={setRoom} />}
        </div>
    );
}
