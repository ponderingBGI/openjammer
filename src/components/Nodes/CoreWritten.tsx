/**
 * A node of a written kind (`made.<name>`, its program in `kind.sig`, or Rust in `kind.rs`) on the
 * canvas, and any core node stopped at run time. Show, don't tell: the face
 * is drawn as usual, and one tinted pill in the header says the one thing
 * that matters now (`CoreNodePill`):
 *
 * - **Allow**, while this version is not allowed yet, in the desktop app:
 *   pressing it (or Enter on the selected node) asks the app, which shows the
 *   system's own dialog (`allowWrittenFromApp`). After a yes the engine says
 *   `allowed`, the kinds are read again and the pill goes: the node plays.
 *   Outside the app there is no pill and nothing is said: it does not sound.
 * - **Doesn't build**, while the version on disk does not compile: pressing it
 *   shows the source at the line. The node says its own build failure and
 *   waits, so no toast says them again (`claimBuild`).
 * - **Stopped**, when the engine stopped the node while it played (a time or
 *   memory limit, a trap), for every kind but a plugin, which has its own.
 * - **Loading**, or **Not loaded**, in a page, while the sound of a shipped
 *   instrument is on its way, or could not be fetched and is tried again.
 *
 * With a written node selected, E shows its source in place of the face
 * (`CoreWrittenSource`): its ports as chips, its source to edit, the
 * compiler's error under its line. Ctrl+Enter (Cmd+Enter) saves through the
 * app (`writeKindFromApp`); Q leaves. The page names no path.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ButtonHTMLAttributes, type CSSProperties, type ReactNode } from 'react';
import { Chip, Hint, StatusPill, Textarea, type HintEntry } from '@openjammer/oj-ui';
import type { GraphNode } from '../../engine/types';
import type { Kind } from '../../core/protocol';
import { allowWrittenFromApp, readKindFromApp, writeKindFromApp, type KindText } from '../../core/desktopEngine';
import { beginWrite, claimBuild, claimStop, showSource, textsHash, useCoreWritten, wroteKind } from '../../core/coreWritten';
import { isSwitch } from '../../core/passes';
import { useCoreRuntime } from '../../core/coreRuntime';
import { parseBlobRef } from '../../core/coreLive';
import { soundComing, useSoundsComing } from '../../core/web/soundsComing';
import { HINTS } from '../../hints';
import { useScrollCapture } from '../../hooks/useScrollCapture';
import { setLeave, setNodeKeys } from './selectedNodeKeys';
import './CoreWritten.css';

const said = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** A pill that is pressed: the StatusPill's look, on a button. */
function PillButton({ status, hint, children, ...rest }: { status: 'info' | 'bad'; hint: HintEntry; children: ReactNode } & ButtonHTMLAttributes<HTMLButtonElement>) {
    return <Hint {...hint}>
        <button
            type="button"
            className={`oj-status-pill oj-status-pill--${status} core-written__pill core-written__pill--button`}
            data-status={status}
            onMouseDown={(event) => event.stopPropagation()}
            // Space and Enter press it; they reach no canvas shortcut.
            onKeyDown={(event) => {
                if (event.key === ' ' || event.key === 'Enter') event.stopPropagation();
            }}
            {...rest}
        >
            {children}
        </button>
    </Hint>;
}

/** The ids of the nodes of `kind` in the patch. */
function nodesOf(kind: string): string[] {
    const patch = useCoreRuntime.getState().binding?.session.patch;
    return patch ? [...patch.nodes].filter(([, node]) => node.kind === kind).map(([id]) => id) : [];
}

/**
 * Whether the engine's kinds say `kind` is allowed now: read again each time
 * the kinds are (after `allowed`, the engine's word that the person said yes),
 * not only when the card is drawn again.
 */
function useAllowedNow(kind: Kind): boolean | undefined {
    const session = useCoreRuntime((state) => state.binding?.session);
    const subscribe = useCallback((changed: () => void) => (session ? session.on('kinds', changed) : () => {}), [session]);
    return useSyncExternalStore(subscribe, () => (session?.kinds.get(kind.id) ?? kind).allowed);
}

/** Whether a node waits for a sound that ships with Openjammer: one its kind plays, or one its own inputs name. */
function useSoundComing(nodeId: string, kind: string) {
    const session = useCoreRuntime((state) => state.binding?.session);
    return useSoundsComing((state) => {
        const sets = session?.patch.nodes.get(nodeId)?.sets.values() ?? [];
        const own = [...sets].flatMap((value) => parseBlobRef(value)?.hash ?? []);
        return soundComing(state, kind, own);
    });
}

