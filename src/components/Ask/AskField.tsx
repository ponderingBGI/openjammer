/**
 * Where the person says what they want. It grows out of the place they point
 * at, or out of the string at the canvas's edge, and is gone again as soon as
 * it is said. A name runs a command, anything else is asked.
 *
 * With nobody to pay for an ask yet, the same box turns into the ways to sign
 * in, and what was asked goes off by itself afterwards.
 */

import { dismissHint, IconDownload } from '@openjammer/oj-ui';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { subscribe, type ActionCtx } from '../../store/commandRegistry';
import { firstCommands, fittingCommands, nameOf, pickCommand, type Fitting } from './commands';
import { Picture, Shelf, SHELF_COLUMNS } from './Shelf';
import { Strand } from './Strand';
import { HELD_AFTER_MS } from './useHold';
import { useMorph, type Box } from './useMorph';
import { useVoice } from './useVoice';
import { Who } from './Who';
import { canvasBox } from './onScreen';

export interface FieldPlace {
    /** The box it grows out of. */
    from: Box;
    /** Where it goes, for the size it has. */
    place: (size: { width: number; height: number }) => { x: number; y: number };
}

interface AskFieldProps extends FieldPlace {
    /** `who`: show who does the asking first. */
    start: 'words' | 'who';
    words: string;
    /** Offer what can be added before a word is typed; `soon`, once it is plain that they do not hold on to talk. */
    offer: 'now' | 'soon' | false;
    context: () => ActionCtx;
    /** Ask for it. Resolves to whether it went off, or waits for an account. */
    onAsk: (words: string, box: Box) => Promise<'going' | 'held'>;
    /** The person holds on: listen to them. */
    talking: boolean;
    /** What they said by the time they let go. */
    onSaid: (sound: Float32Array<ArrayBuffer>, box: Box, words?: Promise<string | null>) => void;
    onClose: () => void;
}

export function AskField({ from, place, start, words, offer, context, talking, onSaid, onAsk, onClose }: AskFieldProps) {
    const { box, inside, now } = useMorph(place, from);
    const [showing, setShowing] = useState(start);
    const [text, setText] = useState(words);
    const { level, deaf } = useVoice(talking, (sound, words) => onSaid(sound, now(), words));
    const [offered, setOffered] = useState(offer === 'now');
    useEffect(() => {
        if (offer !== 'soon') return;
        const soon = setTimeout(() => setOffered(true), HELD_AFTER_MS + 40);
        return () => clearTimeout(soon);
    }, [offer]);

    // A press anywhere else lets go of it: the canvas is live all the while.
    useEffect(() => {
        const away = (event: PointerEvent) => {
            if (!box.current?.contains(event.target as Node)) onClose();
        };
        // A button that went away when it was pressed took the focus with it.
        const escape = (event: globalThis.KeyboardEvent) => {
            if (event.key === 'Escape' && event.target === document.body) onClose();
        };
        window.addEventListener('pointerdown', away, true);
        window.addEventListener('keydown', escape);
        return () => {
            window.removeEventListener('pointerdown', away, true);
            window.removeEventListener('keydown', escape);
            // What explained a part of the field goes with it.
            dismissHint();
        };
    }, [box, onClose]);

    const onKeyDown = (event: KeyboardEvent) => {
        // What is typed here is typed here: no note, no shortcut of the canvas.
        event.stopPropagation();
        if (event.key !== 'Escape') return;
        event.preventDefault();
        onClose();
    };

    return (
        <div ref={box} className="ask-box ask-field" role="dialog" aria-label="Ask" onKeyDown={onKeyDown}>
            <div ref={inside} className="ask-field__inside">
                {showing === 'who' && !level ? (
                    <Who onDone={onClose} />
                ) : (
                    <Words
                        text={text}
                        level={level}
                        offer={offered && !talking}
                        onText={setText}
                        context={context}
                        onAsk={async (said) => {
                            if ((await onAsk(said, now())) === 'held') setShowing('who');
                            else onClose();
                        }}
                        onClose={onClose}
                    />
                )}
                {deaf && (
                    <p className="ask-who__wrong ask-field__deaf" role="alert">
                        {deaf}
                    </p>
                )}
            </div>
        </div>
    );
}

/** While they talk the string is as wide as the field, and swings over all of its height. */
const LISTENING = { width: 310, height: 40 };
/** Where the arrows go: along a row, or from one to the next. */
const STEPS: Readonly<Record<string, { by: 1 | -1; row?: true }>> = { ArrowDown: { by: 1, row: true }, ArrowUp: { by: -1, row: true }, ArrowRight: { by: 1 }, ArrowLeft: { by: -1 } };

