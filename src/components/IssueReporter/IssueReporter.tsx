/**
 * IssueReporter (L5) — the one-click "report a problem" surface.
 *
 * Opened by the `openjammer:report-issue` window event (dispatched from the
 * About panel / any "report a problem" affordance). It gathers a fail-closed
 * diagnostic snapshot ({@link gatherDiagnostics}) plus a tail of the in-app
 * DevLog and renders a REDACTED markdown report ({@link buildIssueReport}).
 *
 * Nothing is sent automatically: the user sees the EXACT body in a live preview
 * (updated as they edit the title + description), can "Copy diagnostics" (the
 * full redacted bundle to the clipboard) and "Reveal log file" (opens the local
 * NDJSON log directory via the Tauri opener — desktop only), and only on the
 * explicit "Open GitHub issue" is a pre-filled `issues/new` tab opened. These
 * local affordances are the Phase-2 diagnostic bundle: LOCAL-ONLY, never an
 * upload. Secrets, home-directory paths, and LAN addresses are auto-redacted;
 * the preview makes that reviewable before anything leaves the device.
 *
 * Always mounted (production users must be able to report). The overlay chrome
 * (portal, scrim, Escape, focus-trap) is the oj-ui Modal; the fields/preview/
 * actions are oj-ui primitives.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Modal, PanelHeader, Field, Input, Textarea, CodeBlock, Button, Callout, Chip } from '@openjammer/oj-ui';
import { useLogStore } from '../../store/logStore';
import { buildIssueReport, gatherDiagnostics } from '../../utils/diagnostics';
import { isCoreMode } from '../../core/coreSwitch';
import { useCoreRuntime } from '../../core/coreRuntime';
import { coreReportLines, readCoreFacts } from '../../core/coreHealth';
import './IssueReporter.css';

/** The slice of the Tauri global bridge this LOCAL-only reveal path consumes. */
interface TauriRevealBridge {
    path?: { appLogDir?: () => Promise<string> };
    opener?: {
        revealItemInDir?: (path: string) => Promise<void>;
        openPath?: (path: string) => Promise<void>;
    };
}

function tauriReveal(): TauriRevealBridge | null {
    if (typeof window === 'undefined') return null;
    return (window as unknown as { __TAURI__?: TauriRevealBridge }).__TAURI__ ?? null;
}

/** True when the desktop opener bridge is present (so "Reveal log file" applies). */
function canRevealLogFile(): boolean {
    const t = tauriReveal();
    return Boolean(t?.opener && t?.path?.appLogDir);
}

/**
 * Open the local NDJSON log directory in the OS file browser via the Tauri
 * opener plugin. LOCAL-ONLY — this reveals a folder on disk; nothing is read,
 * copied, or transmitted. Best-effort: swallows errors so a failed reveal never
 * throws into the reporter UI (the clipboard bundle is always available).
 */
async function revealLogFile(): Promise<void> {
    const t = tauriReveal();
    if (!t?.path?.appLogDir || !t.opener) return;
    try {
        const dir = await t.path.appLogDir();
        if (t.opener.revealItemInDir) {
            await t.opener.revealItemInDir(dir);
        } else if (t.opener.openPath) {
            await t.opener.openPath(dir);
        }
    } catch {
        // The folder may not exist yet (no faults logged) or the platform may
        // refuse — the copyable diagnostics bundle is the always-available path.
    }
}

/** The engine's part of a report when the page has no engine to ask. */
const NOT_CONNECTED = ['- Engine: the core, not connected'];
const READING = ['- Engine: reading…'];

