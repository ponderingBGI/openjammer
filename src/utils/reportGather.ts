/**
 * Gathers the facts an issue report is made of (`reportParts.ts`): from the
 * page's stores, the engine's answers (`audio`, `devices`, `notes`,
 * `plugins`, and the kinds and patch the session already holds) and, on the
 * desktop, the app's own `update_status` (OS, CPU, how it was installed).
 *
 * Everything is read on this computer; nothing is sent anywhere. The engine
 * is only asked, never told. Collaborators (`who`) are never read.
 */

import { toast } from 'sonner';
import { isTauri, getInvoke } from '../ai/tauri';
import type { CoreSession, CoreStatus } from '../core/CoreSession';
import { PROTOCOL_VERSION } from '../core/CoreSession';
import { inWebCore } from '../core/coreSwitch';
import { useCoreAudioSettings } from '../core/coreAudioSettings';
import { countKinds, readCoreFacts } from '../core/coreHealth';
import type { DesktopEngineStatus } from '../core/desktopEngine';
import type { Kind } from '../core/protocol';
import { useAudioStore } from '../store/audioStore';
import { useEngineHealthStore } from '../store/engineHealthStore';
import { useGraphStore } from '../store/graphStore';
import type { LogEntry } from '../store/logStore';
import { useMIDIStore } from '../store/midiStore';
import { pluginFaultCards } from '../store/pluginFaultStore';
import { useUpdatePreferences } from '../store/updatePreferencesStore';
import { gatherDiagnostics } from './diagnostics';
import { hasKnownHome, setKnownHome } from './redact';
import { ENGINE_READ_SECONDS, type EngineHeard, type InstalledPlugin, type ReportFacts } from './reportParts';

/** Shown errors and warnings the report carries. */
export const TOAST_TAIL = 10;

/** What the computer says of itself beyond `navigator`. */
export interface NativeInfo {
    os: string | null;
    arch: string | null;
    installKind: string | null;
}

/** Whether the redactor knows the home folder: `none` outside the desktop app, `unread` when the app did not say it. */
export type HomeRead = 'known' | 'unread' | 'none';

/**
 * Ask the desktop app for the home folder and give it to the redactor, so it
 * and the user's name are taken out of every part. Never reported itself.
 * Never throws; waits at most {@link ENGINE_READ_SECONDS}.
 */
export async function readHome(): Promise<HomeRead> {
    const tauriPath = (window as unknown as { __TAURI__?: { path?: { homeDir?: () => Promise<string> } } }).__TAURI__?.path;
    if (!tauriPath?.homeDir) return 'none';
    let asked: Promise<string>;
    try {
        asked = tauriPath.homeDir();
    } catch {
        return hasKnownHome() ? 'known' : 'unread';
    }
    const home = await within(asked, ENGINE_READ_SECONDS * 1000, null);
    if (typeof home === 'string' && home) {
        setKnownHome(home);
        return 'known';
    }
    return hasKnownHome() ? 'known' : 'unread';
}

/** Resolve `promise`, or `fallback` once `ms` have passed. */
export function within<T, F>(promise: Promise<T>, ms: number, fallback: F): Promise<T | F> {
    return new Promise((resolve) => {
        const timer = setTimeout(() => resolve(fallback), ms);
        promise.then(
            (value) => {
                clearTimeout(timer);
                resolve(value);
            },
            () => {
                clearTimeout(timer);
                resolve(fallback);
            },
        );
    });
}

/**
 * Error and warning toast titles whose words are fixed in the code, so they
 * can carry no file, patch or plugin name. Any other toast is counted, not
 * quoted; a description is never quoted.
 */
export const SAFE_TOAST_TITLES: ReadonlySet<string> = new Set([
    'A looper did not take it',
    'Audio context not available',
    'Audio system not available',
    'Cannot create crop from existing virtual item',
    'Could not start audio',
    'Failed to create virtual sample',
    'Failed to delete item',
    'Failed to empty trash',
    'Failed to import workflow. Please check the file format.',
    'Failed to load audio file',
    'Failed to save recording to library',
    'Failed to save recording',
    'File System Access API is not supported in this browser. Use Chrome or Edge for local project folders.',
    'File System Access API not supported. Please use Chrome or Edge.',
    'File not found - it may have been moved or deleted',
    'File not found',
    'No project open. Create or open a project first.',
    'Not saved: the engine is not connected',
    'Preview failed - file may be corrupted',
    'Project exported, except some plugin settings',
    'Recording not found',
    'Saved, except some plugins',
    'Sound stopped',
    'Source file must be in library to save crop',
    'Source file not found in library',
    'The engine could not be started',
    'The engine is not connected yet. Import again once it plays.',
    'The engine is not connected, so there is nothing to export yet.',
    'The project could not be opened',
    'Your rig could not be added',
]);

