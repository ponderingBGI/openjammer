/**
 * The parts of an issue report: everything about the person's setup that can
 * help find a problem, each as one named part they can leave out.
 *
 * Pure: {@link reportParts} turns facts already gathered (`reportGather.ts`)
 * into lines, and {@link cleanReportText} is run over every line, so what the
 * preview shows is exactly what is sent. The rule is to say more rather than
 * less about the setup (device, MIDI and plugin names are in), and never
 * anything of the person's work or accounts: no keys or tokens, no patch or
 * song content, no audio, no file contents, no collaborators' names. Paths in
 * the home folder are written from `~`.
 */

import type { CoreStatus } from '../core/CoreSession';
import type { CoreAudio, CoreDevice, CoreInput, CorePlugin } from '../core/coreLive';
import type { CoreKindCounts, CoreNotesCount } from '../core/coreHealth';
import type { DesktopEngineStatus } from '../core/desktopEngine';
import type { LogEntry } from '../store/logStore';
import { capLines, COMMON_WORDS, maskName, redactSecrets, redactText, redactValue, textPattern } from './redact';

/** How long the reporter waits for the engine before saying it did not answer. */
export const ENGINE_READ_SECONDS = 5;

/**
 * What stands for free text not made of fixed words (the engine's
 * connection detail and reason, what a plugin said, log lines) when the
 * desktop app could not read the home folder: such text could carry the
 * user's name, which could then not be taken out. Device, MIDI and plugin
 * names stay (their hints say they can carry a name); the browser engine's
 * health reasons and the errors shown are fixed words, and stay too.
 */
const UNREAD = 'left out: the home folder could not be read';

/** The parts, in the order the report gives them. */
export const REPORT_PART_IDS = ['app', 'system', 'engine', 'audio', 'midi', 'plugins', 'kinds', 'patch', 'settings', 'errors', 'log'] as const;

export type ReportPartId = (typeof REPORT_PART_IDS)[number];

/** Each part's short name: the switch's label and the report's heading. */
export const REPORT_PART_NAMES: Record<ReportPartId, string> = {
    app: 'App',
    system: 'System',
    engine: 'Engine',
    audio: 'Audio',
    midi: 'MIDI',
    plugins: 'Plugins',
    kinds: 'Kinds',
    patch: 'Patch shape',
    settings: 'Settings',
    errors: 'Recent errors',
    log: 'Log',
};

/** One part as the report gives it. */
export interface ReportPart {
    id: ReportPartId;
    name: string;
    lines: string[];
}

/** Recent log entries the Log part carries. */
export const LOG_TAIL = 80;
/** Warnings and errors the Recent errors part carries. */
export const ERROR_TAIL = 20;
/** Plugins found on the computer listed by name; the rest are counted. */
export const INSTALLED_LISTED = 150;

/** What the engine answered for this opening of the reporter. */
export interface EngineHeard {
    /** `null` when the patch plays on no sound card, or `audio` was not answered. */
    audio: CoreAudio | null;
    audioKnown: boolean;
    input: CoreInput | null;
    devices: { outputs: CoreDevice[]; inputs: CoreDevice[] } | null;
    notes: CoreNotesCount | null;
    /** The patch's plugin nodes, with the plugin's name and format from its kind. */
    plugins: Array<CorePlugin & { name: string | null; format: string | null }> | null;
    pluginLatency: number;
}

/** A plugin found on the computer, from `kinds`. */
export interface InstalledPlugin {
    name: string;
    vendor: string;
    format: string;
    installed: boolean;
}

