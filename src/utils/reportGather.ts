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
import type { EngineHeard, InstalledPlugin, ReportFacts } from './reportParts';

/** Shown errors and warnings the report carries. */
export const TOAST_TAIL = 10;

/** What the computer says of itself beyond `navigator`. */
export interface NativeInfo {
    os: string | null;
    arch: string | null;
    installKind: string | null;
}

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
            const status = (await invoke('update_status')) as { platform?: string; arch?: string; install_kind?: string };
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
            const high = await data?.getHighEntropyValues?.(['architecture', 'bitness', 'platformVersion']);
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
 * or went while answering.
 */
export async function readEngineHeard(session: CoreSession): Promise<EngineHeard | null> {
    const facts = await readCoreFacts(session);
    if (facts.status !== 'live' || !facts.audioKnown) return null;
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
    let ownNodes = 0;
    for (const node of session.patch.nodes.values()) {
        const kind = session.kinds.get(node.kind);
        if (kind?.shipped || kind?.plugin) used.set(node.kind, (used.get(node.kind) ?? 0) + 1);
        else ownNodes++;
    }
    return { nodes: session.patch.nodes.size, wires: session.patch.wires.size, used: sortUsed(used), ownNodes };
}

function sortUsed(used: Map<string, number>): Array<[string, number]> {
    return [...used].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

/** The patch's shape on the browser engine: counts, and the node types in use. */
function browserPatchShape(): ReportFacts['patch'] {
    const { nodes, connections } = useGraphStore.getState();
    const used = new Map<string, number>();
    for (const node of nodes.values()) used.set(node.type, (used.get(node.type) ?? 0) + 1);
    return { nodes: nodes.size, wires: connections.size, used: sortUsed(used), ownNodes: 0 };
}

function shownToasts(): ReportFacts['errors']['toasts'] {
    let history: unknown[] = [];
    try {
        history = toast.getHistory();
    } catch {
        return [];
    }
    const shown: ReportFacts['errors']['toasts'] = [];
    for (const item of history) {
        const t = item as { type?: string; title?: unknown; description?: unknown };
        if ((t.type !== 'error' && t.type !== 'warning') || typeof t.title !== 'string') continue;
        shown.push({ type: t.type, text: typeof t.description === 'string' ? `${t.title}: ${t.description}` : t.title });
    }
    return shown.slice(-TOAST_TAIL);
}

/** What the reporter knows when it gathers. */
export interface GatherInput {
    session: CoreSession | null;
    core: boolean;
    status: CoreStatus | 'not connected';
    detail?: string;
    desktop?: DesktopEngineStatus;
    heard: EngineHeard | 'reading' | null;
    native: NativeInfo | null;
    logs: readonly LogEntry[];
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

    const facts: ReportFacts = {
        app: {
            version: snap.version,
            build: typeof __APP_BUILD__ !== 'undefined' && __APP_BUILD__ ? __APP_BUILD__ : null,
            channel: snap.channel,
            desktop,
            core,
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
            toasts: shownToasts(),
        },
        logs: input.logs,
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