/** The OS family and version a user agent names. */
export function osFromAgent(agent: string, platform: string): string {
    const windows = /Windows NT ([\d.]+)/.exec(agent);
    if (windows) return `Windows (NT ${windows[1]})`;
    const ios = /(?:iPhone|iPad).*? OS ([\d_]+)/.exec(agent);
    if (ios) return `iOS ${ios[1]!.replace(/_/g, '.')}`;
    const mac = /Mac OS X ([\d_.]+)/.exec(agent);
    if (mac) return `macOS ${mac[1]!.replace(/_/g, '.')}`;
    const android = /Android ([\d.]+)/.exec(agent);
    if (android) return `Android ${android[1]}`;
    if (/CrOS/.test(agent)) return 'ChromeOS';
    if (/Linux/.test(agent)) return 'Linux';
    return platform || 'unknown';
}

interface AgentData {
    platform?: string;
    getHighEntropyValues?: (hints: string[]) => Promise<{ architecture?: string; bitness?: string; platformVersion?: string; platform?: string }>;
}

/**
 * Ask the desktop app (`update_status`) or the browser (`userAgentData`)
 * what OS and CPU this is. Never throws; `null` fields when nobody says.
 */
export async function readNativeInfo(): Promise<NativeInfo> {
    const info: NativeInfo = { os: null, arch: null, installKind: null };
    const invoke = getInvoke();
    if (invoke) {
        try {
            const status = (await within(invoke('update_status'), ENGINE_READ_SECONDS * 1000, {})) as { platform?: string; arch?: string; install_kind?: string };
            info.os = status.platform && status.platform !== 'unknown' ? status.platform : null;
            info.arch = status.arch ?? null;
            info.installKind = status.install_kind ?? null;
        } catch {
            // An older app, or a refusal: the user agent still says the OS.
        }
    }
    if (!info.arch && typeof navigator !== 'undefined') {
        const data = (navigator as Navigator & { userAgentData?: AgentData }).userAgentData;
        try {
            const asked = data?.getHighEntropyValues?.(['architecture', 'bitness', 'platformVersion']);
            const high = asked ? await within(asked, ENGINE_READ_SECONDS * 1000, undefined) : undefined;
            if (high?.architecture) info.arch = `${high.architecture}${high.bitness ? `-${high.bitness}` : ''}`;
            if (!info.os && high?.platform && high.platformVersion) info.os = `${high.platform} ${high.platformVersion}`;
        } catch {
            // Not offered: the user agent is all there is.
        }
    }
    return info;
}

/**
 * Ask the engine what the report says of it. `null` when it is not connected,
 * or went while answering; `'silent'` when it did not answer within
 * `seconds`. What it refused stays unknown, and the rest is still given.
 */
export async function readEngineHeard(session: CoreSession, seconds = ENGINE_READ_SECONDS): Promise<EngineHeard | 'silent' | null> {
    return within(askEngine(session), seconds * 1000, 'silent' as const);
}

async function askEngine(session: CoreSession): Promise<EngineHeard | null> {
    const facts = await readCoreFacts(session);
    if (facts.status !== 'live') return null;
    const devices = await session.devices();
    if (session.status !== 'live') return null;
    const plugins = facts.plugins?.map((p) => {
        const plugin = session.kinds.get(p.kind)?.plugin;
        // A running plugin's line ends with its name; a stopped one's with why.
        const said = p.state === 'running' || p.state === 'starting' ? p.said || null : null;
        return { ...p, name: plugin?.name ?? said, format: plugin?.format ?? p.kind.split('.')[0] ?? null };
    }) ?? null;
    return { audio: facts.audio, audioKnown: facts.audioKnown, input: facts.input, devices, notes: facts.notes, plugins, pluginLatency: facts.pluginLatency };
}

