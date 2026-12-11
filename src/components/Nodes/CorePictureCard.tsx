/**
 * The Picture card: the face of every generator kind (any kind with a text
 * input `prompt` and a picture output `picture`, `corePictures.ts`).
 *
 * - The picture fills the card and keeps its shape; `said` is its hover hint.
 *   Empty, the frame shows a glyph.
 * - One field for the words and Make. Typing runs nothing; Enter or Make sets
 *   `prompt` (and the shape chosen, in the same step of undo), then presses
 *   (`make <node>`): a worker's job runs only when pressed, and an undo or a
 *   change upstream runs nothing (a kept picture still answers at once). The
 *   edit and the press go out together (the binding's `press`, right behind
 *   the edit), and the press flows on to every generator downstream. When the
 *   picture is for these inputs already (and nothing downstream began), Make
 *   bumps `take` (or `seed`) and presses again, for another take. An engine
 *   from before presses runs a job when its inputs change, so there Make only
 *   edits. Shift+Enter is a new line. Waiting for a press is a resting state:
 *   the last picture stays, slightly dimmed (no text, no mark), Make is the
 *   ready control, and the takes strip rings no take while the inputs are not
 *   those of a take.
 * - Live: a small latch at Make's end (`live <node> on|off`, this machine's
 *   own choice). Latched, its tint says so, and the engine makes a new picture
 *   by itself once the inputs stay still a moment.
 * - While the job runs: a soft wash over the picture and one pill with the
 *   worker's word (`asking`, `making`) beside the seconds, or "Queued" while
 *   it waits for its kind's worker. An engine that runs jobs beside the patch
 *   says all of it in its `job` news (`coreJobs.ts`), and Make becomes Stop
 *   (`cancel <node>`): the last picture stays. An older engine answers
 *   nothing while a job runs and says no news: there "running" is from Make
 *   until the picture comes back, or a `pixels` request that waits
 *   (`corePictureFeed.ts`), with the job's `busy` output watched too, and
 *   there is no Stop.
 * - A failure keeps the last picture and shows a pill of two or three words,
 *   the engine's reason on hover. "Not allowed yet" opens the `oj grant`
 *   command with Copy (Allow in the app is `allowWorkerFromApp`, a later step).
 * - Shape is three icons; the generator mark in the corner lists the other
 *   generators and swaps the node's kind in place (`kind <id> <kind>`). Where
 *   the kind sends the words and whether it uses a plan is in its hover only.
 * - Everything else the kind takes is under More.
 * - References (`image` .. `image4`): a row of small slots above the words,
 *   each the socket of one input (`CorePictureRefs.tsx`). A photo dropped
 *   anywhere on the card, pasted while it has focus, or chosen with the plus
 *   becomes a Photo node to the left of the card, wired in (`corePhotos.ts`).
 * - Takes: under the picture, what the node made before, from the second
 *   on. One goes back for free, words and all; one dragged out starts anew.
 */

import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react';
import { Button, Hint, IconButton, IconCheck, Menu, MenuItem, StatusPill } from '@openjammer/oj-ui';
import type { GraphNode } from '../../engine/types';
import type { PluginManifest } from '../../engine/manifest';
import { useCoreRuntime } from '../../core/coreRuntime';
import { useCoreValue } from '../../core/useCoreValue';
import { useCoreJob, useCorePicture, useOnScreen } from '../../core/useCorePicture';
import {
    allowWorkerFromApp,
    CARD_SIDE,
    claimFailures,
    claimSwap,
    FAILURE_WORDS,
    failureKind,
    failureOf,
    failureReason,
    familyOf,
    formatSeconds,
    generatorKinds,
    grantCommand,
    moreInputs,
    outsideOf,
    SHAPES,
    shapeOfSize,
    shapeOfText,
    shapeRatio,
    shapeSize,
    type FailureKind,
    type FamilyGlyph,
    type Generator,
    type Shape,
} from '../../core/corePictures';
import { CORE_DRIVEN_KEY, isTextInput } from '../../core/projection';
import { addReference, fedFromOutside, goBackToTake, removeReference, SLOT_DRAG_TYPE, TAKE_DRAG_TYPE, takeToReference, wireReference } from '../../core/corePhotos';
import { photoFiles, takeWords, type Take } from '../../core/pictureRefs';
import { splitStoreId } from '../../core/coreGroups';
import { ReferenceSlots, TakesStrip, type SlotPending, type SocketProps } from './CorePictureRefs';
import { useTakeJudgement, useTakes } from '../../core/useCoreTakes';
import { formatNumber, quoteText, unquoteText, type Kind } from '../../core/protocol';
import { HINTS, PICTURE_INPUT_HINTS } from '../../hints';
import { AutoParamPanel } from '../params/AutoParamPanel';
import { CopyButton } from '../Collab/CopyButton';
import { EmptyCue } from './EmptyCue';
import { TextRow } from './CoreFace';
import { PictureCanvas } from './CorePicture';
import './CorePictureCard.css';