/** Everything the parts are made from. */
export interface ReportFacts {
    app: {
        version: string;
        build: string | null;
        channel: 'dev' | 'canary' | 'stable';
        desktop: boolean;
        /** The engine is the core (`oj serve`); otherwise the browser's own. */
        core: boolean;
        /** The core runs in this browser page (`?core=web`, a browser's default), not behind a door. */
        inPage?: boolean;
        executor: string;
        installKind: string | null;
        updateChannel: string | null;
    };
    system: {
        os: string;
        arch: string | null;
        userAgent: string;
        crossOriginIsolated: boolean;
        cores: number | null;
        memoryGb: number | null;
        language: string | null;
    };
    engine: {
        /** The core's connection (`not connected` when the page has no session); `null` on the browser's engine. */
        status: CoreStatus | 'not connected' | null;
        protocol: number;
        detail?: string;
        desktop?: DesktopEngineStatus;
        health: { state: string; reason: string };
    };
    /** `'reading'` while this opening's read is out, `'silent'` when it did not answer in time; `null` when there is no engine to ask. */
    heard: EngineHeard | 'reading' | 'silent' | null;
    /** On the browser's engine: what it measures. */
    browserAudio?: { running: boolean; device: string | null; usb: boolean; rate: number; outputMs: number; roundTripMs: number; bufferFrames: number | null };
    /** On the browser's engine: the MIDI inputs the browser sees. */
    browserMidi?: string[];
    kinds: CoreKindCounts | null;
    installed: InstalledPlugin[];
    /** `ownNodes` nodes of `ownKinds` kinds of the person's own: counted, never named. */
    patch: { nodes: number; wires: number; used: Array<[kind: string, count: number]>; ownNodes: number; ownKinds: number } | null;
    settings: {
        lowLatency: boolean;
        lowLatencyChosen: boolean;
        latencyHint: string | null;
        chosenLatencyMs: number | null;
        chosenRate: number | null;
        chosenOutput: string | null;
        chosenInput: string | null;
        keyboardMode: number;
    };
    errors: {
        pluginFaults: Array<{ pluginName: string; kind: string; count: number }>;
        /** Errors and warnings shown whose words are safe by construction (a fixed list of titles, `reportGather.ts`). */
        toasts: Array<{ type: string; text: string }>;
        /** Errors and warnings shown whose words could name the person's files or patch: counted, left out. */
        toastsLeftOut: number;
    };
    logs: readonly LogEntry[];
    /** In the desktop app, the home folder could not be read: log lines, which could carry the user's name, are left out. */
    homeUnknown?: boolean;
}

/** What the report knows that must not reach it: the patch the engine serves. */
export interface KnownPrivate {
    patch?: string | null;
    /** Words the report itself uses, kept as free words when they are also the user's or the patch's name. */
    words?: ReadonlySet<string>;
}

const SEP = String.raw`(?:\\{1,4}|/|%2[fF]|%5[cC])`;

function pathPattern(path: string): RegExp {
    const parts = path.split(/[\\/]+/).filter(Boolean).map((p) => textPattern(p));
    return new RegExp(`${/^[\\/]/.test(path) ? SEP : ''}${parts.join(SEP)}(?![\\p{L}\\p{N}])`, 'giu');
}

/**
 * Take the patch out of a line: its path and its folder become `<the patch>`
 * and `<the patch’s folder>`, in any encoding. Its name (a song or a backup
 * beside it shares the name) becomes `<the patch>` by the rule of
 * {@link maskName}: always as `<name>.<ext>` or in a path or a file name,
 * whatever its length, and as a free word when it is not one the report uses.
 */
export function hidePatch(text: string, patch: string, words: ReadonlySet<string> = COMMON_WORDS): string {
    const trimmed = patch.replace(/[\\/]+$/, '');
    if (!trimmed) return text;
    const cut = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
    const dir = cut > 0 ? trimmed.slice(0, cut) : '';
    const file = trimmed.slice(cut + 1);
    const stem = file.replace(/\.[^.]+$/, '');
    let out = text.replace(pathPattern(trimmed), '<the patch>');
    const homeOnly = /^(?:[a-z]:)?[\\/]+(?:users|home)[\\/]+[^\\/]+$/i.test(dir);
    if (!homeOnly && dir.split(/[\\/]+/).filter(Boolean).length > 1) out = out.replace(pathPattern(dir), '<the patch’s folder>');
    return maskName(out, stem, '<the patch>', words, false);
}

