/**
 * IssueReporter — the one "report a problem" surface.
 *
 * Opened by the `openjammer:report-issue` window event (About, the command
 * bar, any "report a problem" affordance). It gathers everything about the
 * person's setup that can help find the problem, each as a named part with
 * its own switch (`reportParts.ts`, `reportGather.ts`): the app, the system,
 * the engine, audio and MIDI devices, plugins, kinds, the patch's shape (not
 * its content), the settings that change behaviour, recent errors and the log.
 * Every part is on until switched off; "All" switches them together, and the
 * switches are remembered.
 *
 * Nothing is sent by opening it: the engine is only asked, and the preview is
 * the exact text Copy copies and Send sends. Send opens a pre-filled GitHub
 * issue in the browser; a report too long for the link is put on the
 * clipboard and the issue opens asking for it to be pasted, and the dialog
 * says so. Home paths are written from `~`; keys, tokens and LAN addresses
 * are left out.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Modal, PanelHeader, Field, Input, Textarea, CodeBlock, Button, Callout, Chip, Hint, StatusPill, Toggle, type HintEntry } from '@openjammer/oj-ui';
import { useLogStore } from '../../store/logStore';
import { buildIssueReport } from '../../utils/diagnostics';
import { REPORT_PART_IDS, REPORT_PART_NAMES, reportParts, type EngineHeard, type ReportPartId } from '../../utils/reportParts';
import { gatherReportFacts, readEngineHeard, readHome, readNativeInfo, type HomeRead, type NativeInfo } from '../../utils/reportGather';
import { isCoreMode } from '../../core/coreSwitch';
import { useCoreRuntime } from '../../core/coreRuntime';
import { HINTS } from '../../hints';
import { openExternal } from '../../ai/tauri';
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
 * throws into the reporter UI.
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
        // The folder may not exist yet, or the platform may refuse.
    }
}

/** True in the desktop app, which can say the home folder (`readHome`). */
function desktopHome(): boolean {
    if (typeof window === 'undefined') return false;
    return Boolean((window as unknown as { __TAURI__?: { path?: { homeDir?: unknown } } }).__TAURI__?.path?.homeDir);
}

/** The desktop app's opener (`tauri-plugin-opener`): opens a link in the system browser, never as a popup. */
function desktopOpener(): ((url: string) => Promise<void>) | null {
    if (typeof window === 'undefined') return null;
    return (window as unknown as { __TAURI__?: { opener?: { openUrl?: (url: string) => Promise<void> } } }).__TAURI__?.opener?.openUrl ?? null;
}

/**
 * Open a blank tab while the click still counts, so a wait (the clipboard)
 * cannot get it blocked; `null` when the browser blocked it. It is cut from
 * this page (`opener`) before anything is loaded in it.
 */
function reserveTab(): Window | null {
    try {
        const tab = window.open('', '_blank');
        if (!tab) return null;
        try {
            tab.opener = null;
        } catch {
            // Already cut off.
        }
        return tab;
    } catch {
        return null;
    }
}

/** Load `url` in a reserved tab; false when there is none, or it was closed meanwhile. */
function loadTab(tab: Window | null, url: string): boolean {
    if (!tab || tab.closed) return false;
    try {
        tab.location.replace(url);
        return true;
    } catch {
        return false;
    }
}

/** Put `text` on the clipboard; false when the browser refused or has none. */
async function copyText(text: string): Promise<boolean> {
    try {
        if (!navigator.clipboard?.writeText) return false;
        await navigator.clipboard.writeText(text);
        return true;
    } catch {
        return false;
    }
}

/** Where the switches are remembered (this browser only). */
export const REPORT_PARTS_KEY = 'openjammer:report-parts';

type Kept = Record<ReportPartId, boolean>;

const allParts = (on: boolean): Kept => Object.fromEntries(REPORT_PART_IDS.map((id) => [id, on])) as Kept;

/** The remembered switches; a part never switched is on. */
function loadKept(): Kept {
    const kept = allParts(true);
    try {
        const saved = JSON.parse(localStorage.getItem(REPORT_PARTS_KEY) ?? '{}') as Record<string, unknown>;
        for (const id of REPORT_PART_IDS) if (saved[id] === false) kept[id] = false;
    } catch {
        // Nothing remembered, or storage refused: every part on.
    }
    return kept;
}

function saveKept(kept: Kept): void {
    try {
        localStorage.setItem(REPORT_PARTS_KEY, JSON.stringify(kept));
    } catch {
        // Not remembered this time; the switches still work.
    }
}

const PART_HINTS: Record<ReportPartId, HintEntry> = {
    app: HINTS.reportApp,
    system: HINTS.reportSystem,
    engine: HINTS.reportEngine,
    audio: HINTS.reportAudio,
    midi: HINTS.reportMidi,
    plugins: HINTS.reportPlugins,
    kinds: HINTS.reportKinds,
    patch: HINTS.reportPatch,
    settings: HINTS.reportSettings,
    errors: HINTS.reportErrors,
    log: HINTS.reportLog,
};

/**
 * What the last Send did, for the report it sent: `copied` is `null` when
 * the report went by its link; `opened` says whether the issue opened.
 */