// ---- glyphs -----------------------------------------------------------------------

const svg = (children: ReactNode, size = 14) => <svg viewBox="0 0 16 16" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">{children}</svg>;

const FAMILY_GLYPHS: Readonly<Record<FamilyGlyph, ReactNode>> = {
    chat: svg(<path d="M3 3.5h10a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H8l-3 2.5v-2.5H3a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1z" />),
    spark: svg(<path d="M8 1.8c.5 3.4 2.4 5.6 6.2 6.2-3.8.6-5.7 2.8-6.2 6.2-.5-3.4-2.4-5.6-6.2-6.2 3.8-.6 5.7-2.8 6.2-6.2z" />),
    graph: svg(<><rect x="1.8" y="2.5" width="4.4" height="3.6" rx="1" /><rect x="9.8" y="9.9" width="4.4" height="3.6" rx="1" /><path d="M6.2 4.3h2.3a1.3 1.3 0 0 1 1.3 1.3v4.3" /></>),
    cloud: svg(<path d="M4.6 12.5h7a2.9 2.9 0 0 0 .3-5.8 4 4 0 0 0-7.6-.9A3.4 3.4 0 0 0 4.6 12.5z" />),
    frame: svg(<><rect x="2" y="3" width="12" height="10" rx="1.5" /><path d="M2.5 11.5l3.5-3.5 3 3 2-2 2.5 2.5" /></>),
};

const SHAPE_GLYPHS: Readonly<Record<Shape, ReactNode>> = {
    square: svg(<rect x="3.5" y="3.5" width="9" height="9" rx="1.2" />),
    wide: svg(<rect x="1.8" y="4.5" width="12.4" height="7" rx="1.2" />),
    tall: svg(<rect x="4.5" y="1.8" width="7" height="12.4" rx="1.2" />),
};

const SHAPE_HINTS = { square: HINTS.pictureSquare, wide: HINTS.pictureWide, tall: HINTS.pictureTall } as const;

/** Stop: a filled square, the one glyph every player knows. */
const STOP_GLYPH = <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true" focusable="false"><rect x="3" y="3" width="10" height="10" rx="1.5" fill="currentColor" /></svg>;

/** Live: a small bolt, the generator answering as fast as the hands move. */
/** A wire brings the words: two links of a chain. */
const LINK_GLYPH = svg(<><path d="M6.6 9.4l2.8-2.8" /><path d="M7.3 4.6l1-1a2.6 2.6 0 013.7 3.7l-1 1" /><path d="M8.7 11.4l-1 1a2.6 2.6 0 01-3.7-3.7l1-1" /></>, 12);
const LIVE_GLYPH = svg(<path d="M9 1.8L3.8 9h3.8l-.8 5.2L12.2 7H8.4L9 1.8z" />, 12);