/** The one pill a core node shows in its header, or nothing. */
export function CoreNodePill({ nodeId, kind }: { nodeId: string; kind: Kind }) {
    const written = kind.written === true;
    const allowedNow = useAllowedNow(kind);
    const broken = useCoreWritten((state) => (written ? state.broken.get(kind.id) : undefined));
    const heardWaiting = useCoreWritten((state) => written && state.waiting.has(kind.id));
    const stopped = useCoreWritten((state) => (kind.plugin ? undefined : state.stopped.get(nodeId)));
    const coming = useSoundComing(nodeId, kind.id);
    const [asking, setAsking] = useState(false);
    const [refused, setRefused] = useState<string | null>(null);
    // The app's ways, or null outside it: then the node says nothing of a grant.
    const allow = written ? allowWrittenFromApp() : null;
    const canRead = written && readKindFromApp() !== null;
    const waiting = written && (heardWaiting || allowedNow === false);
    const offerAllow = !broken && !stopped && waiting && allow !== null;

    // The node says its own build failure and wait, and its stop.
    useEffect(() => (written ? claimBuild(kind.id) : undefined), [written, kind.id]);
    useEffect(() => (kind.plugin ? undefined : claimStop(nodeId)), [nodeId, kind.plugin]);

    const press = useCallback(() => {
        const ask = allowWrittenFromApp();
        if (!ask || asking) return;
        setAsking(true);
        setRefused(null);
        // A yes: the engine says `allowed`, the kinds are read again and the pill goes.
        ask(kind.id).catch((error: unknown) => setRefused(said(error))).finally(() => setAsking(false));
    }, [asking, kind.id]);

    useEffect(() => {
        if (!written) return undefined;
        return setNodeKeys(nodeId, {
            enter: offerAllow ? () => {
                press();
                return true;
            } : undefined,
            inside: canRead ? () => {
                showSource(nodeId);
                return true;
            } : undefined,
        });
    }, [written, nodeId, offerAllow, canRead, press]);

    if (broken) {
        const hint = { hint: broken.text, explain: HINTS.writtenBuildError.explain };
        return canRead
            ? <PillButton status="bad" hint={hint} aria-label={`${nodeId}: ${HINTS.writtenBuildError.hint}`} data-written="broken" onClick={() => showSource(nodeId)}>{HINTS.writtenBuildError.hint}</PillButton>
            : <StatusPill status="bad" hint={hint} className="core-written__pill" tabIndex={0} data-written="broken">{HINTS.writtenBuildError.hint}</StatusPill>;
    }
    if (stopped) {
        return <StatusPill status="warn" hint={{ hint: stopped, explain: HINTS.writtenStopped.explain }} className="core-written__pill" tabIndex={0} aria-label={`${nodeId}: ${HINTS.writtenStopped.hint}`} data-written="stopped">{HINTS.writtenStopped.hint}</StatusPill>;
    }
    if (offerAllow) {
        return <PillButton
            status="info"
            hint={{ ...HINTS.writtenAllow, hint: refused ?? HINTS.writtenAllow.hint }}
            aria-label={`${nodeId}: Allow`}
            aria-disabled={asking || undefined}
            data-written="allow"
            onClick={press}
        >
            Allow
        </PillButton>;
    }
    if (coming) {
        const hint = coming === 'loading' ? HINTS.pageSoundLoading : HINTS.pageSoundFailed;
        return <StatusPill status="idle" hint={hint} className="core-written__pill" tabIndex={0} data-sound={coming}>{hint.hint}</StatusPill>;
    }
    return null;
}

/** The rows a source shows at most before it scrolls: the card never grows past them. */
const MOST_ROWS = 12;

