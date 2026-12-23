/**
 * Where the person says what they want. It grows out of the place they point
 * at, or out of the string at the canvas's edge, and is gone again as soon as
 * it is said. A name runs a command, anything else is asked.
 *
 * With nobody to pay for an ask yet, the same box turns into the ways to sign
 * in, and what was asked goes off by itself afterwards.
 */

import { Button, dismissHint, Hint } from '@openjammer/oj-ui';
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { accountFrom, SERVICE_NAMES, signIn, signInAtOpenRouter, signOut, useAccount } from '../../ai/ask/account';
import { isTauri } from '../../ai/tauri';
import { subscribe, type ActionCtx } from '../../store/commandRegistry';
import { useAskStore } from '../../store/askStore';
import { fittingCommands, pickCommand, type Fitting } from './commands';
import { Strand } from './Strand';
import { useMorph, type Box } from './useMorph';
import { useVoice } from './useVoice';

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
    context: () => ActionCtx;
    /** Ask for it. Resolves to whether it went off, or waits for an account. */
    onAsk: (words: string, box: Box) => Promise<'going' | 'held'>;
    /** The person holds on: listen to them. */
    talking: boolean;
    /** What they said by the time they let go. */
    onSaid: (sound: Float32Array<ArrayBuffer>, box: Box) => void;
    onClose: () => void;
}

export function AskField({ from, place, start, words, context, talking, onSaid, onAsk, onClose }: AskFieldProps) {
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

// ---- the words ----------------------------------------------------------------------------

function Words({ text, level, onText, context, onAsk, onClose }: { text: string; level: (() => number) | null; onText: (text: string) => void; context: () => ActionCtx; onAsk: (said: string) => Promise<void>; onClose: () => void }) {
    const list = useId();
    const input = useRef<HTMLTextAreaElement>(null);
    // Kinds an engine learns of while the field is open are commands too.
    const [learnt, setLearnt] = useState(0);
    useEffect(() => subscribe(() => setLearnt((n) => n + 1)), []);
    const [ctx] = useState(context);
    const fitting = useMemo(() => {
        void learnt;
        return fittingCommands(text, ctx);
    }, [text, ctx, learnt]);
    // -1 is the ask itself: what the person typed, not a command. Moved by hand, it stays until the words change.
    const [moved, setMoved] = useState<{ text: string; to: number } | null>(null);
    const chosen = moved?.text === text ? moved.to : fitting[0]?.named ? 0 : -1;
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
                <ul id={list} className="ask-field__fitting" role="listbox" aria-label="Commands">
                    {fitting.map((fit, i) => (
                        <li
                            key={fit.action.id}
                            id={`${list}-${i}`}
                            role="option"
                            aria-selected={i === chosen}
                            onPointerMove={() => i !== chosen && setMoved({ text, to: i })}
                            onClick={() => run(fit)}
                        >
                            <span>{fit.action.title.replace(/^Add /, '')}</span>
                            {/* Said only where two have one name. */}
                            {fitting.some((other) => other !== fit && other.action.title === fit.action.title) && <small>{fit.action.group}</small>}
                        </li>
                    ))}
                </ul>
            )}
        </>
    );
}

// ---- who does it --------------------------------------------------------------------------

function Who({ onDone }: { onDone: () => void }) {
    const account = useAccount((state) => state.account);
    const held = useAskStore((state) => state.held);
    const [away, setAway] = useState<AbortController | null>(null);
    const [pasted, setPasted] = useState('');
    const [wrong, setWrong] = useState('');
    // In the desktop app the code OpenRouter shows is pasted here: a browser cannot come back to the app.
    const [typed, setTyped] = useState<{ code: (code: string) => void } | null>(null);
    useEffect(() => () => away?.abort(), [away]);
    const first = useRef<HTMLButtonElement>(null);
    useEffect(() => {
        first.current?.focus({ preventScroll: true });
        // Nobody asked what the button is: it was reached by itself.
        dismissHint();
    }, []);

    const go = () => {
        const stop = new AbortController();
        setAway(stop);
        setWrong('');
        const code = isTauri() ? new Promise<string>((resolve) => setTyped({ code: resolve })) : undefined;
        signInAtOpenRouter(stop.signal, code).then(
            (found) => {
                signIn(found);
                onDone();
            },
            (error: unknown) => {
                if (stop.signal.aborted) return;
                setAway(null);
                setTyped(null);
                setWrong(error instanceof Error ? error.message : 'That did not work.');
            },
        );
    };
    const paste = (text: string) => {
        setPasted(text);
        setWrong('');
        if (typed && text.trim()) return typed.code(text);
        const found = accountFrom(text);
        if (!found) return;
        // A server of one's own is an address and a model, typed: it is taken with Enter.
        if (found.service === 'own') return;
        signIn(found);
        onDone();
    };

    const waiting = away !== null && !typed;
    let body: ReactNode;
    if (account) {
        body = (
            <div className="ask-who__account">
                <span>{SERVICE_NAMES[account.service]}</span>
                <small>{account.model}</small>
                <Button variant="ghost" onClick={signOut}>
                    Sign out
                </Button>
            </div>
        );
    } else {
        body = (
            <>
                <Button variant="primary" onClick={go} disabled={waiting} hint={{ hint: 'Claude, GPT, Gemini and more', explain: 'Opens OpenRouter, where one account pays for Claude, GPT, Gemini and many others. You say yes there and come back.' }}
                    ref={first}
                >
                    {waiting ? 'Say yes in the other window' : 'Sign in with OpenRouter'}
                </Button>
                <form
                    onSubmit={(event) => {
                        event.preventDefault();
                        const found = accountFrom(pasted);
                        if (!found) return setWrong('That is no key I know.');
                        signIn(found);
                        onDone();
                    }}
                >
                    <input type="text" name="username" autoComplete="username" value="Openjammer" readOnly hidden />
                    <Hint hint="Claude, OpenAI or OpenRouter" explain="A key from Claude, OpenAI or OpenRouter, or the address and model of a server of your own. It stays in this window and goes only to that service.">
                    <input
                        type="password"
                        name="password"
                        autoComplete="current-password"
                        className="ask-who__key"
                        placeholder={typed ? 'paste the code' : 'or paste a key'}
                        aria-label={typed ? 'The code from OpenRouter' : 'A key from Claude, OpenAI or OpenRouter'}
                        value={pasted}
                        onChange={(event) => paste(event.target.value)}
                    />
                    </Hint>
                </form>
            </>
        );
    }
    return (
        <div className="ask-who">
            <div className="ask-who__held">
                <Strand mood={waiting ? 'working' : 'still'} />
                <span>{held?.words ?? 'Who does the asking'}</span>
            </div>
            {(wrong || held?.why) && (
                <p className="ask-who__wrong" role="alert">
                    {wrong || held?.why}
                </p>
            )}
            {body}
        </div>
    );
}
