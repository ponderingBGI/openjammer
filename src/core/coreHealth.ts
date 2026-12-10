/**
 * What the small diagnostic panels say on the core (`?core=1`): Audio health
 * (Ctrl+Shift+H), Settings > About and the issue reporter's snapshot.
 *
 * Everything comes from answers the engine already gives: `audio` (the card,
 * its latency, underruns), `plugins` (how each plugin node runs), `notes`
 * (notes taken and late, MIDI inputs open), the kinds the session read with
 * `kinds`, and the desktop app's engine status (Safe Mode, restarts).
 *
 * Plain functions over those answers, so the wording is tested without an
 * engine; `readCoreFacts` asks the engine once.
 */

import { classifyLatency, type LatencyClassification } from '../audio/executor/latency';
import { detectLowLatencyDevice } from '../utils/audioDeviceDetection';
import { PROTOCOL_VERSION, type CoreSession, type CoreStatus } from './CoreSession';
import { inWebCore } from './coreSwitch';
import { formatRate, parseAudioLine, parseInputLine, type CoreAudio, type CoreInput, type CorePlugin } from './coreLive';
import type { DesktopEngineStatus } from './desktopEngine';
import type { Kind } from './protocol';

/** What `notes` says: notes taken from clients and MIDI, how many came late, and the MIDI inputs found. */
export interface CoreNotesCount {
    taken: number;
    late: number;
    mostLateMs: number;
    waiting: number;
    /**
     * MIDI inputs the engine found. `notes` lists an input by its name
     * whether or not a `midi.in` has opened it, so this counts found ones,
     * not open ones.
     */
    midiInputs: number;
}

/** The kinds the engine offers, counted: shipped with Openjammer, plugins found here, and the rest (the project's own, the person's). */
export interface CoreKindCounts {
    shipped: number;
    plugins: number;
    other: number;
}

/** Everything the panels show, as the engine said it. */
export interface CoreFacts {
    status: CoreStatus;
    /** `null` when the patch plays on no sound card (`audio off`), or before `audio` was answered. */
    audio: CoreAudio | null;
    /** True once `audio` was answered. */
    audioKnown: boolean;
    input: CoreInput | null;
    /** `null` before `plugins` was answered. */
    plugins: CorePlugin[] | null;
    /** The patch's latency from plugins, in frames. */
    pluginLatency: number;
    notes: CoreNotesCount | null;
    kinds: CoreKindCounts | null;
    /** The desktop app's engine process; absent in a browser. */
    engine?: DesktopEngineStatus;
}

/** Read the rest of a `notes taken=<n> late=<n> most_late_ms=<ms> waiting=<n>` line. */
export function parseNotesLine(rest: string): Omit<CoreNotesCount, 'midiInputs'> | null {
    const read = (key: string) => {
        const found = new RegExp(`(?:^|\\s)${key}=(\\S+)`).exec(rest);
        const value = found ? Number(found[1]) : NaN;
        return Number.isFinite(value) ? value : null;
    };
    const taken = read('taken');
    if (taken === null) return null;
    return { taken, late: read('late') ?? 0, mostLateMs: read('most_late_ms') ?? 0, waiting: read('waiting') ?? 0 };
}

/** Count the kinds the session read. */
export function countKinds(kinds: ReadonlyMap<string, Kind>): CoreKindCounts {
    const counts = { shipped: 0, plugins: 0, other: 0 };
    for (const kind of kinds.values()) {
        if (kind.plugin) counts.plugins++;
        else if (kind.shipped) counts.shipped++;
        else counts.other++;
    }
    return counts;
}

