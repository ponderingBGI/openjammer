/**
 * Where the person says what they want. It grows out of the place they point
 * at, or out of the string at the canvas's edge, and is gone again as soon as
 * it is said. A name runs a command, anything else is asked.
 *
 * With nobody to pay for an ask yet, the same box turns into the ways to sign
 * in, and what was asked goes off by itself afterwards.
 */

import { dismissHint, IconCheck, IconDownload } from '@openjammer/oj-ui';
import { Fragment, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { subscribe, type ActionCtx } from '../../store/commandRegistry';
import { announce } from '../../a11y/announce';
import type { Control, Setting } from '../../store/setting';
import { followSettings } from '../Settings/settings';
import { firstCommands, fittingCommands, scopeOf, sectionsIn, type Section, nameOf, optionSaid, pickCommand, type Fitting } from './commands';
import { fits } from './fits';
import { SettingControl } from './SettingControl';
import { flips, valueOf } from './settingWords';
import { nextScope } from './narrower';
import { Scopes } from './ScopeWords';
import { SettingTiles } from './SettingTiles';
import { Picture, Shelf, SHELF_COLUMNS } from './Shelf';
import { Strand } from './Strand';
import { HELD_AFTER_MS } from './useHold';
import { useMorph, type Box } from './useMorph';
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
    onClose: () => void;
}

export function AskField({ from, place, start, words, offer, context, onAsk, onClose }: AskFieldProps) {
    const { box, inside, now } = useMorph(place, from);
    const [showing, setShowing] = useState(start);
    const [text, setText] = useState(words);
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
                {showing === 'who' ? (
                    <Who onDone={onClose} />
                ) : (
                    <Words
                        text={text}
                        offer={offered}
                        onText={setText}
                        context={context}
                        onAsk={async (said) => {
                            if ((await onAsk(said, now())) === 'held') setShowing('who');
                            else onClose();
                        }}
                        onClose={onClose}
                    />
                )}
            </div>
        </div>
    );
}

/** Where the arrows go: along a row, or from one to the next. */
const STEPS: Readonly<Record<string, { by: 1 | -1; row?: true }>> = { ArrowDown: { by: 1, row: true }, ArrowUp: { by: -1, row: true }, ArrowRight: { by: 1 }, ArrowLeft: { by: -1 } };

/** How much of the room the words to press take, at two lines. */
const UNDER_WORDS = 70;