export function IssueReporter() {
    const [open, setOpen] = useState(false);
    const [title, setTitle] = useState('');
    const [whatHappened, setWhatHappened] = useState('');
    // Each opening reads the engine afresh; a read belongs to one opening.
    const [opening, setOpening] = useState(0);
    const [copied, setCopied] = useState(false);

    const entries = useLogStore((s) => s.entries);

    // Opened by the window event (dispatched from About / any report affordance).
    useEffect(() => {
        const onOpen = () => {
            setOpen(true);
            setOpening((n) => n + 1);
        };
        window.addEventListener('openjammer:report-issue', onOpen);
        return () => window.removeEventListener('openjammer:report-issue', onOpen);
    }, []);

    const close = useCallback(() => setOpen(false), []);

    // The environment snapshot is fixed for the page's lifetime, so capture once.
    const snapshot = useMemo(() => gatherDiagnostics(), []);

    // On the core the engine's own counts join the snapshot (O7), read from
    // the local engine each time the reporter opens. Only counts and settings:
    // no device or plugin names, no paths (see `coreReportLines`).
    const session = useCoreRuntime((s) => s.binding?.session ?? null);
    const desktopEngine = useCoreRuntime((s) => s.engine);
    const status = useCoreRuntime((s) => s.status);
    // A read is kept with what it was read for: this opening, this session,
    // this connection state. Anything else is an old read, never shown.
    const [engineSaid, setEngine] = useState<{ opening: number; session: unknown; status: string; lines: string[] } | null>(null);
    const fresh = engineSaid && engineSaid.opening === opening && engineSaid.session === session && engineSaid.status === status ? engineSaid.lines : null;
    const reading = isCoreMode() && session !== null && fresh === null;
    const engine = isCoreMode() ? (session ? (fresh ?? READING) : NOT_CONNECTED) : undefined;
    useEffect(() => {
        if (!open || !isCoreMode() || !session) return undefined;
        let alive = true;
        void readCoreFacts(session, desktopEngine).then((facts) => {
            if (alive) setEngine({ opening, session, status, lines: coreReportLines(facts) });
        });
        return () => {
            alive = false;
        };
    }, [open, opening, session, status, desktopEngine]);

    const report = useMemo(
        () => buildIssueReport({ title, whatHappened, snapshot, logs: entries, engine }),
        [title, whatHappened, snapshot, entries, engine],
    );

    const copyReport = useCallback(() => {
        navigator.clipboard?.writeText(report.body).then(
            () => {
                setCopied(true);
                window.setTimeout(() => setCopied(false), 1500);
            },
            () => {
                // Clipboard denied/unavailable — the preview text is selectable.
            },
        );
    }, [report.body]);

    const openIssue = useCallback(() => {
        window.open(report.url, '_blank', 'noopener,noreferrer');
    }, [report.url]);

    // Desktop-only: whether the local NDJSON log directory can be revealed.
    const canReveal = useMemo(() => canRevealLogFile(), []);

    return (
        <Modal open={open} onClose={close} ariaLabel="Report a problem" size="lg">
            <PanelHeader
                title="Report a problem"
                subtitle="Nothing leaves this device until you press the last button."
                badge={<Chip tone="success">Local only</Chip>}
                onClose={close}
            />

            <div className="issue-body">
                <Field label="Title">
                    <Input
                        type="text"
                        value={title}
                        onChange={(e) => setTitle(e.target.value)}
                        placeholder="Short summary of the problem"
                    />
                </Field>

                <Field label="What happened?">
                    <Textarea
                        value={whatHappened}
                        onChange={(e) => setWhatHappened(e.target.value)}
                        rows={4}
                        placeholder="What did you do, and what went wrong? Steps to reproduce help a lot."
                    />
                </Field>

                <Callout variant={report.truncated ? 'warning' : 'info'} title="This exact text is what gets posted">
                    Secrets, home-directory paths and LAN addresses are auto-redacted — read it
                    through before you send it.
                    {report.truncated && (
                        <>
                            {' '}
                            The GitHub link carries a shortened log tail; use <strong>Copy
                            diagnostics</strong> to paste everything.
                        </>
                    )}
                </Callout>

                <CodeBlock maxHeight="320px">{report.body}</CodeBlock>
            </div>

            <footer className="issue-footer">
                <Button variant="ghost" onClick={copyReport} disabled={reading} title={reading ? 'Reading the engine…' : undefined}>{copied ? 'Copied' : 'Copy diagnostics'}</Button>
                {canReveal && (
                    <Button variant="ghost" onClick={() => void revealLogFile()}>Reveal log file</Button>
                )}
                <span className="issue-footer__spacer" />
                <Button variant="primary" onClick={openIssue} disabled={reading} title={reading ? 'Reading the engine…' : undefined}>
                    Open GitHub issue →
                </Button>
            </footer>
        </Modal>
    );
}