// An audio or MIDI file of the person's: after a separator (spaces allowed),
// or as one word.
const MEDIA_EXT = 'wav|wave|mp3|flac|aif|aiff|aifc|ogg|oga|opus|m4a|aac|wma|caf|w64|rf64|mid|midi|sf2|sfz';
const MEDIA_IN_PATH = new RegExp(String.raw`(?<=[\\/])[^\\/\r\n"'<>|*?]{1,128}?\.(?:${MEDIA_EXT})(?![\p{L}\p{N}])`, 'giu');
const MEDIA_WORD = new RegExp(String.raw`(?<=^|[\s"'(\[{=:,])[^\s\\/"'<>|*?]{1,128}\.(?:${MEDIA_EXT})(?![\p{L}\p{N}])`, 'giu');

/**
 * What every line of a report goes through: the patch's path and name out,
 * then the shared redactor with home folders written from `~` (keys, tokens,
 * names, LAN addresses), then the person's own audio and MIDI file names,
 * which become `<a file>`.
 */
export function cleanReportText(text: string, known: KnownPrivate = {}): string {
    const words = known.words ?? COMMON_WORDS;
    // Secrets go before the patch's name, so a patch named like a label
    // (`Token.oj`) cannot hide that label from them.
    const secretless = redactSecrets(capLines(text));
    const unpatched = known.patch ? hidePatch(secretless, known.patch, words) : secretless;
    return redactText(unpatched, { home: 'tilde', words }).replace(MEDIA_IN_PATH, '<a file>').replace(MEDIA_WORD, '<a file>');
}

/**
 * The fixed text of a report: its words are the report's own, so a user or a
 * patch named like one of them keeps it as a free word.
 */
const REPORT_TEXT =
    'OpenJammer Runs as desktop app browser page this Engine the core executor Update channel OS CPU threads Memory at least GB ' +
    'Language Cross origin isolated User agent protocol not connected Desktop engine restarted times since it last ran well ' +
    'gave up after restarts attempt of Safe Mode reading did not answer in Output Buffer frames a period ahead Latency asked ' +
    'none null device Hz no sound card say Input open Round trip Dropouts silence longest request Muted sounding unknown ' +
    'recording transports rolling Outputs found Inputs found in use default ch channels USB interface running Notes taken ' +
    'late most waiting In the patch latency blocks confined hosts Found on this computer missing by more Offered shipped ' +
    'plugin kinds others your own Nodes Wires used Low latency on off chosen hint rate output input Keyboard mode editing ' +
    'playing keyboard Plugin Shown left out their words can name files Log entries ms';

/** The words a report uses: its fixed text, its parts' names, and the ids of the kinds in use. */
export function reportWords(facts: Pick<ReportFacts, 'patch'>): ReadonlySet<string> {
    const words = new Set(COMMON_WORDS);
    const add = (text: string) => {
        for (const w of text.toLowerCase().split(/[^\p{L}\p{N}]+/u)) if (w) words.add(w);
    };
    add(REPORT_TEXT);
    add(Object.values(REPORT_PART_NAMES).join(' '));
    for (const [kind] of facts.patch?.used ?? []) {
        words.add(kind.toLowerCase());
        add(kind);
    }
    return words;
}

