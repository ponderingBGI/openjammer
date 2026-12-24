/**
 * The parts a Picture face is made of, shared by the Picture card
 * (`CorePictureCard.tsx`) and Studio (`Studio/StudioSurface.tsx`): the
 * glyphs, the one pill (making, queued, a failure, Allow), the generator
 * mark and its list, Make that becomes Stop, the three shapes, More and what
 * is under it. What they do comes from one hook (`usePictureMaker.ts`).
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { Button, dismissHint, getHintState, Hint, IconButton, IconCheck, StatusPill, Toggle } from '@openjammer/oj-ui';
import type { GraphNode, NodeData } from '../../engine/types';
import { useGraphStore } from '../../store/graphStore';
import type { PluginManifest } from '../../engine/manifest';
import { useCoreRuntime } from '../../core/coreRuntime';
import { allowHint, generatorName, allowWorkerFromApp, FAILURE_WORDS, familyOf, grantCommand, moreInputs, outsideOf, SHAPES, type Generator, type Shape } from '../../core/corePictures';
import { COPY_GLYPH, FAMILY_GLYPHS, LIVE_GLYPH, MORE_GLYPH, SHAPE_GLYPHS, STOP_GLYPH } from './corePictureGlyphs';
import { isTextInput } from '../../core/projection';
import type { Kind, WorkflowHolds } from '../../core/protocol';
import { portWords } from '../../core/portWords';
import { HINTS, PICTURE_INPUT_HINTS } from '../../hints';
import { AutoParamPanel } from '../params/AutoParamPanel';
import { CopyButton } from '../Collab/CopyButton';
import { ChoiceRow, TextRow } from './CoreFace';
import type { Failure, PictureMaker } from './usePictureMaker';

const SHAPE_HINTS = { square: HINTS.pictureSquare, wide: HINTS.pictureWide, tall: HINTS.pictureTall } as const;

const textOf = (value: unknown) => (typeof value === 'string' ? value : '');

// ---- the pill ---------------------------------------------------------------------------

/** The pill a failure shows; "Not allowed yet" opens the command to allow it. */
function FailurePill({ failure, nodeId }: { failure: Failure; nodeId: string }) {
    const engine = useCoreRuntime((state) => state.engine);
    const [open, setOpen] = useState(false);
    const box = useRef<HTMLDivElement>(null);
    const words = FAILURE_WORDS[failure.kind];
    const command = failure.kind === 'grant' ? grantCommand(failure.reason, failure.about, engine?.patch) : null;
    const allowWorker = failure.kind === 'grant' ? allowWorkerFromApp() : null;
    const patch = engine?.patch;
    const allow = allowWorker && patch ? (kind: string) => allowWorker(kind, patch) : null;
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
                ? <Button variant="primary" onClick={() => void allow(failure.about).then((said) => said !== 'no' && setOpen(false), () => undefined)}>Allow</Button>
                : <>
                    <code className="core-picture-card__command" data-grant-command>{command}</code>
                    <Hint {...HINTS.pictureCopy}><span className="core-picture-card__copy"><CopyButton text={command} /></span></Hint>
                </>}
        </div>}
    </div>;
}

const NOTHING: readonly string[] = [];
const NO_SOCKETS: Readonly<Record<string, WorkflowHolds>> = {};

/** The one pill over the picture: making with the seconds, queued, or a failure. Nothing when there is nothing to say. */
export function PictureStatus({ maker, label, missing = NOTHING }: { maker: Pick<PictureMaker, 'busy' | 'queued' | 'job' | 'elapsed' | 'shownFailure'>; label: string; missing?: readonly string[] }) {
    const { busy, queued, job, elapsed, shownFailure } = maker;
    // A pill pointed at and then replaced (Failed, then Not signed in) says no leave: its bubble
    // would stay with the old reason. When the pill changes, its bubble (or one whose element is gone) goes.
    const pill = busy ? (queued ? 'queued' : 'busy') : shownFailure ? `${shownFailure.kind}:${shownFailure.reason}` : '';
    const box = useRef<HTMLDivElement>(null);
    useEffect(() => {
        const at = getHintState().target?.element;
        if (at && (!at.isConnected || box.current?.contains(at))) dismissHint();
    }, [pill]);
    return <div ref={box} className="core-picture-card__status" role="status" aria-live="polite">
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
                : shownFailure
                    ? <FailurePill failure={shownFailure} nodeId={label} />
                    : missing.length > 0 && <StatusPill status="warn" hint={{ hint: missing.join(', '), explain: HINTS.workflowMissing.explain }} className="core-picture-card__pill" data-picture-missing tabIndex={0}>{HINTS.workflowMissing.hint}</StatusPill>}
    </div>;
}

// ---- the generator mark ------------------------------------------------------------------

/**
 * The generator mark: which generator. Pressed, the others spread out of it, over
 * the picture in its frame, or as a row of their own in Studio's bar.
 */