const MORE_GLYPH = svg(<><path d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11" /><path d="M5.5 3v3M10.5 6.5v3M7 10v3" /></>);

/** The empty frame's glyph: a small picture, a frame with a sun and a hill line, stroke only. */
const EMPTY_GLYPH = <svg className="core-picture-card__empty-glyph" viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false" data-picture-empty-glyph>
    <rect x="3" y="4.5" width="18" height="15" rx="2.5" />
    <circle cx="15.5" cy="9.5" r="1.8" />
    <path d="M3.5 17l5-5.2 4 4 2.4-2.3 5.6 5.3" />
</svg>;

// ---- reading the node ---------------------------------------------------------------

const textOf = (value: unknown) => (typeof value === 'string' ? value : '');
const numberOf = (value: unknown, otherwise: number) => (typeof value === 'number' && Number.isFinite(value) ? value : otherwise);

/** The exact size set beside the shape, `[width, height]`, 0 where none is. */
function exactSize(generator: Generator, data: Record<string, unknown>): [number, number] {
    return generator.exact ? [numberOf(data[generator.exact.width.name], 0), numberOf(data[generator.exact.height.name], 0)] : [0, 0];
}

/**
 * The shape the node's inputs hold now, or none: an exact size set beside the
 * shape wins over it, as the kind makes it, and is a shape only when it has
 * that shape's sides (an older patch's `width` alone is none of them).
 */
function heldShape(generator: Generator, data: Record<string, unknown>): Shape | null {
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
function shapeSets(generator: Generator, shape: Shape): Record<string, string> {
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

/**
 * How long a `pixels` request asked after a change of the job's inputs may
 * wait before the card takes it for a job that holds the engine. Only such a
 * request counts (`corePictureFeed.ts`): a slow poll is never a job.
 */
export const HELD_AFTER_MS = 500;

interface Failure {
    kind: FailureKind;
    reason: string;
    /** The kind it was about (a swap refused names the kind asked for). */
    about: string;
}

// ---- parts -----------------------------------------------------------------------------

/** The pill a failure shows; "Not allowed yet" opens the command to allow it. */
function FailurePill({ failure, nodeId }: { failure: Failure; nodeId: string }) {
    const engine = useCoreRuntime((state) => state.engine);
    const [open, setOpen] = useState(false);
    const box = useRef<HTMLDivElement>(null);
    const words = FAILURE_WORDS[failure.kind];
    const command = failure.kind === 'grant' ? grantCommand(failure.reason, failure.about, engine?.patch) : null;
    const allow = failure.kind === 'grant' ? allowWorkerFromApp() : null;
    // The engine's reason names the command; one with the patch added is said after it.
    const hint = command && !failure.reason.includes(command) ? `${failure.reason} ${command}` : failure.reason;
    useEffect(() => {
        if (!open) return undefined;
        const away = (event: PointerEvent) => {
            if (!box.current?.contains(event.target as Node)) setOpen(false);
        };
        document.addEventListener('pointerdown', away, true);
        return () => document.removeEventListener('pointerdown', away, true);
    }, [open]);
    if (!command) {
        return <StatusPill status="bad" hint={hint} className="core-picture-card__pill" data-picture-failure={failure.kind} tabIndex={0} aria-label={`${nodeId}: ${words}`}>{words}</StatusPill>;
    }
    return <div ref={box} className="core-picture-card__grant" onKeyDown={(event) => {
        if (event.key === 'Escape' && open) {
            event.stopPropagation();
            setOpen(false);
            box.current?.querySelector<HTMLButtonElement>('button')?.focus();
        }
    }}>
        <Hint hint={hint} explain={HINTS.pictureGrant.explain}>
            <button
                type="button"
                className="oj-status-pill oj-status-pill--warn core-picture-card__pill core-picture-card__pill--button"
                data-status="warn"
                data-picture-failure={failure.kind}
                aria-expanded={open}
                aria-label={`${nodeId}: ${words}`}
                onClick={() => setOpen((was) => !was)}
            >
                {words}
            </button>
        </Hint>
        {open && <div className="core-picture-card__grant-box" role="group" aria-label="Allow this generator">
            {allow
                ? <Button variant="primary" onClick={() => void allow(failure.about).then((ok) => ok && setOpen(false))}>Allow</Button>
                : <>
                    <code className="core-picture-card__command" data-grant-command>{command}</code>
                    <Hint {...HINTS.pictureCopy}><span className="core-picture-card__copy"><CopyButton text={command} /></span></Hint>
                </>}
        </div>}
    </div>;
}

/** The generator mark: which generator, and the others to choose from. */
function GeneratorMark({ kind, kinds, onChoose }: { kind: Kind; kinds: Kind[]; onChoose: (kind: string) => void }) {
    const [open, setOpen] = useState(false);
    const trigger = useRef<HTMLButtonElement>(null);
    const box = useRef<HTMLDivElement>(null);
    const family = familyOf(kind.id);
    // Where the words go and what a run uses: said here, on hover, and nowhere on the card.
    const outside = outsideOf(kind);
    useEffect(() => {
        if (!open) return undefined;
        const away = (event: PointerEvent) => {
            if (!box.current?.contains(event.target as Node)) setOpen(false);
        };
        document.addEventListener('pointerdown', away, true);
        // The list takes the keyboard: its first row is focused.
        box.current?.querySelector<HTMLElement>('.oj-menu-item')?.focus();
        return () => document.removeEventListener('pointerdown', away, true);
    }, [open]);
    const close = () => {
        setOpen(false);
        trigger.current?.focus();
    };
    return <div ref={box} className="core-picture-card__mark-box" onKeyDown={(event) => event.stopPropagation()}>
        <IconButton
            ref={trigger}
            className="core-picture-card__mark"
            label={`Generator: ${family.name}`}
            hint={{ hint: outside ? `${family.name}. ${outside}` : `${family.name} · ${kind.id}`, explain: outside ? `${outside} ${HINTS.pictureGenerator.explain}` : HINTS.pictureGenerator.explain }}
            data-outside={outside ?? undefined}
            aria-expanded={open}
            aria-haspopup="menu"
            data-generator={kind.id}
            onClick={() => setOpen((was) => !was)}
        >
            {FAMILY_GLYPHS[family.glyph]}
        </IconButton>
        {open && <Menu ariaLabel="Generators" className="core-picture-card__menu" onEscape={close}>
            {kinds.map((other) => {
                const named = familyOf(other.id);
                const current = other.id === kind.id;
                const refused = other.worker !== undefined && other.allowed === false;
                return <MenuItem
                    key={other.id}
                    data-generator-choice={other.id}
                    leadingIcon={FAMILY_GLYPHS[named.glyph]}
                    label={<span className="core-picture-card__choice">
                        <span>{named.name}</span>
                        {current && <IconCheck size={14} aria-label="Chosen" />}
                        {refused && !current && <StatusPill status="idle" className="core-picture-card__choice-pill">Not allowed</StatusPill>}
                    </span>}
                    aria-current={current || undefined}
                    onSelect={() => {
                        close();
                        if (!current) onChoose(other.id);
                    }}
                />;
            })}
        </Menu>}
    </div>;
}

/** A More input's few words (`hints.ts`). */
const hintOf = (name: string) => PICTURE_INPUT_HINTS[name];

/** Under More: everything the kind takes that the card does not draw. */
function MoreSettings({ node, manifest, kind, generator, driven }: { node: GraphNode; manifest: PluginManifest; kind: Kind; generator: Generator; driven: Record<string, string> }) {
    const ports = moreInputs(kind, generator, node.data as Record<string, unknown>).filter((port) => !(port.name in driven));
    const names = new Set(ports.map((port) => port.name));
    const inside = useMemo<PluginManifest>(
        () => ({ ...manifest, params: manifest.params.map((param) => (names.has(param.name) ? param : { ...param, hidden: true })) }),
        // eslint-disable-next-line react-hooks/exhaustive-deps -- the names are the content of `ports`
        [manifest, [...names].join(',')],
    );
    const data = node.data as Record<string, unknown>;
    const texts = ports.filter(isTextInput);
    return <div className="core-picture-card__more-panel" data-picture-more>
        {inside.params.some((param) => !param.hidden) && <AutoParamPanel node={node} manifest={inside} hints={hintOf} rows />}
        {texts.length > 0 && <div className="core-face__rows">
            {texts.map((port) => <TextRow key={port.name} node={node} port={port} value={textOf(data[port.name])} hint={hintOf(port.name)} />)}
        </div>}
    </div>;
}

// ---- the card ---------------------------------------------------------------------------

export const CorePictureCard = memo(function CorePictureCard({ node, kind, generator, manifest, sockets, promptSocket, socket }: {
    node: GraphNode; kind: Kind; generator: Generator; manifest: PluginManifest;
    /** The output sockets (the picture, `said`), drawn on the picture's own row at the frame's right edge. */
    sockets?: ReactNode;
    /** The words' input socket, drawn at the field's left edge, at the field's height. */
    promptSocket?: ReactNode;
    /** What makes a reference slot the socket of its input, for wires (`NodeWrapper`). */
    socket?: SocketProps;
}) {
    const binding = useCoreRuntime((state) => state.binding);
    const root = useRef<HTMLDivElement>(null);
    const onScreen = useOnScreen(root);
    const data = node.data as Record<string, unknown>;
    const driven = (data[CORE_DRIVEN_KEY] ?? {}) as Record<string, string>;
    const prompt = textOf(data[generator.prompt.name]);
    const promptFrom = driven[generator.prompt.name];
    const wired = Object.keys(driven).length > 0;
    const { state, feed } = useCorePicture(`${node.id}.${generator.picture.name}`, {
        side: CARD_SIDE,
        node: node.id,
        job: generator.job,
        // A job's picture changes only with its inputs: ops say so. One whose inputs come from wires may change with no op.
        poll: generator.job && !wired ? 0 : 1000,
        visible: onScreen,
    });
    const busyOut = useCoreValue(generator.job ? `${node.id}.busy` : null);
    const { live, job, jobs } = useCoreJob(generator.job ? node.id : null);
    // A wired prompt: the field shows the words the wire brings (quoted, as a patch writes a text).
    const wiredValue = useCoreValue(promptFrom ?? null);
    const wiredWords = wiredValue === undefined ? '' : unquoteText(wiredValue);
    const saidValue = useCoreValue(generator.said ? `${node.id}.${generator.said.name}` : null);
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

    // ---- shape: chosen here, set with the words on Make
    const engineShape = heldShape(generator, data);
    // An exact size set makes a shape chosen on the card an edit, even the shape its sides already have: Make sets it back to 0.
    const exactSet = exactSize(generator, data).some((side) => side > 0);
    const [chosenShape, setChosenShape] = useState<Shape | null>(null);
    const shape = chosenShape ?? engineShape;
    const canShape = Boolean(generator.shape || (generator.width && generator.height));

    // ---- running and failing
    const [making, setMaking] = useState<number | null>(null);
    const [failure, setFailure] = useState<Failure | null>(null);
    useEffect(() => claimFailures(node.id), [node.id]);
    useEffect(() => {
        if (!binding) return undefined;
        return binding.onNotice((notice) => {
            if (notice.level === 'failed' && failureOf(notice.text, node.id)) {
                const reason = failureReason(notice.text);
                setFailure({ kind: failureKind(reason), reason, about: kind.id });
            }
        });
    }, [binding, node.id, kind.id]);
    // A new picture ends a failure.
    const [seenVersion, setSeenVersion] = useState(state.version);
    if (seenVersion !== state.version) {
        setSeenVersion(state.version);
        if (failure) setFailure(null);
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
        if (!canStop) return;
        void jobs.cancel(node.id);
    };

    const run = useCallback(async (edit: () => Promise<boolean>) => {
        setFailure(null);
        setMaking(performance.now());
        try {
            if (await edit()) await feed?.settle();
        } finally {
            setMaking(null);
        }
    }, [feed]);

    // A wire gives the words; else what is typed. With none, Make has nothing to make.
    const words = promptFrom ? prompt : draft.replace(/\s+$/, '');
    const hasWords = Boolean(promptFrom) || words.trim() !== '';
    const make = () => {
        if (!binding || busy) return;
        if (!hasWords) {
            field.current?.focus();
            return;
        }
        // Only what changes is sent: each op is a change of the job's inputs
        // (square to wide on a width-and-height kind is one op, not two).
        const sets: Record<string, string> = chosenShape && (chosenShape !== engineShape || exactSet)
            ? Object.fromEntries(Object.entries(shapeSets(generator, chosenShape)).filter(([port, value]) => {
                const held = data[port];
                return typeof held === 'number' ? formatNumber(held) !== value : held === undefined ? value !== formatNumber(Number(kind.in.find((p) => p.name === port)?.default)) : true;
            }))
            : {};
        setChosenShape(null);
        const [first, ...rest] = Object.entries(sets);
        const edit = !promptFrom && words !== prompt
            ? () => binding.setInput(node.id, generator.prompt.name, quoteText(words), 'Make picture', sets)
            : first ? () => binding.setInput(node.id, first[0], first[1], 'Make picture', Object.fromEntries(rest)) : null;
        // The same words and shape: the same inputs would answer the kept picture, so ask again.
        const anotherTake = () => {
            const again = generator.again;
            if (!again) return Promise.resolve(true);
            const now = numberOf(data[again.name], Number(again.default) || 0);
            const next = now + 1 > (again.max ?? Infinity) ? (again.min ?? 0) : now + 1;
            return binding.setInput(node.id, again.name, formatNumber(next), 'Another take');
        };
        void run(async () => {
            if (live !== true || !jobs) return edit ? edit() : anotherTake();
            // The edit and one press go out together (the press right behind the edit): a worker's job runs only when pressed,
            // here and downstream of this node.
            const editing = edit ? edit() : Promise.resolve(true);
            // `if-ok`: the engine makes nothing when it refused the edit, so the inputs before it are never pressed.
            const pressed = await jobs.make(node.id, () => binding.press(node.id, edit !== null));
            const edited = await editing;
            // An engine from before presses ran the job when its inputs changed.
            const unknown = pressed.outcome === 'refused' && pressed.answer.reasons.some((why) => why.startsWith("unknown request 'make'"));
            if (unknown) return edit ? edited : anotherTake();
            if (!edited) return false;
            // Something downstream began: the press was for it, not for another take here.
            const elsewhere = pressed.reached.some((each) => each.node !== node.id && each.outcome !== 'done' && each.outcome !== 'running');
            if (edit || pressed.outcome !== 'done' || elsewhere) return pressed.outcome !== 'refused' && pressed.outcome !== 'gone';
            // The picture is for these inputs already: another take, pressed.
            if (!(await anotherTake())) return false;
            const again = await jobs.make(node.id, () => binding.press(node.id, Boolean(generator.again)));
            return again.outcome !== 'refused' && again.outcome !== 'gone';
        });
    };

    const kinds = useCoreRuntime((s) => s.binding?.session.kinds);
    const generators = useMemo(() => generatorKinds(kinds?.values() ?? []), [kinds]);
    const swap = (to: string) => {
        if (!binding) return;
        void run(async () => {
            const release = claimSwap(node.id);
            const result = await binding.swapKind(node.id, to, 'Change generator').finally(release);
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
            make();
        } else if (event.key === 'Escape') {
            setDraft(prompt);
            event.currentTarget.blur();
        }
    };

    const picture = state.picture;
    const ratio = picture ? picture.width / picture.height : shapeRatio(shape ?? 'square');
    const frameRatio = Math.max(0.5, Math.min(2, ratio));
    // A generator with no words was asked for nothing: what it says then (a
    // fresh node's job runs with an empty prompt) is not a failure to show.
    // A swap the engine refused is, whatever the words.
    const shownFailure = failure && (prompt.trim() || promptFrom || failure.about !== kind.id) ? failure : null;
    const status = busy ? 'busy' : shownFailure ? 'failed' : picture ? 'done' : 'empty';
    const showSaid = said && said.trim() ? said : null;

    const makeReady = Boolean(binding) && !busy && hasWords;
    // Behind: its inputs changed and nothing kept answers them. The last picture stays, quietly dimmed, until it is made.
    const behind = live === true && !busy && Boolean(jobs?.waitsForPress(node.id));
    // Live: the engine makes it by itself once its inputs stay still a moment. This machine's own choice.
    const latched = live === true && Boolean(jobs?.isLive(node.id));
    const canLatch = live === true && Boolean(jobs) && generator.job && Boolean(kind.worker);
    const toggleLive = () => {
        if (!jobs) return;
        void jobs.setLive(node.id, !latched);
    };

    // ---- references: dropped, pasted or chosen photos, and slots taken away
    const [pending, setPending] = useState<SlotPending>(null);
    const [over, setOver] = useState(false);
    const picker = useRef<HTMLInputElement>(null);
    const takesRefs = generator.images.length > 0;
    // Inside a group: the picture inputs its ports feed, with what feeds each one level up.
    const outside = useMemo(() => {
        const { holder, local } = splitStoreId(node.id);
        return binding && holder ? fedFromOutside(binding.session, holder, local, generator) : NO_OUTSIDE;
        // eslint-disable-next-line react-hooks/exhaustive-deps -- `driven` changes with the wires around the card
    }, [binding, node.id, generator, driven]);
    // How many photos the card can take now: one a free picture input.
    const freeSlots = generator.images.filter((port) => !driven[port.name] && !outside.has(port.name)).length;
    const addFiles = (files: File[]) => {
        const taken = files.slice(0, freeSlots);
        if (!binding || !takesRefs || !taken.length) return;
        void (async () => {
            for (const file of taken) {
                setPending({ state: 'reading' });
                // A flow that throws (no hashing on the page, the engine gone) is a photo not taken, not one read for ever.
                const outcome = await addReference(binding, node.id, generator, file).catch(() => ({ ok: false as const, why: 'the photo could not be sent' }));
                setPending(outcome.ok ? null : { state: 'failed', why: outcome.why });
                if (!outcome.ok) break;
            }
        })();
    };
    const remove = (port: string) => {
        if (!binding) return;
        setPending(null);
        void removeReference(binding, node.id, port);
    };
    /** Whether a drag carries what the slots take: photos, a slot of another Picture, a take. */
    const carries = (types: readonly string[]) => takesRefs && freeSlots > 0 && (types.includes('Files') || types.includes(SLOT_DRAG_TYPE) || types.includes(TAKE_DRAG_TYPE));
    const drop = (event: React.DragEvent) => {
        if (!binding || !carries(event.dataTransfer.types)) return;
        event.preventDefault();
        event.stopPropagation();
        setOver(false);
        const slot = event.dataTransfer.getData(SLOT_DRAG_TYPE);
        const take = event.dataTransfer.getData(TAKE_DRAG_TYPE);
        if (slot) {
            const { from, node: other } = JSON.parse(slot) as { from: string; node: string };
            // Another Picture at the same level: its reference, wired here too.
            if (other !== node.id && splitStoreId(other).holder === splitStoreId(node.id).holder) void wireReference(binding, node.id, generator, from);
        } else if (take) {
            const { picture: hash } = JSON.parse(take) as { picture: string };
            setPending({ state: 'reading' });
            void takeToReference(binding, node.id, generator, hash).then(
                (made) => setPending(made ? null : { state: 'failed', why: 'the take could not be kept' }),
                () => setPending({ state: 'failed', why: 'the take could not be kept' }),
            );
        } else {
            addFiles(photoFiles(event.dataTransfer.files));
        }
    };

    // ---- takes
    const { takes, here, more } = useTakes(node.id);
    // Whether each take comes back for free, judged again whenever what it depends on changes.
    const judged = useTakeJudgement(node.id, kind, takes, here);
    // Takes that started a job after all when gone back to (stopped at once, the step undone): dimmed from then on.
    const [costly, setCostly] = useState<ReadonlySet<string>>(() => new Set());
    const back = (take: Take) => {
        if (!binding) return;
        void goBackToTake(binding, node.id, kind, take, here, () => setCostly((was) => new Set(was).add(take.key))).then((outcome) => {
            if (outcome !== 'changed' && outcome !== 'same') return;
            // The field shows the take's words once the patch holds them: a refused edit leaves what was typed.
            if (!promptFrom) setDraft(takeWords(take, generator.prompt.name));
            setChosenShape(null);
            if (outcome === 'changed') void feed?.settle();
        });
    };

    return <div
        ref={root}
        className={`core-picture-card${over ? ' is-drop-target' : ''}`}
        data-picture-card={node.id}
        data-picture-state={status}
        onMouseDown={(event) => event.stopPropagation()}
        onDragOver={(event) => {
            if (!carries(event.dataTransfer.types)) return;
            event.preventDefault();
            event.stopPropagation();
            event.dataTransfer.dropEffect = event.dataTransfer.types.includes(SLOT_DRAG_TYPE) ? 'link' : 'copy';
            if (!over) setOver(true);
        }}
        onDragLeave={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false);
        }}
        onDrop={drop}
        onPaste={(event) => {
            const files = photoFiles(event.clipboardData?.files);
            if (!takesRefs || !files.length) return;
            // In the field, words that come with a picture (a copy from an office program) are the field's.
            if (event.target === field.current && event.clipboardData?.getData?.('text/plain')?.trim()) return;
            if (!freeSlots) return;
            event.preventDefault();
            event.stopPropagation();
            addFiles(files);
        }}
    >
        <div className="core-picture-card__row">
        <div className="core-picture-card__frame" style={{ aspectRatio: `${frameRatio}`, '--picture-ratio': frameRatio } as CSSProperties} data-busy={busy || undefined} data-behind={behind && picture ? true : undefined}>
            {picture
                ? <Hint hint={showSaid}><span className="core-picture-card__picture" tabIndex={showSaid ? 0 : undefined}><PictureCanvas picture={picture} label={showSaid ?? (prompt || 'Picture')} /></span></Hint>
                : <div className="core-picture-card__empty"><EmptyCue glyph={EMPTY_GLYPH} words={HINTS.pictureEmpty}>{null}</EmptyCue></div>}
            {busy && <div className="core-picture-card__wash" aria-hidden="true" />}
            {generators.length > 0 && <GeneratorMark kind={kind} kinds={generators} onChoose={swap} />}
            <div className="core-picture-card__status" role="status" aria-live="polite">
                {busy && queued
                    ? <StatusPill status="idle" hint={HINTS.pictureQueued} className="core-picture-card__pill" data-picture-busy="queued">
                        {HINTS.pictureQueued.hint}
                    </StatusPill>
                    : busy
                        ? <StatusPill status="info" hint={HINTS.pictureBusy} className="core-picture-card__pill" data-picture-busy={job?.word ?? ''}>
                            {/* The worker's word changes rarely and is said; the seconds are not, every second. */}
                            {job?.word && <span className="core-picture-card__word" data-picture-word>{job.word}</span>}
                            <span aria-hidden="true">{elapsed}</span>
                            {!job?.word && <span className="sr-only">Making</span>}
                        </StatusPill>
                        : shownFailure && <FailurePill failure={shownFailure} nodeId={node.id} />}
            </div>
        </div>
        {sockets && <div className="core-picture-card__sockets" data-picture-sockets>{sockets}</div>}
        </div>
        {generator.job && <TakesStrip nodeId={node.id} generator={generator} kind={kind} takes={takes} here={here} judged={judged} costly={costly} more={more} onBack={back} busy={busy} />}
        {takesRefs && <>
            <ReferenceSlots
                nodeId={node.id}
                generator={generator}
                driven={driven}
                outside={outside}
                socket={socket}
                pending={pending}
                over={over}
                onChoose={() => {
                    setPending(null);
                    picker.current?.click();
                }}
                onRemove={remove}
                onRowMouseUp={(port, event) => {
                    const props = socket?.(port);
                    props?.onMouseUp?.(event);
                }}
            />
            <input
                ref={picker}
                type="file"
                accept="image/png,image/jpeg,.png,.jpg,.jpeg"
                multiple
                hidden
                data-picture-picker={node.id}
                onChange={(event) => {
                    addFiles(photoFiles(event.target.files));
                    event.target.value = '';
                }}
            />
        </>}
        <div className="core-picture-card__ask">
            {/* One field, the input's own socket at its left edge: wired, it reads what the wire brings, quietly, and Enter in it still makes. */}
            <div className="core-picture-card__field" data-picture-wired={promptFrom || undefined}>
                {promptSocket && <div className="core-picture-card__in-socket" data-picture-in-socket>{promptSocket}</div>}
                <Hint {...HINTS.picturePrompt}>
                    <textarea
                        ref={field}
                        className={`core-picture-card__prompt oj-input${promptFrom ? ' is-wired' : ''}`}
                        rows={1}
                        aria-label={`${node.id} prompt`}
                        aria-description={promptFrom ? HINTS.pictureWired.hint.replace('{from}', promptFrom) : undefined}
                        placeholder={promptFrom ? '' : 'Describe a picture'}
                        value={promptFrom ? wiredWords : draft}
                        readOnly={Boolean(promptFrom)}
                        onChange={(event) => {
                            if (!promptFrom) setDraft(event.target.value);
                        }}
                        onKeyDown={onKey}
                    />
                </Hint>
                {promptFrom && <Hint hint={HINTS.pictureWired.hint.replace('{from}', promptFrom)} explain={HINTS.pictureWired.explain}>
                    <span className="core-picture-card__link" role="img" aria-label={HINTS.pictureWired.hint.replace('{from}', promptFrom)} tabIndex={0} data-picture-link={promptFrom}>{LINK_GLYPH}</span>
                </Hint>}
            </div>
            {/* Not ready, it stays focusable (aria-disabled), so a keyboard user hears why. */}
            <div className="core-picture-card__make-group" data-live={latched || undefined}>
                {canStop
                    ? <Button
                        variant="secondary"
                        className="core-picture-card__make core-picture-card__make--stop"
                        hint={HINTS.pictureStop}
                        aria-label={HINTS.pictureStop.hint}
                        onClick={stop}
                        data-picture-stop
                    >
                        {STOP_GLYPH}
                    </Button>
                    : <Button
                        variant="primary"
                        className="core-picture-card__make"
                        hint={busy ? HINTS.pictureBusy : hasWords ? HINTS.pictureMake : HINTS.pictureNoWords}
                        aria-disabled={!makeReady}
                        onClick={make}
                        data-picture-make
                        data-picture-behind={behind || undefined}
                    >
                        Make
                    </Button>}
                {canLatch && <IconButton
                    className="core-picture-card__live"
                    label={HINTS.pictureLive.hint}
                    hint={jobs?.liveUnkept(node.id) ? HINTS.pictureLiveUnkept : latched ? HINTS.pictureLiveOn : HINTS.pictureLive}
                    active={latched}
                    aria-pressed={latched}
                    onClick={toggleLive}
                    data-picture-live
                >
                    {LIVE_GLYPH}
                </IconButton>}
            </div>
        </div>
        <PictureTools
            node={node}
            manifest={manifest}
            kind={kind}
            generator={generator}
            driven={driven}
            shape={shape}
            canShape={canShape}
            onShape={(next) => setChosenShape(next === engineShape && !exactSet ? null : next)}
        />
    </div>;
});

/** No input fed from outside (a card at the top of the patch). */
const NO_OUTSIDE: ReadonlyMap<string, string | null> = new Map();

/** The row under the words: the three shapes, and More. */
function PictureTools({ node, manifest, kind, generator, driven, shape, canShape, onShape }: {
    node: GraphNode; manifest: PluginManifest; kind: Kind; generator: Generator; driven: Record<string, string>;
    shape: Shape | null; canShape: boolean; onShape: (shape: Shape) => void;
}) {
    const [open, setOpen] = useState(false);
    const hasMore = moreInputs(kind, generator, node.data as Record<string, unknown>).some((port) => !(port.name in driven));
    if (!canShape && !hasMore) return null;
    return <>
        <div className="core-picture-card__tools" onKeyDown={(event) => {
            // Space and Enter press the focused icon; they reach no canvas shortcut.
            if (event.key === ' ' || event.key === 'Enter') event.stopPropagation();
        }}>
            {canShape && <div className="core-picture-card__shapes" role="group" aria-label="Shape">
                {SHAPES.map((each) => <IconButton
                    key={each}
                    className="core-picture-card__shape"
                    label={SHAPE_HINTS[each].hint}
                    hint={SHAPE_HINTS[each]}
                    active={each === shape}
                    aria-pressed={each === shape}
                    data-shape={each}
                    onClick={() => onShape(each)}
                >
                    {SHAPE_GLYPHS[each]}
                </IconButton>)}
            </div>}
            {hasMore && <IconButton
                className="core-picture-card__more"
                label="More settings"
                hint={HINTS.pictureMore}
                active={open}
                aria-expanded={open}
                data-picture-more-toggle
                onClick={() => setOpen((was) => !was)}
            >
                {MORE_GLYPH}
            </IconButton>}
        </div>
        {open && <MoreSettings node={node} manifest={manifest} kind={kind} generator={generator} driven={driven} />}
    </>;
}