/** Keep a line from mentioning someone or linking an issue once posted: `@name` and `#12` get a zero-width space. */
export function breakMentions(text: string): string {
    return text.replace(/@(?=[A-Za-z0-9_-])/g, '@\u200b').replace(/#(?=\d)/g, '#\u200b');
}

const ms = (value: number) => `${value.toFixed(1)} ms`;
const yes = (value: boolean) => (value ? 'yes' : 'no');
const quoted = (name: string) => `“${name}”`;

/**
 * Messages that name one of the person's files (logged through the console:
 * `libraryStore.ts`, `audioMetadata.ts`, `projectStore.ts`), the file's name
 * between the given text and the end. The name becomes `<a file>`, whatever
 * its extension or spaces.
 */
const FILE_MESSAGES: readonly RegExp[] = [
    /^(\[Library\] (?:Waveform failed for|Failed to process) )(.+?)(:(?: |$)[\s\S]*)$/,
    /^(Failed to parse metadata for )(.+?)(:(?: |$)[\s\S]*)$/,
    /^(\[ProjectStore\] Blocked potentially unsafe audio file path: )([\s\S]+)()$/,
];

/** The library's summary of a scan (`libraryStore.ts`): its count is kept, the files it lists are not. */
const FILE_SUMMARY = /^(\[Library\] \d+ files? failed to process:)[\s\S]*$/;

/** A message with the person's file names out; `listed` when it listed files, so its fields go too. */
function hideFileNames(message: string): { message: string; listed: boolean } {
    const summary = FILE_SUMMARY.exec(message);
    if (summary) return { message: `${summary[1]} <the files left out>`, listed: true };
    for (const re of FILE_MESSAGES) {
        const m = re.exec(message);
        if (m) return { message: `${m[1]}<a file>${m[3]}`, listed: false };
    }
    return { message, listed: false };
}

/** One log entry as a line. */
export function formatLogEntry(e: LogEntry): string {
    const ts = new Date(e.ts).toISOString().slice(11, 23);
    const { message, listed } = hideFileNames(e.message);
    const fields = e.fields !== undefined && !listed ? ` ${JSON.stringify(redactValue(e.fields, { home: 'tilde' }))}` : '';
    const corr = e.corr !== undefined ? ` #${e.corr}` : '';
    return `${ts} ${e.level.padEnd(5)} ${e.scope}: ${message}${fields}${corr}`;
}

const READING = ['- Reading the engine…'];
const SILENT = [`- The engine did not answer in ${ENGINE_READ_SECONDS} s`];

function appLines(f: ReportFacts): string[] {
    const a = f.app;
    return [
        `- OpenJammer: ${a.version} (${a.channel})${a.build ? `, build ${a.build}` : ''}`,
        `- Runs as: ${a.desktop ? 'desktop app' : 'browser page'}${a.installKind ? ` (${a.installKind})` : ''}`,
        `- Engine: ${a.core ? (a.inPage ? 'the core, in this browser page' : 'the core') : 'the browser engine'}; executor ${a.executor}`,
        ...(a.updateChannel ? [`- Update channel: ${a.updateChannel}`] : []),
    ];
}

function systemLines(f: ReportFacts): string[] {
    const s = f.system;
    return [
        `- OS: ${s.os}${s.arch ? `, ${s.arch}` : ''}`,
        ...(s.cores ? [`- CPU threads: ${s.cores}`] : []),
        ...(s.memoryGb ? [`- Memory: at least ${s.memoryGb} GB`] : []),
        ...(s.language ? [`- Language: ${s.language}`] : []),
        `- Cross-origin isolated: ${s.crossOriginIsolated}`,
        `- User agent: ${s.userAgent}`,
    ];
}

function engineLines(f: ReportFacts): string[] {
    const e = f.engine;
    if (e.status === null) return [`- Engine: the browser engine, ${e.health.state.toLowerCase()}${e.health.reason ? ` (${e.health.reason})` : ''}`];
    const lines = [e.status === 'not connected' ? '- Engine: the core, not connected' : `- Engine: the core, protocol ${e.protocol}, ${e.status}${e.detail ? ` (${f.homeUnknown ? UNREAD : e.detail})` : ''}`];
    const d = e.desktop;
    if (d) {
        const more =
            d.state === 'running'
                ? `, restarted ${d.restarts} times since it last ran well`
                : d.state === 'gave-up'
                  ? `, gave up after ${d.attempts} restarts`
                  : d.state === 'restarting'
                    ? `, attempt ${d.attempt} of ${d.maxAttempts}`
                    : '';
        const safe = (d.state === 'running' || d.state === 'gave-up') && d.safe ? ', Safe Mode' : '';
        lines.push(`- Desktop engine: ${d.state}${more}${safe}`);
    }
    if (f.heard === 'reading') lines.push('- Engine: reading…');
    if (f.heard === 'silent') lines.push(`- Engine: did not answer in ${ENGINE_READ_SECONDS} s`);
    return lines;
}

function deviceList(label: string, devices: CoreDevice[]): string[] {
    if (!devices.length) return [`- ${label}: none found`];
    return [
        `- ${label}:`,
        ...devices.map((d) => `  - ${quoted(d.name)}${d.current ? ' (in use)' : ''}${d.isDefault ? ' (default)' : ''}, ${d.channels} ch, ${d.rate} Hz`),
    ];
}

function audioLines(f: ReportFacts): string[] {
    if (f.heard === 'reading') return READING;
    if (f.heard === 'silent') return SILENT;
    if (f.heard) {
        const { audio, input, devices } = f.heard;
        const lines: string[] = [];
        if (audio && audio.device !== 'null') {
            lines.push(
                `- Output: ${quoted(audio.device)}, ${audio.rate} Hz, ${audio.channels} channels`,
                `- Buffer: ${audio.period} frames a period, ${audio.ahead} frames ahead`,
                `- Latency: ${ms(audio.latencyMs)}${audio.askedMs !== null ? ` (asked ${ms(audio.askedMs)})` : ''}`,
            );
        } else if (audio) {
            lines.push(`- Output: none (the null device), ${audio.rate} Hz, ${ms(audio.latencyMs)}`);
        } else {
            lines.push(f.heard.audioKnown ? '- Output: no sound card' : '- Output: the engine did not say');
        }
        if (input) {
            lines.push(`- Input: ${quoted(input.device)}, ${input.rate} Hz, ${input.channels} channels, ${ms(input.latencyMs)}, ${input.dropped} frames dropped`);
            if (audio) lines.push(`- Round trip: ${ms(audio.latencyMs + input.latencyMs)}`);
        } else if (f.heard.audioKnown) {
            lines.push('- Input: none open');
        }
        if (audio) {
            const silentMs = audio.rate ? (audio.silent / audio.rate) * 1000 : 0;
            lines.push(
                `- Dropouts: ${audio.underruns} (${ms(silentMs)} of silence, longest ${audio.longest} frames); longest request ${ms(audio.heldMs)}`,
                `- Muted: ${yes(audio.muted)}; sounding: ${audio.sounding === null ? 'unknown' : yes(audio.sounding)}; recording ${audio.recording}; transports rolling ${audio.rolling}`,
            );
        }
        if (devices) lines.push(...deviceList('Outputs found', devices.outputs), ...deviceList('Inputs found', devices.inputs));
        return lines;
    }
    if (f.browserAudio) {
        const b = f.browserAudio;
        return [
            `- Output: ${b.device ? quoted(b.device) : 'the browser default'}${b.usb ? ' (USB interface)' : ''}, ${b.rate} Hz, ${b.running ? 'running' : 'not running'}`,
            `- Latency: ${ms(b.outputMs)} out, ${ms(b.roundTripMs)} round trip`,
            `- Buffer: ${b.bufferFrames === null ? 'the device period' : `${b.bufferFrames} frames`}`,
        ];
    }
    return ['- No engine to ask'];
}

function midiLines(f: ReportFacts): string[] {
    if (f.heard === 'reading') return READING;
    if (f.heard === 'silent') return SILENT;
    if (f.heard) {
        const n = f.heard.notes;
        if (!n) return ['- The engine did not say'];
        const names = n.midiNames ?? [];
        return [
            `- Inputs found: ${n.midiInputs}`,
            ...names.map((name) => `  - ${quoted(name)}`),
            `- Notes: ${n.taken} taken, ${n.late} late (at most ${ms(n.mostLateMs)}), ${n.waiting} waiting`,
        ];
    }
    if (f.browserMidi) return [`- Inputs found: ${f.browserMidi.length}`, ...f.browserMidi.map((name) => `  - ${quoted(name)}`)];
    return ['- No engine to ask'];
}

function pluginLines(f: ReportFacts): string[] {
    const lines: string[] = [];
    if (f.heard === 'reading') lines.push(...READING);
    else if (f.heard === 'silent') lines.push(...SILENT);
    else if (f.heard?.plugins) {
        const nodes = f.heard.plugins;
        lines.push(`- In the patch: ${nodes.length}${nodes.length ? `; patch latency ${f.heard.pluginLatency} frames` : ''}`);
        for (const p of nodes) {
            const name = p.name ?? p.kind;
            const why = p.state === 'stopped' || p.state === 'missing' || p.state === 'held' ? (p.said && p.said !== name ? `: ${f.homeUnknown ? `(${UNREAD})` : p.said}` : '') : '';
            lines.push(`  - ${quoted(name)}${p.format ? ` (${p.format})` : ''}: ${p.state}${why}; latency ${p.latency} frames, ${p.late} late blocks${p.confined ? ', confined' : ''}`);
        }
    } else if (f.heard) {
        lines.push('- In the patch: the engine did not say');
    } else if (!f.app.core) {
        lines.push('- The browser engine hosts no plugins');
    }
    if (f.installed.length) {
        const byFormat = new Map<string, number>();
        for (const p of f.installed) byFormat.set(p.format, (byFormat.get(p.format) ?? 0) + 1);
        const formats = [...byFormat].map(([format, count]) => `${format} ${count}`).join(', ');
        lines.push(`- Found on this computer: ${f.installed.length} (${formats})`);
        for (const p of f.installed.slice(0, INSTALLED_LISTED)) {
            lines.push(`  - ${quoted(p.name)}${p.vendor ? ` by ${p.vendor}` : ''} (${p.format})${p.installed ? '' : ', missing'}`);
        }
        if (f.installed.length > INSTALLED_LISTED) lines.push(`  - and ${f.installed.length - INSTALLED_LISTED} more`);
    } else if (f.app.core && f.kinds) {
        lines.push('- Found on this computer: none');
    }
    return lines.length ? lines : ['- None'];
}

function kindLines(f: ReportFacts): string[] {
    const lines: string[] = [];
    if (f.kinds) lines.push(`- Offered: ${f.kinds.shipped} shipped, ${f.kinds.plugins} plugin kinds, ${f.kinds.other} others`);
    if (f.patch?.used.length) {
        lines.push('- In use:');
        for (const [kind, count] of f.patch.used) lines.push(`  - ${kind} ×${count}`);
    }
    if (f.patch?.ownNodes) lines.push(`  - kinds of your own ×${f.patch.ownNodes}`);
    return lines.length ? lines : ['- Not known yet'];
}

function patchLines(f: ReportFacts): string[] {
    const p = f.patch;
    if (!p) return ['- No patch open'];
    return [`- Nodes: ${p.nodes}`, `- Wires: ${p.wires}`, `- Kinds used: ${p.used.length + p.ownKinds}`];
}

function settingsLines(f: ReportFacts): string[] {
    const s = f.settings;
    return [
        `- Low latency: ${s.lowLatency ? 'on' : 'off'}${s.lowLatencyChosen ? ' (chosen)' : ''}`,
        ...(s.latencyHint ? [`- Browser latency hint: ${s.latencyHint}`] : []),
        ...(f.app.desktop && f.app.core
            ? [
                  `- Chosen latency: ${s.chosenLatencyMs === null ? 'the engine default' : `${s.chosenLatencyMs} ms`}`,
                  `- Chosen rate: ${s.chosenRate === null ? 'the device’s own' : `${s.chosenRate} Hz`}`,
                  `- Chosen output: ${s.chosenOutput === null ? 'the default' : quoted(s.chosenOutput)}`,
                  `- Chosen input: ${s.chosenInput === null ? 'none' : quoted(s.chosenInput)}`,
              ]
            : []),
        `- Keyboard mode: ${s.keyboardMode === 1 ? '1 (editing)' : `${s.keyboardMode} (playing a keyboard)`}`,
    ];
}

function errorLines(f: ReportFacts): string[] {
    const lines: string[] = [];
    const d = f.engine.desktop;
    if (d && (d.state === 'restarting' || d.state === 'gave-up')) lines.push(`- Engine ${d.state === 'gave-up' ? 'gave up' : 'restarting'}: ${f.homeUnknown ? `(reason ${UNREAD})` : d.reason}`);
    if (f.engine.status === null && (f.engine.health.state === 'DEAD' || f.engine.health.state === 'DEGRADED')) {
        lines.push(`- Engine ${f.engine.health.state.toLowerCase()}: ${f.engine.health.reason || 'no reason given'}`);
    }
    for (const fault of f.errors.pluginFaults) lines.push(`- Plugin ${quoted(fault.pluginName)}: ${fault.kind} ×${fault.count}`);
    for (const toast of f.errors.toasts) lines.push(`- Shown (${toast.type}): ${toast.text}`);
    if (f.errors.toastsLeftOut) lines.push(`- ${f.errors.toastsLeftOut} more ${f.errors.toastsLeftOut === 1 ? 'error' : 'errors'} shown, left out: their words can name your files`);
    if (f.homeUnknown) {
        lines.push(`- Log lines ${HOME_UNKNOWN}`);
    } else {
        const logged = f.logs.filter((e) => e.level === 'Error' || e.level === 'Warn').slice(-ERROR_TAIL);
        for (const e of logged) lines.push(`- ${formatLogEntry(e)}`);
    }
    return lines.length ? lines : ['- None'];
}

/** Why log lines are left out when the desktop app could not read the home folder. */
const HOME_UNKNOWN = 'left out: the home folder could not be read, so your name could not be taken out of them';

/** The log's lines, before cleaning; {@link reportParts} fences them once they are clean. */
function logLines(f: ReportFacts): string[] {
    if (f.homeUnknown) return [`(${HOME_UNKNOWN})`];
    const lines = f.logs.slice(-LOG_TAIL).map(formatLogEntry);
    return lines.length ? lines : ['(no log entries)'];
}

/** Fence clean lines with a fence longer than any backtick run inside, so no line can close it. */
function fenced(lines: string[]): string[] {
    const longest = Math.max(0, ...lines.map((l) => Math.max(0, ...(l.match(/`+/g) ?? []).map((run) => run.length))));
    const fence = '`'.repeat(Math.max(3, longest + 1));
    return [fence, ...lines, fence];
}

const BUILDERS: Record<ReportPartId, (f: ReportFacts) => string[]> = {
    app: appLines,
    system: systemLines,
    engine: engineLines,
    audio: audioLines,
    midi: midiLines,
    plugins: pluginLines,
    kinds: kindLines,
    patch: patchLines,
    settings: settingsLines,
    errors: errorLines,
    log: logLines,
};

/**
 * Keep a line outside the log's fence from being read as HTML once posted:
 * `<!--` would hide the rest of the issue, `<img>` or `<details>` would
 * render. The report's own `<the patch>` and `<a file>` stay as they are.
 */
export function escapeHtml(line: string): string {
    return line.replace(/<(?!the patch(?:’s folder)?>|a file>)(?=[A-Za-z!/?])/g, '&lt;');
}

/**
 * Every part, its lines cleaned ({@link cleanReportText}), kept from
 * mentioning anyone ({@link breakMentions}), and, outside the log's fence,
 * from being read as HTML ({@link escapeHtml}).
 */
export function reportParts(facts: ReportFacts): ReportPart[] {
    const known: KnownPrivate = { patch: facts.engine.desktop?.patch ?? null, words: reportWords(facts) };
    return REPORT_PART_IDS.map((id) => ({
        id,
        name: REPORT_PART_NAMES[id],
        lines: (() => {
            const clean = BUILDERS[id](facts).map((line) => breakMentions(cleanReportText(line, known)));
            return id === 'log' ? fenced(clean) : clean.map(escapeHtml);
        })(),
    }));
}