export function GeneratorMark({ kind, kinds, onChoose }: { kind: Kind; kinds: Kind[]; onChoose: (kind: string) => void }) {
    const [open, setOpen] = useState(false);
    const trigger = useRef<HTMLButtonElement>(null);
    const box = useRef<HTMLDivElement>(null);
    const name = generatorName(kind);
    // Where the words go and what a run uses: said here, on hover, and nowhere on the card.
    const outside = outsideOf(kind);
    useEffect(() => {
        if (!open) return undefined;
        const away = (event: PointerEvent) => {
            if (!box.current?.contains(event.target as Node)) setOpen(false);
        };
        document.addEventListener('pointerdown', away, true);
        // The keyboard goes along, to the one chosen now.
        box.current?.querySelector<HTMLElement>('[aria-pressed="true"]')?.focus({ preventScroll: true });
        return () => document.removeEventListener('pointerdown', away, true);
    }, [open]);
    const close = () => {
        dismissHint();
        setOpen(false);
        trigger.current?.focus({ preventScroll: true });
    };
    return <div ref={box} className="core-picture-card__maker" onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === 'Escape' && open) close();
    }}>
        <IconButton
            ref={trigger}
            className="core-picture-card__mark"
            label={`Generator: ${name}`}
            hint={{ hint: outside ? `${name}. ${outside}` : `${name} · ${kind.id}`, explain: outside ? `${outside} ${HINTS.pictureGenerator.explain}` : HINTS.pictureGenerator.explain }}
            data-outside={outside ?? undefined}
            aria-expanded={open}
            data-generator={kind.id}
            onClick={() => setOpen((was) => !was)}
        >
            {FAMILY_GLYPHS[familyOf(kind.id).glyph]}
        </IconButton>
        {open && <div role="group" aria-label="Choose a generator" className="core-picture-card__makers oj-scroll">
            {kinds.map((other) => {
                const current = other.id === kind.id;
                const refused = !current && other.worker !== undefined && other.allowed === false;
                return <Hint key={other.id} {...(refused ? HINTS.pictureGrant : { hint: outsideOf(other) ?? other.id })}>
                    <button
                        type="button"
                        className="core-picture-card__maker-choice"
                        data-generator-choice={other.id}
                        data-refused={refused || undefined}
                        aria-pressed={current}
                        onClick={() => {
                            close();
                            if (!current) onChoose(other.id);
                        }}
                    >
                        {FAMILY_GLYPHS[familyOf(other.id).glyph]}
                        <span>{generatorName(other)}</span>
                    </button>
                </Hint>;
            })}
        </div>}
    </div>;
}

// ---- Make, the shapes, More ----------------------------------------------------------------

/**
 * Outside the desktop app: the command that allows the generator, copied on a
 * click. Where the page may not copy (no clipboard, or it refused), the
 * command shows under the control as text to select, until a click elsewhere.
 */
function CopyGrant({ command }: { command: string }) {
    const [copied, setCopied] = useState(false);
    const [shown, setShown] = useState(false);
    const box = useRef<HTMLDivElement>(null);
    useEffect(() => {
        if (!copied) return undefined;
        const timer = setTimeout(() => setCopied(false), 1500);
        return () => clearTimeout(timer);
    }, [copied]);
    useEffect(() => {
        if (!shown) return undefined;
        const away = (event: PointerEvent) => {
            if (!box.current?.contains(event.target as Node)) setShown(false);
        };
        document.addEventListener('pointerdown', away, true);
        return () => document.removeEventListener('pointerdown', away, true);
    }, [shown]);
    const copy = () => {
        const writeText = navigator.clipboard?.writeText?.bind(navigator.clipboard);
        if (!writeText) {
            setShown(true);
            return;
        }
        void writeText(command).then(() => {
            setShown(false);
            setCopied(true);
        }, () => setShown(true));
    };
    return <div ref={box} className="core-picture-card__grant">
        <IconButton
            className="core-picture-card__make core-picture-card__make--copy"
            label={HINTS.pictureCopyGrant.hint}
            hint={{ hint: copied ? 'Copied' : command, explain: HINTS.pictureCopyGrant.explain }}
            data-picture-copy-grant={command}
            onClick={copy}
        >
            {copied ? <IconCheck size={14} /> : COPY_GLYPH}
        </IconButton>
        {shown && <div className="core-picture-card__grant-box core-picture-card__grant-box--under">
            <code className="core-picture-card__command" data-grant-command>{command}</code>
        </div>}
    </div>;
}

/**
 * Make, or Stop while a job the engine can stop runs (or `stopping` says a
 * row of takes runs), with its live latch at its end where the node can be
 * latched. Not ready, Make stays focusable (aria-disabled), so a keyboard
 * user hears why. A generator not allowed yet shows Allow in Make's place (in
 * the desktop app), or the command to copy (elsewhere): nothing is pressed.
 */
