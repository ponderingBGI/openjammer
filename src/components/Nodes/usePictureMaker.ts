/**
 * What a Picture face does, apart from how it is laid out: the words, the
 * shape, Make and Stop, the wash and the pill, failures, the generator swap,
 * references dropped, pasted or chosen, and the takes. The Picture card
 * (`CorePictureCard.tsx`) and Studio (`Studio/StudioSurface.tsx`) are two
 * layouts of this one hook, so a picture made, a reference added or a take
 * brought back in one is the same edit, by the same code, as in the other.
 *
 * With no node yet (Studio on a patch with no generator), `create` makes one:
 * Make asks for it with the words and shape set in the same edit, and a photo
 * dropped asks for it with nothing set, so nothing runs that was not asked
 * for (`studio.ts`).
 *
 * A generator the person has not allowed yet (a worker kind, `"allowed": false`
 * in the kinds listing) shows Allow where Make is, before anything is pressed,
 * and nothing is pressed while it is not allowed. In the desktop app Allow asks
 * the app, which asks the person in the system's own dialog; a yes given to an
 * Allow pressed with words typed makes the picture at once, as Make would have,
 * for that generator and those words only. Elsewhere the same place copies the
 * `oj grant` command.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ClipboardEvent, type DragEvent, type KeyboardEvent } from 'react';
import type { GraphNode } from '../../engine/types';
import { useCoreRuntime } from '../../core/coreRuntime';
import { useCoreValue } from '../../core/useCoreValue';
import { useCoreJob, useCorePicture } from '../../core/useCorePicture';
import type { MakeOutcome, Reached } from '../../core/coreJobs';
import type { Asked } from '../../core/pictureSeries';
import {
    allowWorkerFromApp,
    CARD_SIDE,
    claimFailures,
    claimSwap,
    failureKind,
    failureOf,
    failureReason,
    formatSeconds,
    generatorKinds,
    parsePixels,
    grantCommand,
    shapeOfSize,
    shapeOfText,
    shapeRatio,
    shapeSize,
    SHAPES,
    takePromptFocus,
    takesShape,
    type CorePicture,
    type FailureKind,
    type Generator,
    type Shape,
} from '../../core/corePictures';
import { CORE_DRIVEN_KEY } from '../../core/projection';
import { addReference, fedFromOutside, goBackToTake, removeReference, SLOT_DRAG_TYPE, TAKE_DRAG_TYPE, takeToReference, wireReference } from '../../core/corePhotos';
import { nextTake, photoFiles, takeWords, type Take } from '../../core/pictureRefs';
import { splitStoreId } from '../../core/coreGroups';
import type { SlotPending } from './CorePictureRefs';
import { useTakeJudgement, useTakes } from '../../core/useCoreTakes';
import { formatNumber, quoteText, unquoteText, type Kind } from '../../core/protocol';
import { kindAllowed } from '../../core/studio';

const textOf = (value: unknown) => (typeof value === 'string' ? value : '');
const numberOf = (value: unknown, otherwise: number) => (typeof value === 'number' && Number.isFinite(value) ? value : otherwise);

/** The exact size set beside the shape, `[width, height]`, 0 where none is. */
export function exactSize(generator: Generator, data: Record<string, unknown>): [number, number] {
    return generator.exact ? [numberOf(data[generator.exact.width.name], 0), numberOf(data[generator.exact.height.name], 0)] : [0, 0];
}

/**
 * The shape the node's inputs hold now, or none: an exact size set beside the
 * shape wins over it, as the kind makes it, and is a shape only when it has
 * that shape's sides (an older patch's `width` alone is none of them).
 */
export function heldShape(generator: Generator, data: Record<string, unknown>): Shape | null {
    const [exactWidth, exactHeight] = exactSize(generator, data);
    if (exactWidth > 0 || exactHeight > 0) {
        return exactWidth > 0 && exactHeight > 0 ? SHAPES.find((each) => Math.abs(exactWidth / exactHeight - shapeRatio(each)) < 0.01) ?? null : null;
    }
    if (generator.shape) return shapeOfText(textOf(data[generator.shape.name]) || textOf(generator.shape.default)) ?? 'square';
    if (generator.width && generator.height) {
        return shapeOfSize(numberOf(data[generator.width.name], Number(generator.width.default) || 1), numberOf(data[generator.height.name], Number(generator.height.default) || 1));
    }
    return 'square';
}