/** Ask the engine for what the panels show. What it does not answer stays unknown. */
export async function readCoreFacts(session: CoreSession, engine?: DesktopEngineStatus): Promise<CoreFacts> {
    const facts: CoreFacts = {
        status: session.status,
        audio: null,
        audioKnown: false,
        input: null,
        plugins: null,
        pluginLatency: 0,
        notes: null,
        kinds: session.kinds.size ? countKinds(session.kinds) : null,
        engine,
    };
    if (session.status !== 'live') return facts;
    const [audio, plugins, notes] = await Promise.all([session.request('audio'), session.plugins(), session.request('notes')]);
    // The connection can go while the answers come: say how it is now, and
    // nothing it answered as gone.
    facts.status = session.status;
    if (facts.status !== 'live' || audio.gone || notes.gone) return facts;
    if (audio.ok) {
        const line = audio.lines.find((l) => l.head === 'audio');
        const input = audio.lines.find((l) => l.head === 'input');
        facts.audio = line ? parseAudioLine(line.rest) : null;
        facts.input = input ? parseInputLine(input.rest) : null;
        facts.audioKnown = true;
    }
    if (plugins) {
        facts.plugins = plugins.plugins;
        facts.pluginLatency = plugins.latency;
    }
    if (notes.ok) {
        const line = notes.lines.find((l) => l.head === 'notes');
        const counted = line ? parseNotesLine(line.rest) : null;
        if (counted) {
            const found = notes.lines.filter((l) => l.head === 'midi').length;
            facts.notes = { ...counted, midiInputs: found };
        }
    }
    return facts;
}

export type HealthStatus = 'ok' | 'warn' | 'bad' | 'idle';

/** One row of Audio health: the thing, its value, how healthy, and a line of why. */
export interface HealthRow {
    label: string;
    value: string;
    status: HealthStatus;
    hint?: string;
}

/** The sentence before the rows. */
export interface HealthVerdict {
    variant: 'info' | 'success' | 'warning' | 'danger';
    title: string;
    subtitle: string;
    detail: string;
}