export function MakeButton({ maker, kind, onMake, onStop, stopping }: {
    maker: Pick<PictureMaker, 'canStop' | 'busy' | 'hasWords' | 'makeReady' | 'behind' | 'latched' | 'liveUnkept' | 'canLatch' | 'toggleLive' | 'notAllowed' | 'allow' | 'allowing' | 'grantLine'>;
    kind: Pick<Kind, 'id' | 'needs' | 'sends' | 'costs'>;
    onMake: () => void;
    onStop: () => void;
    /** Stop shows whatever the job board says: a row of takes between two jobs is still running. */
    stopping?: boolean;
}) {
    const { canStop, busy, hasWords, makeReady, behind, latched, liveUnkept, canLatch, toggleLive, notAllowed, allow, allowing, grantLine } = maker;
    if (notAllowed && !canStop && !stopping) {
        return <div className="core-picture-card__make-group" data-picture-not-allowed>
            {allow
                ? <Button
                    variant="primary"
                    className="core-picture-card__make"
                    hint={{ hint: allowHint(kind), keys: 'Enter' }}
                    aria-disabled={allowing}
                    onClick={allow}
                    data-picture-allow
                >
                    Allow
                </Button>
                : grantLine && <CopyGrant command={grantLine} />}
        </div>;
    }
    return <div className="core-picture-card__make-group" data-live={latched || undefined}>
        {canStop || stopping
            ? <Button
                variant="secondary"
                className="core-picture-card__make core-picture-card__make--stop"
                hint={HINTS.pictureStop}
                aria-label={HINTS.pictureStop.hint}
                onClick={onStop}
                data-picture-stop
            >
                {STOP_GLYPH}
            </Button>
            : <Button
                variant="primary"
                className="core-picture-card__make"
                hint={busy ? HINTS.pictureBusy : hasWords ? HINTS.pictureMake : HINTS.pictureNoWords}
                aria-disabled={!makeReady}
                onClick={onMake}
                data-picture-make
                data-picture-behind={behind || undefined}
            >
                Make
            </Button>}
        {canLatch && <IconButton
            className="core-picture-card__live"
            label={HINTS.pictureLive.hint}
            hint={liveUnkept ? HINTS.pictureLiveUnkept : latched ? HINTS.pictureLiveOn : HINTS.pictureLive}
            active={latched}
            aria-pressed={latched}
            onClick={toggleLive}
            data-picture-live
        >
            {LIVE_GLYPH}
        </IconButton>}
    </div>;
}

/** The three shapes. */
export function ShapeIcons({ shape, onShape }: { shape: Shape | null; onShape: (shape: Shape) => void }) {
    return <div className="core-picture-card__shapes" role="group" aria-label="Shape">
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
    </div>;
}

/** The button that opens More. */
export function MoreToggle({ open, onToggle }: { open: boolean; onToggle: () => void }) {
    return <IconButton
        className="core-picture-card__more"
        label="More settings"
        hint={HINTS.pictureMore}
        active={open}
        aria-expanded={open}
        data-picture-more-toggle
        onClick={onToggle}
    >
        {MORE_GLYPH}
    </IconButton>;
}

/** A More input's few words (`hints.ts`). */
const hintOf = (name: string) => PICTURE_INPUT_HINTS[name];

/** Under More: everything the kind takes that the card does not draw. */
export function MoreSettings({ node, manifest, kind, generator, driven }: { node: GraphNode; manifest: PluginManifest; kind: Kind; generator: Generator; driven: Record<string, string> }) {
    const ports = moreInputs(kind, generator, node.data as Record<string, unknown>).filter((port) => !(port.name in driven));
    // The names as one string, so that a list made anew with the same content keeps the manifest.
    // (A template string, because the React rules take what `join` returns for something that can change.)
    const names = `${ports.map((port) => port.name).join(',')}`;
    const holds = kind.comfyui?.sockets?.in ?? NO_SOCKETS;
    const inside = useMemo<PluginManifest>(() => {
        const shown = new Set(names.split(','));
        return { ...manifest, params: manifest.params.map((param) => (shown.has(param.name) && holds[param.name] !== 'switch' ? param : { ...param, hidden: true })) };
    }, [manifest, names, holds]);
    const data = node.data as Record<string, unknown>;
    const updateNodeData = useGraphStore((state) => state.updateNodeData);
    const switches = ports.filter((port) => holds[port.name] === 'switch');
    const texts = ports.filter(isTextInput);
    return <div className="core-picture-card__more-panel" data-picture-more>
        {inside.params.some((param) => !param.hidden) && <AutoParamPanel node={node} manifest={inside} hints={hintOf} rows />}
        {(texts.length > 0 || switches.length > 0) && <div className="core-face__rows">
            {switches.map((port) => <Toggle key={port.name} label={portWords(port.name)} checked={Number(data[port.name] ?? port.default ?? 0) !== 0} onChange={(on) => updateNodeData<NodeData>(node.id, { [port.name]: on ? 1 : 0 })} />)}
            {texts.map((port) => (holds[port.name] === 'choice' || port.choices
                ? <ChoiceRow key={port.name} node={node} port={port} value={textOf(data[port.name])} words={port.choices ?? kind.comfyui?.choices?.[port.name] ?? []} />
                : <TextRow key={port.name} node={node} port={port} value={textOf(data[port.name])} hint={hintOf(port.name)} />))}
        </div>}
    </div>;
}