/** The plugins `kinds` found, by name. */
export function installedPlugins(kinds: ReadonlyMap<string, Kind>): InstalledPlugin[] {
    const found: InstalledPlugin[] = [];
    for (const kind of kinds.values()) {
        if (kind.plugin) found.push({ name: kind.plugin.name, vendor: kind.plugin.vendor, format: kind.plugin.format, installed: kind.plugin.installed !== false });
    }
    return found.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * The patch's shape on the core: counts, and the kinds in use. Kinds of the
 * person's own (neither shipped nor a plugin) are counted, not named: their
 * names are the person's work.
 */
export function corePatchShape(session: CoreSession): ReportFacts['patch'] {
    const used = new Map<string, number>();
    const own = new Set<string>();
    let ownNodes = 0;
    for (const node of session.patch.nodes.values()) {
        const kind = session.kinds.get(node.kind);
        if (kind?.shipped || kind?.plugin) used.set(node.kind, (used.get(node.kind) ?? 0) + 1);
        else {
            ownNodes++;
            own.add(node.kind);
        }
    }
    return { nodes: session.patch.nodes.size, wires: session.patch.wires.size, used: sortUsed(used), ownNodes, ownKinds: own.size };
}

function sortUsed(used: Map<string, number>): Array<[string, number]> {
    return [...used].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

/** The patch's shape on the browser engine: counts, and the node types in use. */
function browserPatchShape(): ReportFacts['patch'] {
    const { nodes, connections } = useGraphStore.getState();
    const used = new Map<string, number>();
    for (const node of nodes.values()) used.set(node.type, (used.get(node.type) ?? 0) + 1);
    return { nodes: nodes.size, wires: connections.size, used: sortUsed(used), ownNodes: 0, ownKinds: 0 };
}

function shownToasts(): { toasts: ReportFacts['errors']['toasts']; leftOut: number } {
    let history: unknown[] = [];
    try {
        history = toast.getHistory();
    } catch {
        return { toasts: [], leftOut: 0 };
    }
    const shown: ReportFacts['errors']['toasts'] = [];
    let leftOut = 0;
    for (const item of history) {
        const t = item as { type?: string; title?: unknown };
        if (t.type !== 'error' && t.type !== 'warning') continue;
        if (typeof t.title === 'string' && SAFE_TOAST_TITLES.has(t.title)) shown.push({ type: t.type, text: t.title });
        else leftOut++;
    }
    const kept = shown.slice(-TOAST_TAIL);
    return { toasts: kept, leftOut };
}

/** What the reporter knows when it gathers. */
export interface GatherInput {
    session: CoreSession | null;
    core: boolean;
    status: CoreStatus | 'not connected';
    detail?: string;
    desktop?: DesktopEngineStatus;
    heard: EngineHeard | 'reading' | 'silent' | null;
    native: NativeInfo | null;
    logs: readonly LogEntry[];
    /** The desktop app could not say the home folder (`readHome`). */
    homeUnknown?: boolean;
}

/** Gather every fact of the report from the page and what was read. */
export function gatherReportFacts(input: GatherInput): ReportFacts {
    const snap = gatherDiagnostics();
    const nav = typeof navigator !== 'undefined' ? (navigator as Navigator & { deviceMemory?: number }) : undefined;
    const audio = useAudioStore.getState();
    const chosen = useCoreAudioSettings.getState().remembered;
    const health = useEngineHealthStore.getState();
    const desktop = isTauri();
    const session = input.session;
    const kinds = session?.kinds ?? new Map<string, Kind>();
    const core = input.core;
    const shown = shownToasts();

    const facts: ReportFacts = {
        app: {
            version: snap.version,
            build: typeof __APP_BUILD__ !== 'undefined' && __APP_BUILD__ ? __APP_BUILD__ : null,
            channel: snap.channel,
            desktop,
            core,
            inPage: core && inWebCore(),
            executor: snap.executor,
            installKind: input.native?.installKind ?? null,
            updateChannel: desktop ? useUpdatePreferences.getState().updateChannel : null,
        },
        system: {
            os: input.native?.os ?? osFromAgent(snap.userAgent, snap.platform),
            arch: input.native?.arch ?? null,
            userAgent: snap.userAgent,
            crossOriginIsolated: snap.crossOriginIsolated,
            cores: nav?.hardwareConcurrency || null,
            memoryGb: nav?.deviceMemory || null,
            language: nav?.language || null,
        },
        engine: {
            status: core ? input.status : null,
            protocol: PROTOCOL_VERSION,
            detail: core ? input.detail : undefined,
            desktop: core ? input.desktop : undefined,
            health: { state: health.health, reason: health.reason },
        },
        heard: core ? input.heard : null,
        kinds: kinds.size ? countKinds(kinds) : null,
        installed: installedPlugins(kinds),
        patch: core ? (session ? corePatchShape(session) : null) : browserPatchShape(),
        settings: {
            lowLatency: audio.audioConfig.lowLatencyMode,
            lowLatencyChosen: audio.lowLatencyUserSet,
            latencyHint: core ? null : String(audio.audioConfig.latencyHint),
            chosenLatencyMs: chosen?.latencyMs ?? null,
            chosenRate: chosen?.rate ?? null,
            chosenOutput: chosen?.device ?? null,
            chosenInput: chosen?.input ?? null,
            keyboardMode: audio.currentMode,
        },
        errors: {
            pluginFaults: pluginFaultCards().map((c) => ({ pluginName: c.pluginName, kind: c.kind, count: c.count })),
            toasts: shown.toasts,
            toastsLeftOut: shown.leftOut,
        },
        logs: input.logs,
        homeUnknown: input.homeUnknown === true,
    };
    if (!core) {
        const m = audio.audioMetrics;
        facts.browserAudio = {
            running: m.running,
            device: audio.deviceInfo.deviceLabel || null,
            usb: audio.deviceInfo.isUSBAudioInterface,
            rate: m.sampleRate,
            outputMs: m.totalLatency,
            roundTripMs: m.estimatedRoundTrip,
            bufferFrames: m.bufferFrames,
        };
        facts.browserMidi = [...useMIDIStore.getState().inputs.values()].filter((d) => d.state === 'connected').map((d) => d.name);
    }
    return facts;
}