function latencyStatus(c: LatencyClassification): HealthStatus {
    if (c === 'excellent' || c === 'good') return 'ok';
    if (c === 'acceptable') return 'warn';
    return 'bad';
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Whether the desktop app runs the engine in Safe Mode. */
export function inSafeMode(engine?: DesktopEngineStatus): boolean {
    return engine?.state === 'running' && engine.safe === true;
}

/** How the plugin nodes run, in a few words. `null` when the patch has none. */
function pluginSummary(plugins: CorePlugin[]): { value: string; status: HealthStatus } | null {
    if (!plugins.length) return null;
    const count = (state: CorePlugin['state']) => plugins.filter((p) => p.state === state).length;
    const parts: string[] = [];
    const running = count('running') + count('starting');
    if (running) parts.push(`${running} running`);
    if (count('stopped')) parts.push(`${count('stopped')} stopped`);
    if (count('held')) parts.push(`${count('held')} held back`);
    if (count('missing')) parts.push(`${count('missing')} missing`);
    const late = plugins.reduce((sum, p) => sum + p.late, 0);
    const status: HealthStatus = count('stopped') ? 'bad' : count('held') || count('missing') || late ? 'warn' : 'ok';
    return { value: `${parts.join(', ')}${late ? `, ${plural(late, 'late block')}` : ''}`, status };
}

/** The verdict and the rows of Audio health on the core. */
export function coreHealthView(facts: CoreFacts, version: string): { verdict: HealthVerdict; rows: HealthRow[] } {
    const { audio, input } = facts;
    const live = facts.status === 'live';
    const safe = inSafeMode(facts.engine);
    const latency = audio ? audio.latencyMs : 0;
    const classification = classifyLatency(latency);
    // What a player hears is the round trip when a sound input is open: the
    // verdict judges that, the Latency row the output alone.
    const heard = audio && input ? audio.latencyMs + input.latencyMs : latency;
    const heardClass = classifyLatency(heard);
    const plugins = facts.plugins ? pluginSummary(facts.plugins) : null;
    const rows: HealthRow[] = [];

    rows.push({
        label: 'Audio engine',
        value: !live ? 'not connected' : !facts.audioKnown ? 'asking…' : !audio || audio.device === 'null' ? 'no output' : audio.muted ? 'held silent' : 'playing',
        status: !live ? (facts.status === 'connecting' ? 'idle' : 'bad') : !audio || audio.device === 'null' ? 'idle' : audio.muted ? 'warn' : 'ok',
        hint: audio?.muted ? 'The patch runs on; the card is given silence until you press Start.' : live && facts.audioKnown && (!audio || audio.device === 'null') ? 'The engine runs, but on no sound card: choose an output in Settings → Audio.' : undefined,
    });
    rows.push({
        label: 'Latency',
        value: audio ? `${Math.round(latency)} ms (${classification})` : '—',
        status: audio ? latencyStatus(classification) : 'idle',
        hint: 'How far the engine runs ahead of the sound card: what a note you play waits for. Lower is better.',
    });
    if (audio && input) {
        rows.push({
            label: 'Round trip',
            value: `${Math.round(audio.latencyMs + input.latencyMs)} ms`,
            status: latencyStatus(classifyLatency(audio.latencyMs + input.latencyMs)),
            hint: 'From the sound input through the patch to the output.',
        });
    }
    if (audio) rows.push({ label: 'Sample rate', value: `${formatRate(audio.rate)}`, status: 'ok' });
    if (audio) {
        const usb = detectLowLatencyDevice(audio.device);
        rows.push({
            label: 'Output device',
            value: audio.device === 'null' ? 'none' : audio.device,
            status: audio.device === 'null' ? 'idle' : usb ? 'ok' : 'warn',
            hint: audio.device === 'null' ? 'No sound card: the engine plays nothing.' : usb ? 'USB audio interface detected.' : 'Built-in output: a USB interface lowers latency.',
        });
        const silentMs = audio.rate ? Math.round((audio.silent / audio.rate) * 1000) : 0;
        rows.push({
            label: 'Dropouts',
            value: audio.underruns === 0 ? 'none' : `${audio.underruns} (${silentMs} ms of silence)`,
            status: audio.underruns === 0 ? 'ok' : 'warn',
            hint: 'Times the card was given silence because the engine was late.',
        });
    }
    if (facts.notes) {
        const { taken, late, mostLateMs } = facts.notes;
        rows.push({
            label: 'Notes',
            value: late ? `${late} of ${taken} late, up to ${mostLateMs.toFixed(1)} ms` : taken ? `${taken}, none late` : 'none yet',
            status: late ? 'warn' : 'ok',
            hint: facts.notes.midiInputs ? `${plural(facts.notes.midiInputs, 'MIDI input')} found.` : 'No MIDI input found.',
        });
    }
    if (plugins) rows.push({ label: 'Plugins', value: plugins.value, status: plugins.status });
    if (safe) {
        rows.push({ label: 'Safe Mode', value: 'on', status: 'warn', hint: 'Plugins and worker programs are held back. Start the engine normally from the banner.' });
    }
    rows.push({ label: 'OpenJammer', value: version, status: 'ok' });

    const verdict = ((): HealthVerdict => {
        if (!live) {
            return {
                variant: facts.status === 'connecting' ? 'info' : 'danger',
                title: 'The engine is not connected',
                subtitle: 'Nothing can be measured until it answers.',
                detail: facts.engine ? 'The banner at the top says what the engine is doing, and offers to start it again.' : 'Start the engine, or give this page its new door from the banner.',
            };
        }
        // The null device plays nowhere: there is no delay to judge.
        if (!audio || audio.device === 'null') {
            return {
                variant: 'info',
                title: facts.audioKnown ? 'The engine plays on no sound card' : 'Asking the engine…',
                subtitle: 'Nothing is wrong: the patch runs, and nobody hears it.',
                detail: 'Choose an output in Settings → Audio to hear it.',
            };
        }
        const latencyHealth = latencyStatus(heardClass);
        if (latencyHealth === 'bad') {
            return {
                variant: 'danger',
                title: `${Math.round(heard)} ms is too much to play against`,
                subtitle: 'Running, but the delay is audible.',
                // A page has no low latency setting and no card to choose: the browser sets its delay.
                detail: inWebCore()
                    ? 'The browser sets this delay. The desktop app plays tighter.'
                    : 'Turn on Low latency in Settings → Audio, use wired headphones, and prefer a USB interface.',
            };
        }
        if (safe) {
            return {
                variant: 'warning',
                title: 'Running in Safe Mode',
                subtitle: 'Plugins and worker programs are held back.',
                detail: 'The patch plays without them. Start the engine normally once you have removed or replaced what made it crash.',
            };
        }
        if (plugins?.status === 'bad') {
            return {
                variant: 'warning',
                title: 'A plugin has stopped',
                subtitle: 'The rest of the patch plays on.',
                detail: 'Restart it from its node or from the Bench.',
            };
        }
        if (latencyHealth === 'warn' || audio.underruns > 0) {
            return {
                variant: 'warning',
                title: 'Playable, with room to improve',
                subtitle: 'Everything works; one thing is slower than it could be.',
                detail: inWebCore()
                    ? audio.underruns > 0
                        ? 'The browser was late a few times. Fewer open tabs, or the desktop app, avoid it.'
                        : 'The latency is usable but not tight. The desktop app has the fastest path.'
                    : audio.underruns > 0
                        ? 'The card was given silence a few times because the engine was late. A longer buffer in Settings → Audio avoids it.'
                        : 'The latency is usable but not tight. Settings → Audio has the fastest path.',
            };
        }
        return {
            variant: 'success',
            title: `${Math.round(heard)} ms — tight enough to play`,
            subtitle: 'Everything the engine reports says this is healthy.',
            detail: 'Nothing needs fixing. The rows below are what the engine says.',
        };
    })();
    return { verdict, rows };
}

/** What About says of the engine on the core. */
export function coreAboutLines(facts: Pick<CoreFacts, 'status' | 'kinds' | 'engine'>): { engine: string; kinds: string | null } {
    const state = facts.status === 'live' ? 'connected' : 'not connected';
    const safe = inSafeMode(facts.engine) ? ', Safe Mode' : '';
    const kinds = facts.kinds
        ? `${facts.kinds.shipped} shipped, ${facts.kinds.plugins} ${facts.kinds.plugins === 1 ? 'plugin' : 'plugins'}, ${facts.kinds.other} of your own`
        : null;
    // The engine in a page runs in this tab, not as a program of its own.
    const where = inWebCore() ? 'Core in this page' : 'Core';
    return { engine: `${where}, protocol ${PROTOCOL_VERSION}, ${state}${safe}`, kinds };
}

/**
 * The engine's part of an issue report: counts and settings only. No device
 * or plugin names, no file paths and no reasons in the engine's words (they
 * can hold paths): the report never carries more than the old one did about
 * the computer, and what the engine said in words is in the redacted log tail.
 */
export function coreReportLines(facts: CoreFacts): string[] {
    const page = inWebCore();
    const lines = [`- Engine: the core${page ? ' in a browser page' : ''}, protocol ${PROTOCOL_VERSION}, ${facts.status}`];
    const engine = facts.engine;
    if (engine) {
        const restarts = engine.state === 'running' ? `, restarted ${engine.restarts} times since it last ran well` : engine.state === 'gave-up' ? `, gave up after ${engine.attempts} restarts` : '';
        lines.push(`- Desktop engine: ${engine.state}${restarts}${inSafeMode(engine) || (engine.state === 'gave-up' && engine.safe) ? ', Safe Mode' : ''}`);
    }
    const { audio, input } = facts;
    if (audio) {
        lines.push(
            `- Sound: ${audio.device === 'null' ? 'null device' : page ? 'the browser' : 'a sound card'}, ${audio.rate} Hz, ${audio.channels} channels, period ${audio.period} frames, ${audio.latencyMs.toFixed(1)} ms ahead${audio.askedMs !== null ? ` (asked ${audio.askedMs.toFixed(1)} ms)` : ''}, muted ${audio.muted ? 'yes' : 'no'}`,
            `- Dropouts: ${audio.underruns} (${audio.silent} frames of silence, longest ${audio.longest} frames); longest request ${audio.heldMs.toFixed(1)} ms`,
        );
    } else if (facts.audioKnown) {
        lines.push('- Sound: no sound card');
    }
    if (input) lines.push(`- Sound input: ${input.rate} Hz, ${input.channels} channels, ${input.latencyMs.toFixed(1)} ms, ${input.dropped} frames dropped`);
    if (facts.notes) {
        const n = facts.notes;
        lines.push(`- Notes: ${n.taken} taken, ${n.late} late (at most ${n.mostLateMs.toFixed(1)} ms), ${n.waiting} waiting; MIDI inputs found: ${n.midiInputs}`);
    }
    if (facts.plugins) {
        const count = (state: CorePlugin['state']) => facts.plugins!.filter((p) => p.state === state).length;
        const late = facts.plugins.reduce((sum, p) => sum + p.late, 0);
        const confined = facts.plugins.filter((p) => p.confined).length;
        lines.push(
            `- Plugin nodes: ${facts.plugins.length} (running ${count('running')}, starting ${count('starting')}, stopped ${count('stopped')}, missing ${count('missing')}, held back ${count('held')}); late blocks ${late}; confined ${confined}; patch latency ${facts.pluginLatency} frames`,
        );
    }
    if (facts.kinds) lines.push(`- Kinds: ${facts.kinds.shipped} shipped, ${facts.kinds.plugins} plugin kinds, ${facts.kinds.other} others`);
    return lines;
}