/** The inputs a shape sets, as constants written in a patch. */
export function shapeSets(generator: Generator, shape: Shape): Record<string, string> {
    if (generator.shape) {
        // A shape chosen on the card is made: an exact size goes back to 0 (only what changes is sent).
        const exact = generator.exact ? { [generator.exact.width.name]: '0', [generator.exact.height.name]: '0' } : {};
        return { [generator.shape.name]: quoteText(shape), ...exact };
    }
    const size = shapeSize(generator, shape);
    return size && generator.width && generator.height
        ? { [generator.width.name]: formatNumber(size.width), [generator.height.name]: formatNumber(size.height) }
        : {};
}

/** A clock that ticks while `on`, for the seconds in the pill. */
function useTicking(on: boolean, every = 250): number {
    const [now, setNow] = useState(() => performance.now());
    useEffect(() => {
        if (!on) return undefined;
        const timer = setInterval(() => setNow(performance.now()), every);
        return () => clearInterval(timer);
    }, [on, every]);
    return now;
}

/** The picture a running job shows of its work so far: the last one read stays until the next is. */
function usePreview(hash: string | null, side: number): CorePicture | null {
    const session = useCoreRuntime((state) => state.binding?.session ?? null);
    const [shown, setShown] = useState<CorePicture | null>(null);
    useEffect(() => {
        if (!session || !hash) return undefined;
        let live = true;
        void session.request(`pixels ${hash} ${side}`).then((answer) => {
            const line = answer.lines.find((each) => each.head === 'pixels');
            const picture = answer.ok && line ? parsePixels(line.rest) : null;
            if (live && picture && picture !== 'empty') setShown(picture);
        });
        return () => {
            live = false;
        };
    }, [session, hash, side]);
    return hash ? shown : null;
}

/**
 * How long a `pixels` request asked after a change of the job's inputs may
 * wait before the card takes it for a job that holds the engine. Only such a
 * request counts (`corePictureFeed.ts`): a slow poll is never a job.
 */
export const HELD_AFTER_MS = 500;

export interface Failure {
    kind: FailureKind;
    reason: string;
    /** The kind it was about (a swap refused names the kind asked for). */
    about: string;
    /** The person asked for it (Allow), so it is said whatever the words. */
    asked?: boolean;
}

/** No input fed from outside (a card at the top of the patch). */
const NO_OUTSIDE: ReadonlyMap<string, string | null> = new Map();
const NO_DATA: Record<string, unknown> = {};

export interface PictureMakerOptions {
    /** The generator node, or null when there is none yet (`create` makes it). */
    node: GraphNode | null;
    kind: Kind;
    generator: Generator;
    /** Whether the face is on screen: a poll runs only then. */
    visible: boolean;
    /** The longest side of the picture asked for. */
    side?: number;
    /** With no node: make one with these inputs set, resolving to its id (null when refused). */
    create?: (sets: Record<string, string>) => Promise<string | null>;
}

export type PictureStatusWord = 'busy' | 'failed' | 'done' | 'empty';