function Words({ text, level, offer, onText, context, onAsk, onClose }: { text: string; level: (() => number) | null; offer: boolean; onText: (text: string) => void; context: () => ActionCtx; onAsk: (said: string) => Promise<void>; onClose: () => void }) {
    const list = useId();
    const input = useRef<HTMLTextAreaElement>(null);
    // Kinds an engine learns of while the field is open are commands too.
    const [learnt, setLearnt] = useState(0);
    useEffect(() => subscribe(() => setLearnt((n) => n + 1)), []);
    const [ctx] = useState(context);
    /** Before a word is typed there is a shelf of things to take. */
    const shelf = offer && !text.trim() && !level;
    const fitting = useMemo(() => {
        void learnt;
        return shelf ? firstCommands(ctx) : fittingCommands(text, ctx);
    }, [text, shelf, ctx, learnt]);
    // -1 is the ask itself: what the person typed, not a command. Moved by hand, it stays until the words change.
    const [moved, setMoved] = useState<{ text: string; to: number } | null>(null);
    const chosen = moved?.text === text ? moved.to : fitting[0]?.named ? 0 : -1;
    // What music begins with at one glance, eleven and a half rows, as far as the canvas has room: the half one says there is more.
    const [room] = useState(() => Math.max(194, Math.min(404, canvasBox().height - 90)));
    const [plucked, setPlucked] = useState(0);

    // With its first frame, not after it: a key pressed as soon as it is seen goes into it, and not to the canvas.
    useLayoutEffect(() => {
        input.current?.focus({ preventScroll: true });
    }, []);
    // The field is as tall as its words.
    useEffect(() => {
        const field = input.current;
        if (!field) return;
        field.style.height = 'auto';
        field.style.height = `${field.scrollHeight}px`;
    }, [text]);

    const run = (fit: Fitting, there?: Partial<ActionCtx>) => {
        onClose();
        pickCommand(fit.action, { ...ctx, ...there }, text);
    };
    const onKeyDown = (event: KeyboardEvent) => {
        if (event.nativeEvent.isComposing) return;
        const step = STEPS[event.key];
        if (step && fitting.length && (shelf || step.row)) {
            event.preventDefault();
            if (shelf) {
                // On the shelf a step up from the first row is back at the words.
                const to = chosen < 0 ? (step.by > 0 ? 0 : -1) : chosen + step.by * (step.row ? SHELF_COLUMNS : 1);
                setMoved({ text, to: Math.max(-1, to < fitting.length ? to : chosen) });
                return;
            }
            const ways = fitting.length + 1;
            setMoved({ text, to: ((chosen + 1 + ways + step.by) % ways) - 1 });
        } else if (event.key === 'Enter' && !event.shiftKey) {
            event.preventDefault();
            const fit = fitting[chosen];
            if (fit) run(fit);
            else if (text.trim()) void onAsk(text);
        }
    };

    return (
        <>
            <div className="ask-field__words" data-chosen={chosen === -1 && text.trim() !== ''} data-listening={level !== null}>
                <Strand mood={level ? 'listening' : 'still'} level={level ?? undefined} width={level ? LISTENING.width : undefined} height={level ? LISTENING.height : undefined} pluck={plucked} />
                <textarea
                    ref={input}
                    rows={1}
                    value={text}
                    aria-label="Say what you want"
                    role="combobox"
                    aria-expanded={fitting.length > 0}
                    aria-controls={list}
                    aria-activedescendant={chosen >= 0 ? `${list}-${chosen}` : undefined}
                    autoComplete="off"
                    spellCheck={false}
                    onChange={(event) => {
                        onText(event.target.value.replace(/\n/g, ' '));
                        setPlucked((n) => n + 1);
                    }}
                    onKeyDown={onKeyDown}
                />
            </div>
            {shelf && fitting.length > 0 && <Shelf id={list} things={fitting} chosen={chosen} onPoint={(to) => setMoved({ text, to })} onPick={run} onPulled={run} />}
            {!shelf && fitting.length > 0 && (
                <ul id={list} className="ask-field__fitting" role="listbox" aria-label="Commands" style={{ maxHeight: room }}>
                    {fitting.map((fit, i) => (
                        <li
                            key={fit.action.id}
                            id={`${list}-${i}`}
                            role="option"
                            aria-selected={i === chosen}
                            ref={i === chosen ? (row) => row?.scrollIntoView?.({ block: 'nearest' }) : undefined}
                            onPointerMove={() => i !== chosen && setMoved({ text, to: i })}
                            onClick={() => run(fit)}
                        >
                            {fit.action.kind && <span className="ask-field__picture"><Picture action={fit.action} lively={i === chosen} /></span>}
                            <span>{nameOf(fit.action)}</span>
                            {/* Else said only where two have one name. */}
                            {(fit.action.from || fitting.some((other) => other !== fit && other.action.title === fit.action.title)) && <small>{fit.action.from ?? fit.action.group}</small>}
                            {fit.action.away && <IconDownload size={13} aria-label="not here yet" />}
                        </li>
                    ))}
                </ul>
            )}
        </>
    );
}