function Words({ text, offer, onText, context, onAsk, onClose }: { text: string; offer: boolean; onText: (text: string) => void; context: () => ActionCtx; onAsk: (said: string) => Promise<void>; onClose: () => void }) {
    const list = useId();
    const input = useRef<HTMLTextAreaElement>(null);
    // Kinds an engine learns of while the field is open are commands too.
    const [learnt, setLearnt] = useState(0);
    useEffect(() => {
        const again = () => setLearnt((n) => n + 1);
        const offs = [subscribe(again), followSettings(again)];
        return () => offs.forEach((off) => off());
    }, []);
    const [ctx] = useState(context);
    /** Before a word is typed there is a shelf of things to take. */
    const [opened, setOpened] = useState<{ words: string; setting: Setting; row: number } | null>(null);
    const shelf = offer && !text.trim() && !opened;
    /** What the words make it smaller to. */
    const scoped = useMemo(() => (opened ? undefined : scopeOf(text, ctx)), [text, opened, ctx]);
    /** What was found: under names of their own where it was made smaller, else in one piece. */
    const parts = useMemo((): readonly Section[] => {
        void learnt;
        return scoped ? sectionsIn(scoped, ctx) : [shelf ? { as: 'pictures', things: firstCommands(ctx) } : { as: 'rows', things: fittingCommands(text, ctx) }];
    }, [text, scoped, shelf, ctx, learnt]);
    const fitting = useMemo(() => parts.flatMap(({ things }) => things), [parts]);
    // -1 is the ask itself: what the person typed, not a command. Moved by hand, it stays until the words change.
    const [moved, setMoved] = useState<{ text: string; to: number } | null>(null);
    const openControl = opened?.setting.read();
    const options = useMemo(() => (openControl?.is === 'choice' ? openControl.options.filter(({ label, value, aka = [] }) => fits(text, [label, value, ...aka].join(' '))) : null), [openControl, text]);
    // Of the options it is the one there is now, also when more of them come in.
    const now = options && !text && openControl?.is === 'choice' ? options.findIndex(({ value }) => value === openControl.value) : -1;
    const chosen = moved?.text === text ? moved.to : opened || fitting[0]?.named ? Math.max(0, now) : -1;
    const say = (words: string) => {
        onText(words);
        setPlucked((n) => n + 1);
        input.current?.focus({ preventScroll: true });
    };
    const settings = shelf ? '' : fitting.flatMap(({ action }) => action.setting?.id ?? []).join(' ');
    const looked = useRef(new Set<string>());
    useEffect(() => {
        for (const { action: { setting } } of settings ? fitting : []) {
            if (!setting || looked.current.has(setting.id)) continue;
            looked.current.add(setting.id);
            setting.freshen?.();
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps -- by which settings are shown, not by each change of one
    }, [settings]);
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

    /** The one over or under it, by where they stand: some are side by side, some are rows. */
    const beyond = (at: number, by: 1 | -1): number => {
        const here = rowAt(at)?.getBoundingClientRect();
        if (!here?.height) return at + by * (shelf ? SHELF_COLUMNS : 1);
        const middle = here.left + here.width / 2;
        let best: { to: number; row: number; off: number } | undefined;
        for (let to = at + by; to >= 0 && to < fitting.length; to += by) {
            const there = rowAt(to)?.getBoundingClientRect();
            if (!there || (by > 0 ? there.top < here.bottom - 1 : there.bottom > here.top + 1)) continue;
            if (best && Math.abs(there.top - best.row) > 1) break;
            const off = Math.max(0, there.left - middle, middle - there.right);
            if (!best || off < best.off) best = { to, row: there.top, off };
        }
        return best?.to ?? (shelf && by < 0 ? -1 : at);
    };
    const rowAt = (at: number) => document.getElementById(`${list}-${at}`) ?? undefined;
    const tell = (setting: Setting) => {
        const now = setting.read();
        if (now) announce(`${setting.title}: ${valueOf(now)}`);
    };
    const back = () => {
        if (!opened) return;
        setOpened(null);
        onText(opened.words);
        setMoved({ text: opened.words, to: opened.row });
    };
    const take = (value: string) => {
        if (openControl?.is === 'choice' && value !== openControl.value) {
            void openControl.pick(value, rowAt(chosen));
            tell(opened!.setting);
        }
        back();
    };
    /** Enter or a press on the row of a setting: it is flipped there, or shows what there is to choose from. */
    const change = (setting: Setting, control: Control, at: number) => {
        setMoved({ text, to: at });
        if ('busy' in control && control.busy) return;
        if (control.is === 'switch') void control.turn(!control.on, rowAt(at));
        // A level has its slider, and the arrows to the sides.
        else if (control.is === 'level') return;
        else if (control.is === 'keys') return setOpened({ words: text, setting, row: at });
        else {
            const meant = optionSaid(text, control.options) ?? (flips(control) ? control.options.find(({ value }) => value !== control.value) : undefined);
            if (!meant || control.careful) {
                // What is typed from here on finds one of them.
                setOpened({ words: text, setting, row: at });
                onText('');
                setMoved(null);
                return;
            }
            if (meant.value !== control.value) void control.pick(meant.value, rowAt(at));
        }
        tell(setting);
    };
    /** The arrows to the sides turn a level, and go along what there are few of. */
    const nudge = (setting: Setting, by: 1 | -1, at: number) => {
        const control = setting.read();
        if (!control || ('busy' in control && control.busy)) return;
        if (control.is === 'level') void control.put(Math.min(control.max, Math.max(control.min, Math.round((control.value + by * Math.max(control.step, 0.05)) * 100) / 100)));
        else if (control.is === 'switch') { if (control.on !== by > 0) void control.turn(by > 0, rowAt(at)); }
        else if (control.is === 'choice' && !control.careful) {
            const next = control.options[control.options.findIndex(({ value }) => value === control.value) + by];
            if (next) void control.pick(next.value, rowAt(at));
        } else return;
        tell(setting);
    };

    const run = (fit: Fitting, there?: Partial<ActionCtx>) => {
        const control = fit.action.setting?.read();
        if (control) return change(fit.action.setting!, control, fitting.indexOf(fit));
        onClose();
        pickCommand(fit.action, { ...ctx, ...there }, text);
    };
    const onKeyDown = (event: KeyboardEvent) => {
        if (event.nativeEvent.isComposing) return;
        const step = STEPS[event.key];
        if (opened && (event.key === 'Escape' || (options && !text && (event.key === 'ArrowLeft' || event.key === 'Backspace')))) {
            // One step back, and not out of the field.
            event.preventDefault();
            event.stopPropagation();
            return back();
        }
        if (openControl?.is === 'keys') {
            event.preventDefault();
            if (['Control', 'Shift', 'Alt', 'Meta'].includes(event.key)) return;
            void openControl.put({ key: event.key, ...(event.ctrlKey && { ctrl: true }), ...(event.metaKey && { meta: true }), ...(event.shiftKey && { shift: true }), ...(event.altKey && { alt: true }) });
            tell(opened!.setting);
            return back();
        }
        if (options) {
            if (step?.row && options.length) {
                event.preventDefault();
                setMoved({ text, to: (chosen + options.length + step.by) % options.length });
            } else if (event.key === 'Enter') {
                event.preventDefault();
                const option = options[chosen];
                if (option) take(option.value);
            }
            return;
        }
        const here = fitting[chosen]?.action.setting;
        // Before it was gone to, the arrows are still about the words.
        const atEnd = event.currentTarget instanceof HTMLTextAreaElement && event.currentTarget.selectionStart === text.length;
        if (event.key === 'Tab') {
            // The next group, or part of one: from the words, with no hand on the mouse.
            event.preventDefault();
            const next = nextScope(scoped, event.shiftKey ? -1 : 1);
            if (next !== undefined && (shelf || scoped)) say(next);
            return;
        }
        if (step && !step.row && here && !shelf && !(scoped && here.read()?.is !== 'level') && (moved?.text === text || (step.by > 0 && atEnd))) {
            event.preventDefault();
            setMoved({ text, to: chosen });
            return nudge(here, step.by, chosen);
        }
        if (step && fitting.length && (shelf || step.row || (scoped && (moved?.text === text || (step.by > 0 && atEnd))))) {
            event.preventDefault();
            if (shelf || scoped) {
                // On the shelf a step up from the first row is back at the words.
                const to = !step.row ? chosen + step.by : chosen < 0 ? 0 : beyond(chosen, step.by);
                setMoved({ text, to: Math.max(shelf ? -1 : 0, Math.min(fitting.length - 1, to)) });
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

    /** One under the other: its picture, its name, and what there is to say or set at its end. */
    const rows = (things: readonly Fitting[], start: number) => (
                <ul id={scoped ? undefined : list} className="ask-field__fitting" role={scoped ? 'group' : 'listbox'} aria-label="Commands" style={{ maxHeight: room }}>
                    {things.map((fit, n) => {
                        const i = start + n;
                        const { setting } = fit.action;
                        const control = setting?.read();
                        const said = control?.is === 'choice' && !control.careful ? optionSaid(text, control.options) : undefined;
                        const meant = control?.is === 'choice' && said?.value !== control.value ? said : undefined;
                        return <li
                            key={fit.action.id}
                            id={`${list}-${i}`}
                            role="option"
                            aria-selected={i === chosen}
                            aria-label={control ? `${nameOf(fit.action)}, ${valueOf(control)}${meant ? `, to ${meant.label}` : ''}` : undefined}
                            data-setting={control?.is}
                            ref={i === chosen ? (row) => row?.scrollIntoView?.({ block: 'nearest' }) : undefined}
                            onPointerMove={() => i !== chosen && !openControl && setMoved({ text, to: i })}
                            // What is typed keeps the focus, but for a level, which is pulled.
                            onPointerDown={(event) => { if (!(event.target instanceof HTMLInputElement)) event.preventDefault(); }}
                            onPointerUp={() => control && input.current?.focus({ preventScroll: true })}
                            onClick={() => run(fit)}
                        >
                            {fit.action.kind && <span className="ask-field__picture"><Picture action={fit.action} lively={i === chosen} /></span>}
                            <span>{nameOf(fit.action)}</span>
                            {/* Else said only where two have one name. */}
                            {!control && (fit.action.from || things.some((other) => other !== fit && other.action.title === fit.action.title)) && <small>{fit.action.from ?? fit.action.group}</small>}
                            {fit.action.away && <IconDownload size={13} aria-label="not here yet" />}
                            {control && <SettingControl title={fit.action.title} control={control} asking={opened?.setting.id === setting?.id} meant={meant} />}
                        </li>;
                    })}
                </ul>
    );

    return (
        <>
            <div className="ask-field__words" data-chosen={chosen === -1 && text.trim() !== ''}>
                <Strand mood="still" pluck={plucked} />
                <textarea
                    ref={input}
                    rows={1}
                    value={text}
                    aria-label={opened && options ? opened.setting.title : 'Say what you want'}
                    placeholder={opened && options ? opened.setting.title : undefined}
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
            {(shelf || scoped) && <Scopes scoped={scoped} onSay={say} />}
            {scoped && !fitting.length && <p className="ask-field__none">Nothing is called that</p>}
            {shelf && fitting.length > 0 && <Shelf id={list} room={room - UNDER_WORDS} things={fitting} chosen={chosen} onPoint={(to) => setMoved({ text, to })} onPick={run} onPulled={run} />}
            {scoped && fitting.length > 0 && (
                <div id={list} className="ask-found" role="listbox" aria-label="Found" style={{ maxHeight: room - UNDER_WORDS }}>
                    {parts.map((part, n) => {
                        const start = parts.slice(0, n).reduce((sum, { things }) => sum + things.length, 0);
                        const name = part.name ?? scoped.path.at(-1)!.name;
                        const point = (to: number) => { if (!openControl) setMoved({ text, to }); };
                        return (
                            <Fragment key={name}>
                                {part.name && <h3 aria-hidden="true">{part.name}</h3>}
                                {part.as === 'pictures' ? <Shelf id={list} name={name} start={start} things={part.things} chosen={chosen} onPoint={point} onPick={run} onPulled={run} />
                                    : part.as === 'tiles' ? <SettingTiles id={list} things={part.things} chosen={chosen} onPoint={point} onPick={run} />
                                    : rows(part.things, start)}
                            </Fragment>
                        );
                    })}
                </div>
            )}
            {/* The setting stands in the field, and what it can be under it. */}
            {opened && options && (
                <ul id={list} className="ask-field__fitting" role="listbox" aria-label={opened.setting.title} style={{ maxHeight: room }}>
                    {options.map(({ value, label }, i) => (
                        <li
                            key={value}
                            id={`${list}-${i}`}
                            role="option"
                            aria-selected={i === chosen}
                            ref={i === chosen ? (row) => row?.scrollIntoView?.({ block: 'nearest' }) : undefined}
                            onPointerMove={() => i !== chosen && setMoved({ text, to: i })}
                            onPointerDown={(event) => event.preventDefault()}
                            onClick={() => take(value)}
                        >
                            <span>{label}</span>
                            {openControl?.is === 'choice' && value === openControl.value && <IconCheck size={13} aria-label="chosen" />}
                        </li>
                    ))}
                    {!options.length && <li className="ask-field__none">No match</li>}
                </ul>
            )}
            {!shelf && !scoped && !options && fitting.length > 0 && rows(fitting, 0)}
        </>
    );
}