export function usePictureMaker({ node, kind, generator, visible, side = CARD_SIDE, create }: PictureMakerOptions) {
    const binding = useCoreRuntime((state) => state.binding);
    const nodeId = node?.id ?? null;
    const data = (node?.data as Record<string, unknown> | undefined) ?? NO_DATA;
    const driven = (data[CORE_DRIVEN_KEY] ?? NO_DATA) as Record<string, string>;
    const wordsPort = generator.prompt?.name ?? '';
    const prompt = textOf(data[wordsPort]);
    const promptFrom = driven[wordsPort];
    const wired = Object.keys(driven).length > 0;
    const { state, feed } = useCorePicture(nodeId && generator.holds === 'picture' ? `${nodeId}.${generator.made.name}` : null, {
        side,
        node: nodeId ?? undefined,
        job: generator.job,
        // A job's picture changes only with its inputs: ops say so. One whose inputs come from wires may change with no op.
        poll: generator.job && !wired ? 0 : 1000,
        visible,
    });
    const busyOut = useCoreValue(generator.job && nodeId ? `${nodeId}.busy` : null);
    const { live, job, jobs } = useCoreJob(generator.job ? nodeId : null);
    // A wired prompt: the field shows the words the wire brings (quoted, as a patch writes a text).
    const wiredValue = useCoreValue(promptFrom ?? null);
    const wiredWords = wiredValue === undefined ? '' : unquoteText(wiredValue);
    const saidValue = useCoreValue(generator.said && nodeId ? `${nodeId}.${generator.said.name}` : null);
    // A text output's value comes quoted, as a patch writes it.
    const said = saidValue === undefined ? undefined : unquoteText(saidValue);

    // ---- the words
    const [draft, setDraft] = useState(prompt);
    const [held, setHeld] = useState(prompt);
    if (held !== prompt) {
        // What the engine holds changed (an undo, another client): the field follows.
        setHeld(prompt);
        setDraft(prompt);
    }
    const field = useRef<HTMLTextAreaElement>(null);
    useLayoutEffect(() => {
        const element = field.current;
        if (!element) return;
        // The field grows with its words, to a few lines (the CSS caps it).
        element.style.height = 'auto';
        element.style.height = `${element.scrollHeight}px`;
    }, [draft, wiredWords, promptFrom]);
    // A card just made from a dropped workflow takes the keys, once it is drawn.
    useEffect(() => {
        if (nodeId && field.current && takePromptFocus(nodeId)) field.current.focus();
    });

    // ---- shape: chosen here, set with the words on Make
    const engineShape = heldShape(generator, data);
    const [chosenShape, setChosenShape] = useState<Shape | null>(null);
    // An exact size set makes a shape chosen here an edit, even the shape its sides already have: Make sets it back to 0.
    const exactSet = exactSize(generator, data).some((side) => side > 0);
    const shape = chosenShape ?? engineShape;
    // No shapes for a workflow of the person's own that takes no size: they would change nothing.
    const canShape = takesShape(kind, generator, data);

    // ---- allowed: a worker kind runs once the person allowed it
    const engine = useCoreRuntime((s) => s.engine);
    // The kinds read again (the engine said `allowed <kind>`) say so at once: a face whose node did not change is not drawn again by itself.
    const session = binding?.session;
    const subscribeKinds = useCallback((changed: () => void) => session?.on('kinds', changed) ?? (() => {}), [session]);
    const listedAllowed = useSyncExternalStore(subscribeKinds, () => session?.kinds.get(kind.id)?.allowed);
    const notAllowed = !kindAllowed(kind) && listedAllowed !== true;
    const allowFromApp = notAllowed ? allowWorkerFromApp() : null;
    // Outside the desktop app: the command that allows it, to copy.
    const grantLine = notAllowed && !allowFromApp ? grantCommand('', kind.id, engine?.patch) : null;
    const [allowing, setAllowing] = useState(false);
    /**
     * The Allow pressed with words typed, bound to what it was pressed for:
     * the generator (kind and node: for a new generator in Studio, the kind
     * picked) and the words. Only this face's own dialog answering yes arms
     * it (`said`); another generator chosen, or other words, drops it, and a
     * kind allowed from elsewhere (a terminal, another window) never presses.
     */
    const deferred = useRef<{ kind: string; node: string | null; words: string; said: boolean } | null>(null);
    /** Counts the yeses this face's dialog said, so the press below looks again. */
    const [yeses, setYeses] = useState(0);
    /** What that press is, when the face presses its own way (Studio's row of takes); else Make. */
    const afterAllowRef = useRef<(() => void) | null>(null);
    /** Name the press a yes to Allow makes, for a face that presses its own way (Studio's row of takes). */
    const pressAfterAllow = useCallback((press: (() => void) | null) => {
        afterAllowRef.current = press;
    }, []);

    // ---- running and failing
    const [making, setMaking] = useState<number | null>(null);
    const [failure, setFailure] = useState<Failure | null>(null);
    useEffect(() => (nodeId ? claimFailures(nodeId) : undefined), [nodeId]);
    useEffect(() => {
        if (!binding || !nodeId) return undefined;
        return binding.onNotice((notice) => {
            if (notice.level === 'failed' && failureOf(notice.text, nodeId)) {
                const reason = failureReason(notice.text);
                setFailure({ kind: failureKind(reason), reason, about: kind.id });
            }
        });
    }, [binding, nodeId, kind.id]);
    // A new picture ends a failure, on an engine that says no job news. One that
    // says its jobs ends it when the next job begins (below): a picture read late,
    // made by the job before the one that failed, must not take the failure away.
    const [seenVersion, setSeenVersion] = useState(state.version);
    if (seenVersion !== state.version) {
        setSeenVersion(state.version);
        if (failure && live !== true) setFailure(null);
    }

    // A job that begins ends a failure: the person allowed it, or asked again.
    const [seenJob, setSeenJob] = useState(job);
    if (seenJob !== job) {
        setSeenJob(job);
        if (job && failure) setFailure(null);
    }

    // An engine that says its jobs is believed: its news, not a watched `busy`
    // a report behind, nor slow answers, which only an older engine's are read as a job.
    const waiting = live === true ? null : state.waitingSince;
    const busyWatched = live !== true && Number(busyOut) >= 0.5;
    const tick = useTicking(making !== null || waiting !== null || job !== null || busyWatched);
    const engineHeld = waiting !== null && tick - waiting > HELD_AFTER_MS;
    const busy = making !== null || engineHeld || job !== null || busyWatched;
    const queued = job?.phase === 'waiting';
    const since = job?.since ?? making ?? waiting ?? tick;
    const elapsed = formatSeconds(Math.max(0, Math.floor((tick - since) / 1000)));
    // Stop, where the engine can: a job it says runs, or waits its turn.
    const canStop = live === true && job !== null && jobs !== null;
    const stop = () => {
        if (!canStop || !nodeId) return;
        void jobs.cancel(nodeId);
    };

    /**
     * Run an edit with the face "making" until the picture it asked for is
     * there. Resolves as soon as the engine took the edit (or refused it):
     * the picture is waited for after, so a row of takes hears its node at once.
     */
    // This face's own edit and press, until the engine answered them: nothing more is asked meanwhile.
    const asking = useRef(false);
    const [answering, setAnswering] = useState(false);
    const run = useCallback(<T,>(edit: () => Promise<T>): Promise<T> => {
        setFailure(null);
        setMaking(performance.now());
        asking.current = true;
        setAnswering(true);
        return new Promise<T>((answered, failed) => {
            void (async () => {
                try {
                    const done = await edit().finally(() => {
                        asking.current = false;
                        setAnswering(false);
                    });
                    answered(done);
                    if (done) await feed?.settle();
                } catch (error) {
                    failed(error);
                } finally {
                    setMaking(null);
                }
            })();
        });
    }, [feed]);

    // ---- takes
    const { takes, here, more } = useTakes(nodeId);

    /** Move `take` (or `seed`) on to the next one no take of this node has used yet: an edit, no press. */
    const bumpTake = (label = 'Another take'): Promise<boolean> => {
        const again = generator.again;
        if (!binding || !nodeId) return Promise.resolve(false);
        if (!again) return Promise.resolve(true);
        const now = numberOf(data[again.name], Number(again.default) || 0);
        return binding.setInput(nodeId, again.name, formatNumber(nextTake(now, takes, again)), label);
    };
    /**
     * Press a node (`make <node>`), right behind the edits before it. With
     * `afterEdit`, `make <node> if-ok`: nothing is made when the edit it
     * follows was refused or could not be sent. Null on an engine that runs no
     * jobs beside the patch.
     */
    const press = (at: string, afterEdit = false) => (binding && jobs && live === true ? jobs.make(at, () => binding.press(at, afterEdit)) : null);
    /** Whether something kept answered a press at `at` itself (`kept`, or `done`): no job runs there, so no end of one will be heard. */
    const answeredAt = (pressed: { reached: readonly Reached[] } | null, at: string): boolean => {
        const mine = pressed?.reached.find((each) => each.node === at)?.outcome;
        return mine === 'kept' || mine === 'done';
    };
    /**
     * Another take with the same words: `take` moved on, then pressed (a
     * worker's job runs only when pressed). Resolves to whether a job was
     * asked for (`'answered'` when something kept answered at once, no job).
     */
    const another = async (label = 'Another take'): Promise<boolean | 'answered'> => {
        if (!binding || !nodeId || !generator.again || notAllowed) return false;
        const edited = bumpTake(label);
        // `if-ok`: when the engine refused the new take, the take before it is not pressed.
        const pressed = press(nodeId, true);
        if (!pressed) return edited;
        const [answer, ok] = await Promise.all([pressed, edited]);
        if (!ok || answer.outcome === 'refused' || answer.outcome === 'gone' || answer.outcome === 'stopped') return false;
        return answeredAt(answer, nodeId) ? 'answered' : true;
    };

    // A wire gives the words; else what is typed. With none, Make has nothing to make.
    const words = promptFrom ? prompt : draft.replace(/\s+$/, '');
    const hasWords = generator.wordless || Boolean(promptFrom) || words.trim() !== '';
    /**
     * Make: set the words (and the shape chosen) as one step, then press
     * (`make <node>`): a worker's job runs only when pressed, here and
     * downstream. When the picture is for these inputs already, another take,
     * pressed. While a job runs, Make with changed words is a new press, which
     * replaces it (the latest confirm wins); with the same words it asks
     * nothing. An engine from before presses runs a job when its inputs
     * change, so there Make only edits. Resolves to the node the job runs on
     * and whether something kept answered the press at once (no job: a row of
     * takes counts it done), or null when nothing was asked.
     */
    /** Of `sets`, what changes what `held` holds (a number input at its kind's default when not held). */
    const changes = (held: Record<string, unknown>, sets: Record<string, string>): Record<string, string> => Object.fromEntries(Object.entries(sets).filter(([port, value]) => {
        const now = held[port];
        return typeof now === 'number' ? formatNumber(now) !== value : now === undefined ? value !== formatNumber(Number(kind.in.find((p) => p.name === port)?.default)) : true;
    }));

    const make = (): Promise<Asked | null> => {
        // Not allowed yet: nothing is pressed (Allow is in Make's place).
        if (!binding || notAllowed) return Promise.resolve(null);
        if (!hasWords) {
            field.current?.focus();
            return Promise.resolve(null);
        }
        if (!nodeId) {
            if (busy || !create) return Promise.resolve(null);
            // A new node has no exact size: the 0s that set one back are not written in.
            const exact = new Set(generator.exact ? [generator.exact.width.name, generator.exact.height.name] : []);
            const shaped = shape ? Object.entries(shapeSets(generator, shape)).filter(([port]) => !exact.has(port)) : [];
            const sets = { ...Object.fromEntries(shaped), [wordsPort]: quoteText(words) };
            setChosenShape(null);
            return run(async () => {
                const made = await create(sets);
                if (!made) return null;
                // A new node waits for a press like any other.
                const pressed = jobs && jobs.live === true ? await jobs.make(made, () => binding.press(made)) : null;
                return { node: made, answered: answeredAt(pressed, made) };
            });
        }
        // Only what changes is sent: each op is a change of the job's inputs
        // (square to wide on a width-and-height kind is one op, not two).
        const sets: Record<string, string> = chosenShape && (chosenShape !== engineShape || exactSet) ? changes(data, shapeSets(generator, chosenShape)) : {};
        const [first, ...rest] = Object.entries(sets);
        const edit = !promptFrom && words !== prompt
            ? () => binding.setInput(nodeId, wordsPort, quoteText(words), 'Make picture', sets)
            : first ? () => binding.setInput(nodeId, first[0], first[1], 'Make picture', Object.fromEntries(rest)) : null;
        // Running: only a change is pressed again (it replaces the job); the same words ask nothing more,
        // and nothing is asked while this face's own edit and press are still being answered.
        if (busy && (asking.current || !(edit && live === true && jobs))) return Promise.resolve(null);
        setChosenShape(null);
        return run(async () => {
            const asked = (pressed: { outcome: MakeOutcome; reached: readonly Reached[] } | null): Asked | null =>
                pressed?.outcome === 'refused' || pressed?.outcome === 'gone' ? null : { node: nodeId, answered: answeredAt(pressed, nodeId) };
            if (live !== true || !jobs) return (edit ? await edit() : await bumpTake()) ? asked(null) : null;
            // The edit and one press go out together (the press right behind the edit).
            const editing = edit ? edit() : Promise.resolve(true);
            // `if-ok`: the engine makes nothing when it refused the edit, so the inputs before it are never pressed.
            const pressed = await jobs.make(nodeId, () => binding.press(nodeId, edit !== null));
            const edited = await editing;
            // An engine from before presses ran the job when its inputs changed.
            const unknown = pressed.outcome === 'refused' && pressed.answer.reasons.some((why) => why.startsWith("unknown request 'make'"));
            if (unknown) return (edit ? edited : await bumpTake()) ? asked(null) : null;
            if (!edited) return null;
            // Something downstream began: the press was for it, not for another take here.
            const elsewhere = pressed.reached.some((each) => each.node !== nodeId && each.outcome !== 'done' && each.outcome !== 'running');
            if (edit || pressed.outcome !== 'done' || elsewhere) return asked(pressed);
            // The picture is for these inputs already: another take, pressed.
            if (!(await bumpTake())) return null;
            const again = await jobs.make(nodeId, () => binding.press(nodeId, Boolean(generator.again)));
            return asked(again);
        });
    };

    /**
     * Allow, in the desktop app: the app asks the person in the system's own
     * dialog. With words typed, the yes to that dialog is the press too: once
     * the kinds say allowed, the picture is made with those words, for this
     * generator, with no second press. A refusal says why where failures are
     * said; "Not now" says nothing.
     */
    const allow = () => {
        const patch = engine?.patch;
        if (!allowFromApp || allowing || !patch) return;
        setAllowing(true);
        setFailure(null);
        const asked = hasWords ? { kind: kind.id, node: nodeId, words, said: false } : null;
        deferred.current = asked;
        const about = kind.id;
        void allowFromApp(about, patch)
            .then(
                (said) => {
                    // Only this dialog's yes, for the press it was asked with and still holds.
                    if (said === 'yes' && asked && deferred.current === asked) {
                        asked.said = true;
                        setYeses((n) => n + 1);
                    } else if (deferred.current === asked) {
                        deferred.current = null;
                    }
                },
                (error: unknown) => {
                    if (deferred.current === asked) deferred.current = null;
                    const reason = error instanceof Error ? error.message : String(error);
                    setFailure({ kind: failureKind(reason), reason, about, asked: true });
                },
            )
            .finally(() => setAllowing(false));
    };
    // Allowed now, and this face's dialog said yes: the press that asked for it makes, once.
    // Another generator or other words meanwhile drop it.
    useEffect(() => {
        const asked = deferred.current;
        if (!asked) return;
        if (asked.kind !== kind.id || asked.node !== nodeId || asked.words !== words) {
            deferred.current = null;
            return;
        }
        if (!asked.said || notAllowed) return;
        deferred.current = null;
        if (afterAllowRef.current) afterAllowRef.current();
        else void make();
        // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when the yes and the allowed kind are both here
    }, [yeses, notAllowed, kind.id, nodeId, words]);

    const kinds = useCoreRuntime((s) => s.binding?.session.kinds);
    const generators = useMemo(() => generatorKinds(kinds?.values() ?? []), [kinds]);
    const swap = (to: string) => {
        if (!binding || !nodeId) return;
        void run(async () => {
            const release = claimSwap(nodeId);
            const result = await binding.swapKind(nodeId, to, 'Change generator').finally(release);
            if (!result.ok && !result.gone) {
                const reason = result.reasons.join('; ') || `the engine refused ${to}`;
                setFailure({ kind: failureKind(reason), reason, about: to });
            }
            return result.ok;
        });
    };

    const onKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
        // Typing is not playing: keys stay in the field.
        event.stopPropagation();
        if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            // Not allowed yet: Enter is Allow, as it is Make once allowed.
            if (notAllowed) allow();
            else void make();
        } else if (event.key === 'Escape') {
            setDraft(prompt);
            event.currentTarget.blur();
        }
    };

    // The work so far, where the worker shows it: over the last picture until the new one is there.
    const preview = usePreview(job?.preview ?? null, side);
    const picture: CorePicture | null = (busy && preview) || state.picture;
    const ratio = picture ? picture.width / picture.height : shapeRatio(shape ?? 'square');
    // A generator with no words was asked for nothing: what it says then (a
    // fresh node's job runs with an empty prompt) is not a failure to show.
    // A swap the engine refused is, whatever the words, and so is an Allow that failed.
    const shownFailure = failure && (failure.asked || generator.wordless || prompt.trim() || promptFrom || failure.about !== kind.id) ? failure : null;
    const status: PictureStatusWord = busy ? 'busy' : shownFailure ? 'failed' : picture ? 'done' : 'empty';
    const showSaid = said && said.trim() ? said : null;
    const makeReady = Boolean(binding) && !busy && hasWords;
    // What Make would send now: words or a shape not in the patch yet. Only such a press replaces a running job.
    const changed = (!promptFrom && words !== prompt) || (chosenShape !== null && (chosenShape !== engineShape || exactSet));
    // Whether a press may replace what runs now: a job the engine says runs, none of this face's own asks in flight.
    const canReplace = changed && live === true && Boolean(jobs) && job !== null && !answering;
    // Behind: its inputs changed and nothing kept answers them. The last picture stays, quietly dimmed, until it is made.
    const behind = live === true && !busy && Boolean(nodeId && jobs?.waitsForPress(nodeId));
    // Live: the engine makes it by itself once its inputs stay still a moment. This machine's own choice.
    const latched = live === true && Boolean(nodeId && jobs?.isLive(nodeId));
    // The last Live change could not be written down: it holds for this run only.
    const liveUnkept = live === true && Boolean(nodeId && jobs?.liveUnkept(nodeId));
    const canLatch = live === true && Boolean(jobs) && Boolean(nodeId) && generator.job && Boolean(kind.worker);
    const toggleLive = () => {
        if (!jobs || !nodeId) return;
        void jobs.setLive(nodeId, !latched);
    };

    // ---- references: dropped, pasted or chosen photos, and slots taken away
    const [pending, setPending] = useState<SlotPending>(null);
    const [over, setOver] = useState(false);
    const picker = useRef<HTMLInputElement>(null);
    const takesRefs = generator.images.length > 0;
    // Inside a group: the picture inputs its ports feed, with what feeds each one level up.
    const outside = useMemo(() => {
        if (!nodeId) return NO_OUTSIDE;
        const { holder, local } = splitStoreId(nodeId);
        return binding && holder ? fedFromOutside(binding.session, holder, local, generator) : NO_OUTSIDE;
        // eslint-disable-next-line react-hooks/exhaustive-deps -- `driven` changes with the wires around the card
    }, [binding, nodeId, generator, driven]);
    // How many photos the card can take now: one a free picture input.
    const freeSlots = generator.images.filter((port) => !driven[port.name] && !outside.has(port.name)).length;
    /** The node to wire a reference into: this one, or one made now (with nothing set, so nothing runs that was not asked for). */
    const target = async (): Promise<string | null> => (nodeId ?? (create ? create({}) : null));
    const addFiles = (files: File[]) => {
        const taken = files.slice(0, freeSlots);
        if (!binding || !takesRefs || !taken.length) return;
        void (async () => {
            let into = nodeId;
            if (!into) {
                setPending({ state: 'reading' });
                into = await target().catch(() => null);
                if (!into) {
                    setPending({ state: 'failed', why: 'no generator to add it to' });
                    return;
                }
            }
            for (const file of taken) {
                setPending({ state: 'reading' });
                // A flow that throws (no hashing on the page, the engine gone) is a photo not taken, not one read for ever.
                const outcome = await addReference(binding, into, generator, file).catch(() => ({ ok: false as const, why: 'the photo could not be sent' }));
                setPending(outcome.ok ? null : { state: 'failed', why: outcome.why });
                if (!outcome.ok) break;
            }
        })();
    };
    const remove = (port: string) => {
        if (!binding || !nodeId) return;
        setPending(null);
        void removeReference(binding, nodeId, port);
    };
    /** Whether a drag carries what the slots take: photos, a slot of another Picture, a take. */
    const carries = (types: readonly string[]) => takesRefs && freeSlots > 0 && (types.includes('Files') || types.includes(SLOT_DRAG_TYPE) || types.includes(TAKE_DRAG_TYPE));
    const drop = (event: DragEvent) => {
        if (!binding || !carries(event.dataTransfer.types)) return;
        event.preventDefault();
        event.stopPropagation();
        setOver(false);
        const slot = event.dataTransfer.getData(SLOT_DRAG_TYPE);
        const take = event.dataTransfer.getData(TAKE_DRAG_TYPE);
        if (slot) {
            const { from, node: other } = JSON.parse(slot) as { from: string; node: string };
            // Another Picture at the same level: its reference, wired here too.
            if (nodeId && other !== nodeId && splitStoreId(other).holder === splitStoreId(nodeId).holder) void wireReference(binding, nodeId, generator, from);
        } else if (take) {
            const { picture: hash } = JSON.parse(take) as { picture: string };
            setPending({ state: 'reading' });
            const kept = nodeId ? takeToReference(binding, nodeId, generator, hash) : target().then((into) => (into ? takeToReference(binding, into, generator, hash) : false));
            void kept.then(
                (made) => setPending(made ? null : { state: 'failed', why: 'the take could not be kept' }),
                () => setPending({ state: 'failed', why: 'the take could not be kept' }),
            );
        } else {
            addFiles(photoFiles(event.dataTransfer.files));
        }
    };
    const dragOver = (event: DragEvent) => {
        if (!carries(event.dataTransfer.types)) return;
        event.preventDefault();
        event.stopPropagation();
        event.dataTransfer.dropEffect = event.dataTransfer.types.includes(SLOT_DRAG_TYPE) ? 'link' : 'copy';
        if (!over) setOver(true);
    };
    const dragLeave = (event: DragEvent) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false);
    };
    const paste = (event: ClipboardEvent) => {
        const files = photoFiles(event.clipboardData?.files);
        if (!takesRefs || !files.length) return;
        // In the field, words that come with a picture (a copy from an office program) are the field's.
        if (event.target === field.current && event.clipboardData?.getData?.('text/plain')?.trim()) return;
        if (!freeSlots) return;
        event.preventDefault();
        event.stopPropagation();
        addFiles(files);
    };
    const choosePhoto = () => {
        setPending(null);
        picker.current?.click();
    };

    // Whether each take comes back for free, judged again whenever what it depends on changes.
    const judged = useTakeJudgement(nodeId, kind, takes, here);
    // Takes that started a job after all when gone back to (stopped at once, the step undone): dimmed from then on.
    const [costly, setCostly] = useState<ReadonlySet<string>>(() => new Set());
    const back = (take: Take) => {
        if (!binding || !nodeId) return;
        void goBackToTake(binding, nodeId, kind, take, here, () => setCostly((was) => new Set(was).add(take.key))).then((outcome) => {
            if (outcome !== 'changed' && outcome !== 'same') return;
            // The field shows the take's words once the patch holds them: a refused edit leaves what was typed.
            if (!promptFrom) setDraft(takeWords(take, wordsPort));
            setChosenShape(null);
            if (outcome === 'changed') void feed?.settle();
        });
    };

    return {
        binding, nodeId, data, driven, prompt, promptFrom, wiredWords,
        // the words
        draft, setDraft, field, onKey, hasWords, makeReady, changed, canReplace,
        // allowed
        notAllowed, allow: allowFromApp ? allow : null, allowing, grantLine, pressAfterAllow,
        // the shape
        shape, engineShape, canShape, chooseShape: (next: Shape) => setChosenShape(next === engineShape && !exactSet ? null : next),
        // running
        picture, preview: busy ? preview : null, ratio, status, busy, queued, job, live, elapsed, canStop, stop, make, another, showSaid, shownFailure,
        // pressed and live
        behind, latched, liveUnkept, canLatch, toggleLive,
        // generators
        generators, swap,
        // references
        takesRefs, outside, freeSlots, pending, over, picker, addFiles, remove, drop, dragOver, dragLeave, paste, choosePhoto,
        // takes
        takes, here, more, judged, costly, back,
    };
}

export type PictureMaker = ReturnType<typeof usePictureMaker>;