/** A written node's source, in place of its face. */
export function CoreWrittenSource({ node, kind }: { node: GraphNode; kind: Kind }) {
    const broken = useCoreWritten((state) => state.broken.get(kind.id));
    const [text, setText] = useState<KindText | null>(null);
    const [draft, setDraft] = useState('');
    const [refused, setRefused] = useState<string | null>(null);
    const [saving, setSaving] = useState(false);
    const editor = useRef<HTMLDivElement | null>(null);
    const under = useRef<HTMLPreElement>(null);
    // A source longer than its rows scrolls under the wheel; the canvas does not pan.
    const { ref: wheelRef } = useScrollCapture<HTMLDivElement>({ capture: false });
    const editorRef = useCallback((element: HTMLDivElement | null) => {
        editor.current = element;
        wheelRef(element);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the hook's ref sets its own state, the same each time
    }, []);

    useEffect(() => {
        const read = readKindFromApp();
        if (!read) {
            showSource(null);
            return undefined;
        }
        let live = true;
        read(kind.id).then((read) => {
            if (!live) return;
            setText(read);
            setDraft(read.source);
        }, (error: unknown) => live && setRefused(said(error)));
        return () => {
            live = false;
        };
    }, [kind.id]);

    // Q leaves, as it leaves a group.
    useEffect(() => setLeave(() => showSource(null)), []);

    // Opened on an error: the caret goes to its place.
    useLayoutEffect(() => {
        const field = editor.current?.querySelector('textarea');
        if (!text || !field) return;
        field.focus({ preventScroll: true });
        if (!broken?.line) return;
        const lines = text.source.split('\n');
        const start = lines.slice(0, broken.line - 1).reduce((at, line) => at + line.length + 1, 0);
        const at = Math.min(start + Math.max(0, (broken.column ?? 1) - 1), text.source.length);
        field.setSelectionRange(at, at);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when the text arrives
    }, [text]);

    const save = () => {
        const write = writeKindFromApp();
        if (!write || !text || saving) return;
        setSaving(true);
        setRefused(null);
        const turn = beginWrite(kind.id);
        // The version written, as the engine's kinds answer names it (none where the page cannot hash).
        const texts = textsHash(text.ports, draft).catch(() => undefined);
        write(kind.id, text.ports, draft, text.language).then(async () => {
            // What was said of the version before no longer holds; the engine says the new one's (and may have already).
            wroteKind(kind.id, turn, nodesOf(kind.id), await texts);
            setText({ ...text, source: draft });
        }, (error: unknown) => setRefused(said(error))).finally(() => setSaving(false));
    };

    const lines = draft.split('\n');
    const rows = Math.min(MOST_ROWS, Math.max(3, lines.length));
    const badLine = broken && text && draft === text.source ? broken.line : undefined;
    // The switch every effect has is the engine's own: the source cannot name it.
    const ports = useMemo(() => [...kind.in.filter((port) => !isSwitch(kind, port.name)).map((port) => ({ port, side: 'in' as const })), ...kind.out.map((port) => ({ port, side: 'out' as const }))], [kind]);
    const problem = refused ?? (broken && text && draft === text.source ? broken : null);

    return <div className="core-written" data-written-source={node.id} onMouseDown={(event) => event.stopPropagation()}>
        <div className="core-written__ports" aria-label={`${node.id} ports`}>
            {ports.map(({ port, side }) => <Chip
                key={`${side}:${port.name}`}
                className="core-written__port"
                glyph={side === 'out' ? '→' : undefined}
                hint={`${side} ${port.flow}${port.type && port.flow !== 'stream' ? ` ${port.type}` : ''}`}
                data-written-port={`${side}:${port.name}`}
            >
                {port.name}
            </Chip>)}
        </div>
        <div ref={editorRef} className="core-written__editor" style={{ '--written-rows': rows } as CSSProperties}>
            <pre ref={under} className="core-written__under" aria-hidden="true">
                {lines.map((line, i) => <span key={i} className={i + 1 === badLine ? 'core-written__bad' : undefined} data-written-line={i + 1}>{line}{'\n'}</span>)}
            </pre>
            <Hint {...HINTS.writtenSource}>
                <Textarea
                    className="core-written__source"
                    aria-label={`${node.id} source`}
                    aria-invalid={problem ? true : undefined}
                    spellCheck={false}
                    wrap="off"
                    rows={rows}
                    value={draft}
                    disabled={!text}
                    onChange={(event) => setDraft(event.target.value)}
                    onScroll={(event) => {
                        if (!under.current) return;
                        under.current.scrollTop = event.currentTarget.scrollTop;
                        under.current.scrollLeft = event.currentTarget.scrollLeft;
                    }}
                    onKeyDown={(event) => {
                        // Typing is not playing: keys stay here.
                        event.stopPropagation();
                        if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.nativeEvent.isComposing) {
                            event.preventDefault();
                            save();
                        } else if (event.key === 'Escape') {
                            event.preventDefault();
                            // Nothing changed: leave. Changed: let go of the keys, and Q leaves.
                            if (text && draft === text.source) showSource(null);
                            else event.currentTarget.blur();
                        }
                    }}
                />
            </Hint>
        </div>
        {problem && <Hint hint={typeof problem === 'string' ? problem : problem.text}>
            <p className="core-written__said" role="status" tabIndex={0} data-written-error={typeof problem === 'string' ? 'app' : String(problem.line ?? '')}>
                {typeof problem !== 'string' && problem.line !== undefined && <span className="core-written__where">{problem.line}:{problem.column}</span>}
                {typeof problem === 'string' ? problem : problem.why}
            </p>
        </Hint>}
    </div>;
}
