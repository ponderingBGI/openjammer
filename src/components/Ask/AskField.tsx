/**
 * Where the person says what they want. It grows out of the place they point
 * at, or out of the string at the canvas's edge, and is gone again as soon as
 * it is said. A name runs a command, anything else is asked.
 *
 * With nobody to pay for an ask yet, the same box turns into the ways to sign
 * in, and what was asked goes off by itself afterwards.
 */

import { dismissHint, IconDownload } from '@openjammer/oj-ui';
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { subscribe, type ActionCtx } from '../../store/commandRegistry';
import { firstCommands, fittingCommands, pickCommand, type Fitting } from './commands';
import { Strand } from './Strand';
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
    /** Offer a handful to add before a word is typed. */
    offer: boolean;
    context: () => ActionCtx;
    /** Ask for it. Resolves to whether it went off, or waits for an account. */
    onAsk: (words: string, box: Box) => Promise<'going' | 'held'>;
    /** The person holds on: listen to them. */
    talking: boolean;
    /** What they said by the time they let go. */
    onSaid: (sound: Float32Array<ArrayBuffer>, box: Box) => void;
    onClose: () => void;
}

export function AskField({ from, place, start, words, offer, context, talking, onSaid, onAsk, onClose }: AskFieldProps) {
    const { box, inside, now } = useMorph(place, from);
    const [showing, setShowing] = useState(start);
    const [text, setText] = useState(words);
    const { level, deaf } = useVoice(talking, (sound) => onSaid(sound, now()));

    // A press anywhere else lets go of it: the canvas is live all the while.
    useEffect(() => {
        const away = (event: PointerEvent) => {
            if (!box.current?.contains(event.target as Node)) onClose();
        };
        window.addEventListener('pointerdown', away, true);
        return () => {
            window.removeEventListener('pointerdown', away, true);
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
                        offer={offer}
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

function Words({ text, level, offer, onText, context, onAsk, onClose }: { text: string; level: (() => number) | null; offer: boolean; onText: (text: string) => void; context: () => ActionCtx; onAsk: (said: string) => Promise<void>; onClose: () => void }) {
    const list = useId();
    const input = useRef<HTMLTextAreaElement>(null);
    // Kinds an engine learns of while the field is open are commands too.
    const [learnt, setLearnt] = useState(0);
    useEffect(() => subscribe(() => setLearnt((n) => n + 1)), []);
    const [ctx] = useState(context);
    const fitting = useMemo(() => {
        void learnt;
        return offer && !text.trim() && !level ? firstCommands(ctx) : fittingCommands(text, ctx);
    }, [text, level, offer, ctx, learnt]);
    // -1 is the ask itself: what the person typed, not a command. Moved by hand, it stays until the words change.
    const [moved, setMoved] = useState<{ text: string; to: number } | null>(null);
    const chosen = moved?.text === text ? moved.to : fitting[0]?.named ? 0 : -1;
    // What music begins with at one glance, eleven and a half rows, as far as the canvas has room: the half one says there is more.
    const [room] = useState(() => Math.max(194, Math.min(404, canvasBox().height - 90)));
    const [plucked, setPlucked] = useState(0);

    useEffect(() => {
        input.current?.focus({ preventScroll: true });
    }, []);
    // The field is as tall as its words.
    useEffect(() => {
        const field = input.current;
        if (!field) return;
        field.style.height = 'auto';
        field.style.height = `${field.scrollHeight}px`;
    }, [text]);

    const run = (fit: Fitting) => {
        onClose();
        pickCommand(fit.action, ctx, text);
    };
    const onKeyDown = (event: KeyboardEvent) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            if (!fitting.length) return;
            event.preventDefault();
            const ways = fitting.length + 1;
            setMoved({ text, to: ((chosen + 1 + (event.key === 'ArrowDown' ? 1 : ways - 1)) % ways) - 1 });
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
            {fitting.length > 0 && (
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
                            <span>{fit.action.title.replace(/^Add /, '')}</span>
                            {/* Said only where two have one name. */}
                            {fitting.some((other) => other !== fit && other.action.title === fit.action.title) && <small>{fit.action.group}</small>}
                            {fit.action.away && <IconDownload size={13} aria-label="not here yet" />}
                        </li>
                    ))}
                </ul>
            )}
        </>
    );
}