type Sent = { opening: number; body: string } & ({ copying: true } | { copying: false; copied: boolean | null; opened: boolean });

/** What was read for one opening, kept with what it was read for. */
interface Read {
    opening: number;
    session: unknown;
    status: string;
    heard: EngineHeard | 'silent' | null;
}

/** The parts that need the engine's answers. */
const ENGINE_PARTS: readonly ReportPartId[] = ['engine', 'audio', 'midi', 'plugins'];
/** The parts that need what the computer says of itself. */
const NATIVE_PARTS: readonly ReportPartId[] = ['app', 'system'];

export function IssueReporter() {
    const [open, setOpen] = useState(false);
    const [title, setTitle] = useState('');
    const [whatHappened, setWhatHappened] = useState('');
    // Each opening reads the engine afresh; a read belongs to one opening.
    const [opening, setOpening] = useState(0);
    const [copied, setCopied] = useState<'copied' | 'failed' | null>(null);
    const [kept, setKept] = useState<Kept>(loadKept);
    const [sent, setSent] = useState<Sent | null>(null);
    // The latest Send: a Send that finishes after a newer one, or after the
    // dialog was opened again, says nothing.
    const sends = useRef(0);
    const [native, setNative] = useState<{ opening: number; info: NativeInfo } | null>(null);
    const [home, setHome] = useState<{ opening: number; read: HomeRead } | null>(null);

    const entries = useLogStore((s) => s.entries);

    useEffect(() => {
        const onOpen = () => {
            setOpen(true);
            setOpening((n) => n + 1);
            sends.current++;
            setSent(null);
        };
        window.addEventListener('openjammer:report-issue', onOpen);
        return () => window.removeEventListener('openjammer:report-issue', onOpen);
    }, []);

    const close = useCallback(() => setOpen(false), []);

    const core = isCoreMode();
    const session = useCoreRuntime((s) => s.binding?.session ?? null);
    const desktopEngine = useCoreRuntime((s) => s.engine);
    const status = useCoreRuntime((s) => s.status);
    const detail = useCoreRuntime((s) => s.detail);
    // A read is kept with what it was read for: this opening, this session,
    // this connection state. Anything else is an old read, never shown.
    const [read, setRead] = useState<Read | null>(null);
    const fresh = read && read.opening === opening && read.session === session && read.status === status ? read : null;
    const nativeIn = native?.opening === opening;
    const homeIn = home?.opening === opening;
    // Exports wait only for what a kept part needs, and never longer than the
    // engine is given to answer (`readEngineHeard`). In the desktop app they
    // always wait for the home folder (`readHome`), whatever is kept:
    // every part is cleaned with it.
    const reading =
        (core && session !== null && fresh === null && ENGINE_PARTS.some((id) => kept[id])) ||
        (!homeIn && desktopHome()) ||
        (!nativeIn && NATIVE_PARTS.some((id) => kept[id]));
    useEffect(() => {
        if (!open || !core || !session) return undefined;
        let alive = true;
        void readEngineHeard(session).then((heard) => {
            if (alive) setRead({ opening, session, status, heard });
        });
        return () => {
            alive = false;
        };
    }, [open, core, opening, session, status]);
    useEffect(() => {
        if (!open) return undefined;
        let alive = true;
        void readHome().then((read) => {
            if (alive) setHome({ opening, read });
        });
        void readNativeInfo().then((info) => {
            if (alive) setNative({ opening, info });
        });
        return () => {
            alive = false;
        };
    }, [open, opening]);

    const parts = useMemo(() => {
        if (!open) return [];
        const facts = gatherReportFacts({
            session,
            core,
            status: core && !session ? 'not connected' : status,
            detail,
            desktop: desktopEngine,
            heard: core && session ? (fresh ? fresh.heard : 'reading') : null,
            native: nativeIn ? native.info : null,
            logs: entries,
            homeUnknown: homeIn && home.read === 'unread',
        });
        return reportParts(facts);
    }, [open, core, session, status, detail, desktopEngine, fresh, native, nativeIn, home, homeIn, entries]);

    const patchPath = core ? (desktopEngine?.patch ?? null) : null;
    const report = useMemo(
        () => buildIssueReport({ title, whatHappened, parts: parts.filter((p) => kept[p.id]), known: { patch: patchPath } }),
        [title, whatHappened, parts, kept, patchPath],
    );

    const setPart = useCallback((id: ReportPartId, on: boolean) => {
        setKept((was) => {
            const next = { ...was, [id]: on };
            saveKept(next);
            return next;
        });
    }, []);
    const setAll = useCallback((on: boolean) => {
        const next = allParts(on);
        saveKept(next);
        setKept(next);
    }, []);
    const keptCount = REPORT_PART_IDS.filter((id) => kept[id]).length;

    const copyReport = useCallback(() => {
        void copyText(report.body).then((ok) => {
            setCopied(ok ? 'copied' : 'failed');
            window.setTimeout(() => setCopied(null), ok ? 1500 : 4000);
        });
    }, [report.body]);

    // Send opens the issue: in the desktop app by its opener (no popup, so no
    // wait can block it); in a browser in a tab reserved in the click, before
    // the clipboard is waited for. When it did not open, the dialog says so
    // and offers the issue as a link, and never says it opened. A report too
    // long for the link that could not be copied opens no issue at all: the
    // issue would be empty.
    const send = useCallback(async () => {
        const { body, url, long } = report;
        const started = opening;
        const mine = ++sends.current;
        const latest = () => mine === sends.current;
        const opener = desktopOpener();
        const tab = opener ? null : reserveTab();
        let copied: boolean | null = null;
        if (long) {
            setSent({ opening: started, body, copying: true });
            // Too long for the link: the clipboard carries it. Copy first,
            // while this page has the focus, then open the issue.
            copied = await copyText(body);
            if (!latest() || !copied) {
                // A newer Send opens its own issue; a report not copied would open an empty one.
                try {
                    tab?.close();
                } catch {
                    // Already gone.
                }
            }
            if (!latest()) return;
            if (!copied) {
                setSent({ opening: started, body, copying: false, copied: false, opened: false });
                return;
            }
        }
        let opened: boolean;
        if (opener) {
            try {
                await opener(url);
                opened = true;
            } catch {
                opened = false;
            }
        } else {
            opened = loadTab(tab, url);
        }
        if (latest()) setSent({ opening: started, body, copying: false, copied, opened });
    }, [report, opening]);

    // What the last Send did, in this opening, while the report is still the one it sent.
    const last = sent?.opening === opening && sent.body === report.body ? sent : null;
    const done = last && !last.copying ? last : null;
    const openLink = (
        <Hint {...HINTS.reportOpenIssue}>
            <a
                className="oj-btn oj-btn--secondary issue-open"
                href={report.url}
                target="_blank"
                rel="noopener noreferrer"
                onClick={(event) => {
                    if (!desktopOpener()) return;
                    event.preventDefault();
                    void openExternal(report.url);
                }}
            >
                Open the issue
            </a>
        </Hint>
    );

    // Desktop-only: whether the local NDJSON log directory can be revealed.
    const canReveal = useMemo(() => canRevealLogFile(), []);

    const sendHint = reading ? HINTS.reportReading : report.long ? HINTS.reportSendLong : HINTS.reportSend;

    return (
        <Modal open={open} onClose={close} ariaLabel="Report a problem" size="lg">
            <PanelHeader
                title="Report a problem"
                subtitle="Nothing leaves this device until you press Send."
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
                        rows={3}
                        placeholder="What did you do, and what went wrong?"
                    />
                </Field>

                <div className="issue-parts" role="group" aria-label="Include in the report">
                    <div className="issue-parts__all">
                        <Toggle checked={keptCount === REPORT_PART_IDS.length} onChange={setAll} label="All" hint={HINTS.reportAll} />
                        <StatusPill status={keptCount === REPORT_PART_IDS.length ? 'ok' : keptCount ? 'info' : 'idle'}>
                            {keptCount} of {REPORT_PART_IDS.length}
                        </StatusPill>
                    </div>
                    <div className="issue-parts__grid">
                        {REPORT_PART_IDS.map((id) => (
                            <Toggle key={id} checked={kept[id]} onChange={(on) => setPart(id, on)} label={REPORT_PART_NAMES[id]} hint={PART_HINTS[id]} />
                        ))}
                    </div>
                </div>

                {done?.copied === false ? (
                    <Callout variant="danger" title="Could not copy" role="status">
                        <span className="issue-send-result">
                            Select the report below and copy it.
                            {openLink}
                        </span>
                    </Callout>
                ) : done && !done.opened ? (
                    <Callout variant="warning" title="The issue did not open" role="status">
                        <span className="issue-send-result">
                            {done.copied && <StatusPill status="ok">Copied</StatusPill>}
                            {openLink}
                        </span>
                    </Callout>
                ) : (
                    report.long && (
                        <Callout variant={done?.copied ? 'success' : 'warning'} title={done?.copied ? 'Copied' : 'Too long for a link'} role="status">
                            {done?.copied ? 'Paste it into the issue that opened.' : 'Send copies it; you paste it into the issue.'}
                        </Callout>
                    )
                )}

                <CodeBlock className="issue-preview" maxHeight="280px" tabIndex={0} aria-label="The report, as it will be sent">
                    {report.body}
                </CodeBlock>
            </div>

            <footer className="issue-footer">
                <Button variant="ghost" onClick={copyReport} disabled={reading} hint={reading ? HINTS.reportReading : HINTS.reportCopy}>
                    Copy
                </Button>
                <span className="issue-footer__copied" role="status">
                    {copied === 'copied' ? <StatusPill status="ok">Copied</StatusPill> : copied === 'failed' ? <StatusPill status="bad">Could not copy</StatusPill> : null}
                </span>
                {canReveal && (
                    <Button variant="ghost" onClick={() => void revealLogFile()}>Reveal log file</Button>
                )}
                <span className="issue-footer__spacer" />
                <Button variant="primary" onClick={() => void send()} disabled={reading} hint={sendHint}>
                    Send
                </Button>
            </footer>
        </Modal>
    );
}
