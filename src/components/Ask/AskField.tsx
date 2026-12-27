/**
 * Where the person says what they want. It grows out of the place they point
 * at, or out of the string at the canvas's edge, and is gone again as soon as
 * it is said. A name runs a command, anything else is asked.
 *
 * With nobody to pay for an ask yet, the same box turns into the ways to sign
 * in, and what was asked goes off by itself afterwards.
 */

import { dismissHint, IconCheck, IconDownload, Kbd } from '@openjammer/oj-ui';
import { Fragment, useCallback, useEffect, useId, useLayoutEffect, useDeferredValue, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { subscribe, type ActionCtx } from '../../store/commandRegistry';
import { announce } from '../../a11y/announce';
import type { Control, Setting } from '../../store/setting';
import { followSettings, keysFor } from '../Settings/settings';
import { useShortcutSteps } from '../Settings/shortcutSteps';
import { useKeybindingsStore } from '../../store/keybindingsStore';
import { firstCommands, fittingCommands, learn, moreOf, nameOf, optionSaid, pickCommand, placesHere, scopeOf, sectionsIn, soundsFor, whyOf, type Fitting, type Section } from './commands';
import { Does, type Doing } from './Does';
import { fits } from './fits';
import { SettingControl } from './SettingControl';
import { flips, percent, valueOf } from './settingWords';
import { hush, stopHearing, useHearing } from '../../core/audition';
import type { CoreSession } from '../../core/CoreSession';
import { useCoreRuntime } from '../../core/coreRuntime';
import { hearKind, phraseId } from '../../core/heardKinds';
import { kindActionId } from '../../core/kindActions';
import { placeFor, takePlace } from '../../core/replaceKind';
import { canTry, heardOn, isEffect, leaveTrial, trialId, tryKind, useTrial, type OwnSound } from '../../core/trial';
import { onHeard, useDevices } from '../../midi/deviceStore';
import { readKey } from '../../core/songKeys';
import { keyName } from '../../music/key';
import { tempoNow, useArrangementStore } from '../../store/arrangementStore';
import { songKey } from '../PianoRoll/songKey';
import { SoundRow } from '../Library/SoundRow';
import { fileOfRow, hearRow, holdRows, placeRow } from '../Library/useSound';
import { useShelf } from '../Library/useShelf';
import { nextScope, wordsFor } from './narrower';
import { useRelated } from './related';
import { Scopes } from './ScopeWords';
import { ShortcutKeys } from './ShortcutKeys';
import { SettingTiles } from './SettingTiles';
import { soundWords } from './soundWords';
import { Picture, Shelf, SHELF_COLUMNS } from './Shelf';
import { Strand } from './Strand';
import { HELD_AFTER_MS } from './useHold';
import { useMorph, type Box } from './useMorph';
import { Who } from './Who';
import { fieldRoom, inWindow } from './onScreen';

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
    const { box, inside, now } = useMorph(useCallback<FieldPlace['place']>((size) => inWindow(place(size), size), [place]), from);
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

    // While somebody types the box does not breathe with each letter: it grows at once, and is smaller when the keys rest.
    const rests = useRef<ReturnType<typeof setTimeout>>(undefined);
    useEffect(() => () => clearTimeout(rests.current), []);
    const onTyped = () => {
        const content = inside.current;
        if (!content) return;
        content.style.minHeight = `${content.offsetHeight}px`;
        clearTimeout(rests.current);
        rests.current = setTimeout(() => { content.style.minHeight = ''; }, STILL_MS);
    };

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
                        onTyped={onTyped}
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

/** What is found by name stands there once, and what is only meant under it. */
function withRelated(found: readonly Section[], more: readonly Section[]): readonly Section[] {
    const known = new Set(found.flatMap(({ things }) => things.map(({ action }) => action.id)));
    return [...found, ...more.map((part) => ({ ...part, things: part.things.filter(({ action }) => !known.has(action.id)) }))].filter(({ things }) => things.length);
}

/** Where the arrows go: along a row, or from one to the next. */
const STEPS: Readonly<Record<string, { by: 1 | -1; row?: true }>> = { ArrowDown: { by: 1, row: true }, ArrowUp: { by: -1, row: true }, ArrowRight: { by: 1 }, ArrowLeft: { by: -1 } };

/** So long the keys rest before the box is as small as what is in it. In milliseconds. */
const STILL_MS = 600;

/** So long the keys rest on a sound before it is heard: walking past is not asking. In milliseconds. */
const RESTS_MS = 130;

/** How much of the room the words to press take, at two lines, what the keys do, and the drawn keyboard, which has them on one. */
const TAKES = { groups: 72, does: 36, keyboard: 122 };
/** With less room than this the list alone is worth more. */
const KEYBOARD_FROM = 400;

function Words({ text, offer, onText, onTyped, context, onAsk, onClose }: { text: string; offer: boolean; onText: (text: string) => void; /** A key of theirs did it. */ onTyped: () => void; context: () => ActionCtx; onAsk: (said: string) => Promise<void>; onClose: () => void }) {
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
    const scoped = useMemo(() => (opened && opened.setting.category !== 'keys' ? undefined : scopeOf(text, ctx)), [text, opened, ctx]);
    const amongKeys = scoped?.path.at(-1)!.place === 'settings/keys';
    const binding = useCoreRuntime((state) => state.binding);
    const mine = useShelf(binding);
    // The field answers at once, and a hundred thousand sounds follow it.
    const wanted = useDeferredValue(text);
    const sounds = useMemo(() => {
        const words = scopeOf(wanted, ctx);
        const alone = words?.path[0]!.id === 'sounds';
        if (words ? !alone && !(words.path[0]!.id === 'instruments' && words.rest) : !wanted.trim()) return undefined;
        return soundsFor(words ? words.rest : wanted, mine, (sound, { point }) => { if (binding) void placeRow(binding, sound, point); }, alone);
    }, [wanted, mine, binding, ctx]);
    /** A group with nothing in it is not offered. */
    const has = useMemo(() => {
        void learnt;
        const here = placesHere(scoped, ctx);
        return (place: string) => (place === 'sounds' ? mine.length > 0 : here(place));
    }, [scoped, ctx, learnt, mine]);
    const related = useRelated(text, ctx, !shelf && !opened);
    /** What was found, the best first, and each sort under a name of its own. */
    const parts = useMemo((): readonly Section[] => {
        void learnt;
        const own: Section[] = [...(sounds ? [sounds] : []), ...(related.length ? [{ name: 'Related', as: 'rows' as const, things: related }] : [])];
        if (scoped) return scoped.path[0]!.id === 'sounds' && !scoped.rest ? [...own.map((some) => ({ ...some, name: undefined })), ...sectionsIn(scoped, ctx)] : withRelated(sectionsIn(scoped, ctx), own);
        if (shelf) return [{ as: 'pictures', things: firstCommands(ctx) }];
        const found = text.trim() && !opened ? fittingCommands(text, ctx) : [];
        return withRelated([{ as: 'rows', things: opened ? found : [...found, ...moreOf(text, found, ctx)] }], own);
    }, [text, scoped, shelf, opened, ctx, learnt, sounds, related]);
    const fitting = useMemo(() => parts.flatMap(({ things }) => things), [parts]);
    // -1 is the ask itself: what the person typed, not a command. Moved by hand, it stays until the words change.
    const [moved, keepMoved] = useState<{ text: string; to: number; id?: string } | null>(null);
    // By what it is, not by where: more may come in above it.
    const setMoved = (to: { text: string; to: number } | null) => keepMoved(to && { ...to, id: opened ? undefined : fitting[to.to]?.action.id });
    const openControl = opened?.setting.read();
    const options = useMemo(() => (openControl?.is === 'choice' ? openControl.options.filter(({ label, value, aka = [] }) => fits(text, [label, value, ...aka].join(' '))) : null), [openControl, text]);
    // Of the options it is the one there is now, also when more of them come in.
    const now = options && !text && openControl?.is === 'choice' ? options.findIndex(({ value }) => value === openControl.value) : -1;
    const isMoved = moved?.text === text;
    // What is only meant comes a moment later: it is never what Enter takes by itself.
    const byName = fitting.length > 0 && !related.includes(fitting[0]!);
    const meant = opened || fitting[0]?.named || (scoped && byName) ? Math.max(0, now) : -1;
    const stays = isMoved && moved.id !== undefined ? fitting.findIndex(({ action }) => action.id === moved.id) : -1;
    const chosen = isMoved ? (stays >= 0 ? stays : Math.min(moved.to, (options ?? fitting).length - 1)) : meant;
    const canAsk = text.trim() !== '' && !opened;
    /** What stood there before a press or the Tab key wrote a word: Backspace right after takes the whole word back. */
    const before = useRef<{ now: string; was: string } | null>(null);
    const say = (words: string) => {
        const now = words && `${words} `;
        before.current = { now, was: text };
        onText(now);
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
    const [room] = useState(fieldRoom);
    const [plucked, setPlucked] = useState(0);
    const keyboard = amongKeys && room >= KEYBOARD_FROM;
    const shortcuts = useShortcutSteps();
    /** What the key under the pointer does. */
    const [pointed, setPointed] = useState<string | null>(null);
    /** A sound is in the hand: the field is out of its way. */
    const [carried, setCarried] = useState(false);
    const heard = useHearing((state) => state.id !== null);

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
    /** What the sounds that fit have in common, as words that make them fewer. */
    const tags = useMemo(() => {
        if (scoped?.path[0]!.id !== 'sounds') return undefined;
        const { arrangement } = useArrangementStore.getState();
        const key = arrangement && songKey(arrangement);
        return soundWords(sounds?.some ?? [], scoped.rest, { tempo: arrangement ? tempoNow() : undefined, key: key ? readKey(keyName(key)) : undefined });
    }, [scoped, sounds]);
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
    // A sound is heard once the keys rest on it, and no longer than it is looked at. While the song plays only when it is asked for: there may be an audience.
    const resting = useRef<ReturnType<typeof setTimeout>>(undefined);
    // What a command plays goes on when the field is gone.
    const picked = useRef(false);
    useEffect(() => () => { clearTimeout(resting.current); if (!picked.current) stopHearing(); }, [text]);
    /** The part one stands in. */
    const partAt = (at: number): Section | undefined => {
        let from = 0;
        return parts.find(({ things }) => at < (from += things.length));
    };
    /** Whether there is something to hear of it: a sound of theirs, or how an instrument plays. */
    const hearable = (fit: Fitting | undefined): boolean => Boolean(fit?.sound ? fit.sound.kept?.blob.where !== 'missing' : fit?.say === undefined && fit?.action.id === kindActionId(fit?.action.kind ?? '') && phraseId(fit.action.kind));
    /** The arrow to the side plays it, where that does not go to the next picture. */
    const byArrow = (at: number): boolean => hearable(fitting[at]) && partAt(at)?.as !== 'pictures';
    const onKeys = (session: CoreSession, kind: string, sound?: OwnSound) => tryKind(session, kind, { on: isEffect(session.kinds.get(kind)) ? heardOn(session, ctx.node?.id) : undefined, sound });
    const listen = (at: number) => {
        const fit = fitting[at];
        if (!fit || !binding || !hearable(fit)) return;
        if (!fit.sound && tried === fit.action.kind && hasKeys) void onKeys(binding.session, tried!, fit.own);
        void (fit.sound ? hearRow(binding.session, fit.sound) : hearKind(fit.action.kind!)).catch(() => undefined);
    };
    // An instrument they look at is under their keys, without being in the song: the song's own are again as soon as they look elsewhere. While the song plays their keys may be what is heard of it, so it is asked for by the arrow.
    const session = binding?.session;
    const looksAt = fitting[chosen];
    const tried = looksAt && looksAt.say === undefined && !looksAt.sound && (looksAt.own || looksAt.action.id === kindActionId(looksAt.action.kind ?? '')) && [canTry, isEffect].some((can) => can(session?.kinds.get(looksAt.action.kind!))) ? looksAt.action.kind! : undefined;
    const own = tried ? looksAt?.own : undefined;
    const under = useTrial((state) => tried !== undefined && state.kind === trialId(tried, own));
    const hasKeys = useDevices((state) => state.here.length > 0);
    useEffect(() => {
        if (!session || !tried || !hasKeys || useArrangementStore.getState().isPlaying) return;
        const rests = setTimeout(() => void onKeys(session, tried, own), RESTS_MS);
        return () => clearTimeout(rests);
        // eslint-disable-next-line react-hooks/exhaustive-deps -- by which sound it is, not by each time it is found again
    }, [session, tried, own?.file, own?.key, hasKeys]);
    // From one sound of a plugin to the next it stays open.
    useEffect(() => (session && tried ? () => leaveTrial(session) : undefined), [session, tried]);
    // Their own hand is heard, and not the phrase under it.
    useEffect(() => (under ? onHeard((_, { what, value }) => { if (what === 'note' && value > 0) { clearTimeout(resting.current); hush(); } }) : undefined), [under]);
    const step = (to: number) => {
        setMoved({ text, to });
        clearTimeout(resting.current);
        hush();
        if (!useArrangementStore.getState().isPlaying) resting.current = setTimeout(() => listen(to), RESTS_MS);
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

    /** The card that is selected, where what is looked at could stand in its place. */
    const instead = binding && looksAt?.say === undefined && looksAt?.action.id === kindActionId(looksAt?.action.kind ?? '') ? placeFor(binding, ctx.node, looksAt.action.kind!) : undefined;
    const run = (fit: Fitting, there?: Partial<ActionCtx>) => {
        if (fit.say !== undefined) return say(fit.say);
        const control = fit.action.setting?.read();
        if (control?.is === 'level' && fit.level !== undefined) {
            void control.put(fit.level);
            tell(fit.action.setting!);
            return say('');
        }
        if (control) return change(fit.action.setting!, control, fitting.indexOf(fit));
        stopHearing();
        picked.current = true;
        onClose();
        pickCommand(fit.action, { ...ctx, ...there }, text);
    };
    const onKeyDown = (event: KeyboardEvent) => {
        if (event.nativeEvent.isComposing) return;
        const way = STEPS[event.key];
        if (opened && (event.key === 'Escape' || (options && !text && (event.key === 'ArrowLeft' || event.key === 'Backspace')))) {
            // One step back, and not out of the field.
            event.preventDefault();
            event.stopPropagation();
            return back();
        }
        if (openControl?.is === 'keys') {
            event.preventDefault();
            if (['Control', 'Shift', 'Alt', 'Meta'].includes(event.key)) return;
            const { put } = openControl;
            shortcuts.change(() => void put({ key: event.key, ...(event.ctrlKey && { ctrl: true }), ...(event.metaKey && { meta: true }), ...(event.shiftKey && { shift: true }), ...(event.altKey && { alt: true }) }));
            return back();
        }
        if (options) {
            if (way?.row && options.length) {
                event.preventDefault();
                setMoved({ text, to: (chosen + options.length + way.by) % options.length });
            } else if (event.key === 'Enter') {
                event.preventDefault();
                const option = options[chosen];
                if (option) take(option.value);
            }
            return;
        }
        if (amongKeys && shortcuts.takeBack(event.nativeEvent)) return;
        const here = fitting[chosen]?.action.setting;
        // Before it was gone to, the arrows are still about the words.
        const atEnd = event.currentTarget instanceof HTMLTextAreaElement && event.currentTarget.selectionStart === text.length;
        if (event.key === 'Escape' && (heard || text)) {
            // One step back at a time: the sound, the words, and then the field.
            event.preventDefault();
            event.stopPropagation();
            if (heard) hush();
            else onText('');
            return;
        }
        if (event.key === 'Backspace' && before.current?.now === text && text && atEnd) {
            event.preventDefault();
            onText(before.current.was);
            before.current = null;
            return;
        }
        if (event.key === 'Tab') {
            // The next group, or part of one: from the words, with no hand on the mouse.
            event.preventDefault();
            const next = shelf || scoped ? nextScope(scoped, event.shiftKey ? -1 : 1) : fitting.find((fit) => fit.say !== undefined)?.say;
            if (next !== undefined) say(next);
            return;
        }
        if (way && !way.row && byArrow(chosen) && (isMoved || (way.by > 0 && atEnd))) {
            event.preventDefault();
            clearTimeout(resting.current);
            if (heard) hush();
            else if (way.by > 0) listen(chosen);
            return;
        }
        if (way && !way.row && here && !shelf && !(scoped && here.read()?.is !== 'level') && (moved?.text === text || (way.by > 0 && atEnd))) {
            event.preventDefault();
            setMoved({ text, to: chosen });
            return nudge(here, way.by, chosen);
        }
        if (way && fitting.length && (shelf || way.row || (scoped && (moved?.text === text || (way.by > 0 && atEnd))))) {
            event.preventDefault();
            if (shelf || scoped) {
                // On the shelf a step up from the first row is back at the words.
                const to = !way.row ? chosen + way.by : chosen < 0 ? 0 : beyond(chosen, way.by);
                // Under the last of them is the ask, and over the first.
                const out = canAsk && way.row && (chosen < 0 ? false : to === chosen);
                const last = fitting.length - 1;
                step(out ? -1 : canAsk && chosen < 0 ? (way.by > 0 ? 0 : last) : Math.max(shelf ? -1 : 0, Math.min(last, to)));
                return;
            }
            const ways = fitting.length + 1;
            step(((chosen + 1 + ways + way.by) % ways) - 1);
        } else if (event.key === 'Enter' && !event.shiftKey) {
            event.preventDefault();
            const fit = fitting[chosen];
            if (fit && instead && (event.ctrlKey || event.metaKey)) {
                onClose();
                learn(fit.action, ctx, text);
                void takePlace(binding!, ctx.node!, fit.action.kind!);
            } else if (fit) run(fit);
            else if (text.trim()) void onAsk(text);
        }
    };

    /** The word it was found by, beside a name that does not say. */
    const why = (fit: Fitting) => {
        const word = fit.before ? 'picked before' : fit.say === undefined && !fit.action.setting ? whyOf(scoped?.rest ?? text, fit.action) : undefined;
        return word && <em className="ask-field__why">{word}</em>;
    };
    /** One under the other: its picture, its name, and what there is to say or set at its end. */
    const rows = (things: readonly Fitting[], start: number) => (
                <ul className="ask-field__fitting" role="group" aria-label="Commands">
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
                            data-say={fit.say !== undefined || undefined}
                        >
                            {fit.action.kind && <span className="ask-field__picture"><Picture action={fit.action} lively={i === chosen} /></span>}
                            <span>{nameOf(fit.action)}{why(fit)}</span>
                            {/* Else said only where two have one name. */}
                            {fit.count !== undefined && <small>{fit.count.toLocaleString()}</small>}
                            {fit.say !== undefined && fit === fitting.find(({ say }) => say !== undefined) && <Kbd>Tab</Kbd>}
                            {!control && fit.say === undefined && (fit.action.from || things.some((other) => other !== fit && other.action.title === fit.action.title)) && <small>{fit.action.from ?? fit.action.group}</small>}
                            {!control && !fit.action.kind && keysFor(fit.action.title) && <Kbd>{keysFor(fit.action.title)}</Kbd>}
                            {fit.action.away && <IconDownload size={13} aria-label="not here yet" />}
                            {control && fit.level !== undefined ? <small>{valueOf(control)} → {percent(fit.level)}</small> : control && <SettingControl title={fit.action.title} control={control} asking={opened?.setting.id === setting?.id} meant={meant} />}
                        </li>;
                    })}
                </ul>
    );

    /** The person's own sounds: a press hears one, Enter or two presses bring it in, and it can be pulled to where it goes. */
    const soundRows = ({ name, things }: Section, start: number) => (
        <div className="ask-sounds" role="group" aria-label={name ?? 'Your sounds'}>
            {things.map((fit, n) => {
                const i = start + n;
                const { sound } = fit;
                return sound && binding ? (
                    <div key={fit.action.id} ref={i === chosen ? (row) => row?.scrollIntoView?.({ block: 'nearest' }) : undefined} onPointerMove={() => i !== chosen && setMoved({ text, to: i })}>
                        <SoundRow
                            id={`${list}-${i}`}
                            session={binding.session}
                            row={sound}
                            current={false}
                            chosen={i === chosen}
                            into={i === chosen ? 'the song' : null}
                            said={null}
                            onPress={(row, _event, part) => {
                                setMoved({ text, to: i });
                                input.current?.focus({ preventScroll: true });
                                if (heard && stays === i && part === undefined) hush();
                                else void hearRow(binding.session, row, part).catch(() => undefined);
                            }}
                            onUse={() => run(fit)}
                            onHold={(row, transfer) => {
                                holdRows([row], transfer, (one) => fileOfRow(binding.session, one));
                                hush();
                                // Once the hand has its picture, the field is out of its way.
                                setTimeout(() => setCarried(true));
                            }}
                            onKeep={() => {}}
                        />
                    </div>
                ) : <Fragment key={fit.action.id}>{rows([fit], i)}</Fragment>;
            })}
        </div>
    );
    /** Said to the assistant: the way it is where nothing is called so, else the last one. */
    const ask = canAsk && (
        <div className="ask-field__ask" role="option" id={`${list}--1`} aria-selected={chosen === -1} onPointerMove={() => chosen !== -1 && setMoved({ text, to: -1 })} onPointerDown={(event) => event.preventDefault()} onClick={() => void onAsk(text)}>
            Ask the assistant
        </div>
    );
    const at = fitting[chosen];
    const doing = (): { about?: string; keys: Doing[] } => {
        if (keyboard && pointed && openControl?.is !== 'keys') return { about: pointed, keys: [] };
        if (openControl?.is === 'keys') return { about: 'Press the keys it is to have', keys: [{ key: 'Esc', does: 'Leave it' }] };
        if (opened) return { about: opened.setting.about, keys: [{ key: '↵', does: 'Choose' }, { key: 'Esc', does: 'Back' }] };
        if (!at) return canAsk ? { keys: [{ key: '↵', does: 'Ask the assistant' }] } : { about: 'Type what you want, or look through it', keys: [{ key: 'Tab', does: 'Instruments' }] };
        const control = at.action.setting?.read();
        if (at.say !== undefined) return { keys: [{ key: '↵', does: 'Show them' }] };
        if (at.sound) return { about: 'Drag it to a pad, a track or the canvas', keys: [{ key: '→', does: heard ? 'Stop' : 'Hear it' }, { key: '↵', does: 'Bring it in' }] };
        if (!control) return { about: under ? (isEffect(session?.kinds.get(tried!)) ? 'On what you play' : 'On your keys') : undefined, keys: [...(byArrow(chosen) ? [{ key: '→', does: heard ? 'Stop' : 'Hear it' }] : []), ...(instead ? [{ key: 'Ctrl ↵', does: `In place of ${instead}` }] : []), { key: '↵', does: at.action.away ? `Get and add ${nameOf(at.action)}` : at.action.title }] };
        const { about } = at.action.setting!;
        if (at.level !== undefined) return { about, keys: [{ key: '↵', does: `Set to ${percent(at.level)}` }] };
        if (control.is === 'level') return { about, keys: [{ key: '← →', does: 'Less, more' }] };
        if (keyboard) return { about: 'Drag a key onto another to swap them', keys: [{ key: '↵', does: 'Change the keys' }] };
        const other = flips(control) && control.is === 'choice' ? control.options.find(({ value }) => value !== control.value)?.label : undefined;
        return { about, keys: [{ key: '↵', does: control.is === 'switch' ? (control.on ? 'Turn off' : 'Turn on') : other ?? (control.is === 'keys' ? 'Change the keys' : 'Choose') }] };
    };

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
                    aria-activedescendant={chosen >= 0 || canAsk ? `${list}-${chosen}` : undefined}
                    autoComplete="off"
                    spellCheck={false}
                    onChange={(event) => {
                        onTyped();
                        onText(event.target.value.replace(/\n/g, ' '));
                        setPlucked((n) => n + 1);
                    }}
                    onKeyDown={onKeyDown}
                />
            </div>
            {(shelf || scoped) && <Scopes scoped={scoped} tags={tags} has={has} onSay={say} />}
            {keyboard && fitting.length > 0 && (
                <ShortcutKeys
                    listed={fitting.map(({ action }) => action)}
                    looksAt={at?.action}
                    onSay={setPointed}
                    onGo={(to) => {
                        const all = fitting.findIndex(({ action }) => action.id === to.id);
                        // One the words leave out: they go, and it is there.
                        const words = all < 0 ? `${wordsFor(scoped!.path)} ` : text;
                        if (all < 0) onText(words);
                        keepMoved({ text: words, to: Math.max(0, all), id: to.id });
                    }}
                    onMove={(ids, to) => shortcuts.change(() => useKeybindingsStore.getState().setBinding(ids, to))}
                />
            )}
            {meant === -1 && ask}
            {scoped && !fitting.length && <p className="ask-field__none">Nothing is called that</p>}
            {shelf && fitting.length > 0 && <Shelf id={list} room={room - TAKES.groups - TAKES.does} things={fitting} chosen={chosen} onPoint={(to) => setMoved({ text, to })} onPick={run} onPulled={run} />}
            {!shelf && !options && fitting.length > 0 && (
                <div id={list} className="ask-found" data-carried={carried || undefined} onDragEnd={(event) => { setCarried(false); if (event.dataTransfer.dropEffect !== 'none') onClose(); }} role="listbox" aria-label="Found" style={{ maxHeight: room - TAKES.does - (scoped ? TAKES.groups : 0) - (keyboard ? TAKES.keyboard : 0) }}>
                    {parts.map((part, n) => {
                        const start = parts.slice(0, n).reduce((sum, { things }) => sum + things.length, 0);
                        const name = part.name ?? scoped?.path.at(-1)!.name ?? 'Commands';
                        const point = (to: number) => { if (!openControl) setMoved({ text, to }); };
                        return (
                            <Fragment key={`${n} ${part.as}`}>
                                {part.name && <h3 aria-hidden="true">{part.name}{part.count !== undefined && part.count > part.things.length && <small>{part.count.toLocaleString()}</small>}</h3>}
                                {part.as === 'pictures' ? <Shelf id={list} name={name} start={start} things={part.things} chosen={chosen} onPoint={point} onPick={run} onPulled={run} />
                                    : part.as === 'tiles' ? <SettingTiles id={list} things={part.things} chosen={chosen} onPoint={point} onPick={run} />
                                    : part.as === 'sounds' ? soundRows(part, start)
                                    : rows(part.things, start)}
                            </Fragment>
                        );
                    })}
                    {/* The last of them, and the first where nothing is called so. */}
                    {meant !== -1 && ask}
                </div>
            )}
            {/* The setting stands in the field, and what it can be under it. */}
            {opened && options && (
                <ul id={list} className="ask-field__fitting" role="listbox" aria-label={opened.setting.title} style={{ maxHeight: room - TAKES.does }}>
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
            <Does {...doing()} />
        </>
    );
}
