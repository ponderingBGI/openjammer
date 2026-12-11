/**
 * Each part of an issue report, from facts already gathered: what it says,
 * and what it never says.
 */

import { describe, expect, it } from 'vitest';
import { parseAudioLine } from '../../core/coreLive';
import { CORE_AUDIO } from '../../core/__tests__/diagnosticEngine';
import type { LogEntry } from '../../store/logStore';
import { breakMentions, cleanReportText, hidePatch, INSTALLED_LISTED, REPORT_PART_IDS, reportParts, type ReportFacts, type ReportPartId } from '../reportParts';

const log = (id: number, level: LogEntry['level'], message: string): LogEntry => ({ id, ts: 0, level, source: 'Ui', scope: 'audio', message });

function facts(more: Partial<ReportFacts> = {}): ReportFacts {
    return {
        app: { version: '1.2.3', build: 'abc1234', channel: 'canary', desktop: true, core: true, executor: '(auto)', installKind: 'nsis', updateChannel: 'canary' },
        system: { os: 'windows', arch: 'x86_64', userAgent: 'Mozilla/5.0 Test', crossOriginIsolated: true, cores: 8, memoryGb: 16, language: 'de-CH' },
        engine: { status: 'live', protocol: 1, desktop: { state: 'running', patch: '/home/alice/Secret Song.oj', door: { url: 'ws://x', word: 'w' }, pid: 1, restarts: 2, safe: true }, health: { state: 'LIVE', reason: '' } },
        heard: {
            audio: parseAudioLine(CORE_AUDIO),
            audioKnown: true,
            input: { device: 'Scarlett 2i2 USB', rate: 48000, channels: 2, latencyMs: 5, taken: 100, dropped: 0 },
            devices: {
                outputs: [{ name: 'Scarlett 2i2 USB', isDefault: false, current: true, channels: 2, rate: 48000, rates: [48000] }, { name: 'Speakers', isDefault: true, current: false, channels: 2, rate: 44100, rates: [44100] }],
                inputs: [],
            },
            notes: { taken: 12, late: 1, mostLateMs: 2.5, waiting: 0, midiInputs: 1, midiNames: ['Alice’s Keyboard'] },
            plugins: [
                { node: 'g', kind: 'clap.x.synth', state: 'running', latency: 64, late: 0, editor: false, confined: true, said: 'Secret Synth', name: 'Secret Synth', format: 'clap' },
                { node: 'h', kind: 'vst3.y.verb', state: 'stopped', latency: 0, late: 3, editor: false, confined: false, said: 'crashed reading /home/alice/presets/x.fxp', name: 'Verb', format: 'vst3' },
            ],
            pluginLatency: 64,
        },
        kinds: { shipped: 40, plugins: 2, other: 1 },
        installed: [{ name: 'Secret Synth', vendor: 'Maker', format: 'clap', installed: true }, { name: 'Verb', vendor: 'Y', format: 'vst3', installed: false }],
        patch: { nodes: 5, wires: 4, used: [['osc.sine', 2], ['clap.x.synth', 1]], ownNodes: 2, ownKinds: 1 },
        settings: { lowLatency: true, lowLatencyChosen: true, latencyHint: null, chosenLatencyMs: 10, chosenRate: null, chosenOutput: 'Scarlett 2i2 USB', chosenInput: null, keyboardMode: 3 },
        errors: { pluginFaults: [{ pluginName: 'Verb', kind: 'Crashed', count: 2 }], toasts: [{ type: 'error', text: 'Could not open /Users/alice/x.wav' }], toastsLeftOut: 0 },
        logs: [log(1, 'Info', 'started'), log(2, 'Error', 'token=ghp_DEADBEEF0123456789abcdef failed'), log(3, 'Warn', 'slow at C:\\Users\\alice\\AppData')],
        ...more,
    };
}

const text = (f: ReportFacts, id: ReportPartId) => reportParts(f).find((p) => p.id === id)!.lines.join('\n');

describe('report parts', () => {
    it('gives every part, in order, with its name', () => {
        expect(reportParts(facts()).map((p) => p.id)).toEqual([...REPORT_PART_IDS]);
        expect(reportParts(facts()).find((p) => p.id === 'patch')?.name).toBe('Patch shape');
    });

    it('App: version, build, channel, desktop or browser, engine', () => {
        const t = text(facts(), 'app');
        expect(t).toContain('- OpenJammer: 1.2.3 (canary), build abc1234');
        expect(t).toContain('- Runs as: desktop app (nsis)');
        expect(t).toContain('- Engine: the core; executor (auto)');
    });

    it('App: the core in a browser page says so, and nothing of the patch', () => {
        const page = facts({ app: { ...facts().app, desktop: false, installKind: null, updateChannel: null, inPage: true } });
        const t = text(page, 'app');
        expect(t).toContain('- Runs as: browser page');
        expect(t).toContain('- Engine: the core, in this browser page; executor (auto)');
        expect(t).not.toContain('Secret Song');
    });

    it('System: OS, CPU and the rest', () => {
        const t = text(facts(), 'system');
        expect(t).toContain('- OS: windows, x86_64');
        expect(t).toContain('- CPU threads: 8');
        expect(t).toContain('- User agent: Mozilla/5.0 Test');
    });

    it('Engine: protocol, connection, restarts and Safe Mode, and no patch path', () => {
        const t = text(facts(), 'engine');
        expect(t).toContain('- Engine: the core, protocol 1, live');
        expect(t).toContain('- Desktop engine: running, restarted 2 times since it last ran well, Safe Mode');
        expect(t).not.toContain('Secret Song');
        expect(text(facts({ heard: 'reading' }), 'engine')).toContain('- Engine: reading…');
        expect(text(facts({ engine: { status: 'not connected', protocol: 1, health: { state: 'IDLE', reason: '' } } }), 'engine')).toBe('- Engine: the core, not connected');
    });

    it('Audio: device names, rate, buffer, latency, round trip, dropouts, devices found', () => {
        const t = text(facts(), 'audio');
        expect(t).toContain('- Output: “Scarlett 2i2 USB”, 48000 Hz, 2 channels');
        expect(t).toContain('- Buffer: 256 frames a period, 480 frames ahead');
        expect(t).toContain('- Latency: 10.0 ms (asked 10.0 ms)');
        expect(t).toContain('- Round trip: 15.0 ms');
        expect(t).toContain('- Dropouts: 2 (10.0 ms of silence, longest 240 frames)');
        expect(t).toContain('  - “Scarlett 2i2 USB” (in use), 2 ch, 48000 Hz');
        expect(t).toContain('  - “Speakers” (default), 2 ch, 44100 Hz');
        expect(t).toContain('- Inputs found: none found');
        expect(text(facts({ heard: 'reading' }), 'audio')).toBe('- Reading the engine…');
    });

    it('Audio and MIDI on the browser engine', () => {
        const f = facts({ app: { ...facts().app, core: false }, heard: null, browserAudio: { running: true, device: 'USB Audio', usb: true, rate: 48000, outputMs: 12, roundTripMs: 24, bufferFrames: null }, browserMidi: ['Keystation'] });
        expect(text(f, 'audio')).toContain('- Output: “USB Audio” (USB interface), 48000 Hz, running');
        expect(text(f, 'midi')).toContain('  - “Keystation”');
    });

    it('MIDI: inputs by name, notes late', () => {
        const t = text(facts(), 'midi');
        expect(t).toContain('- Inputs found: 1');
        expect(t).toContain('  - “Alice’s Keyboard”');
        expect(t).toContain('- Notes: 12 taken, 1 late (at most 2.5 ms), 0 waiting');
    });

    it('Plugins: by name with format and state; why one stopped, its path from ~; those found', () => {
        const t = text(facts(), 'plugins');
        expect(t).toContain('  - “Secret Synth” (clap): running; latency 64 frames, 0 late blocks, confined');
        expect(t).toContain('  - “Verb” (vst3): stopped: crashed reading ~/presets/x.fxp');
        expect(t).toContain('- Found on this computer: 2 (clap 1, vst3 1)');
        expect(t).toContain('  - “Verb” by Y (vst3), missing');
        expect(t).not.toContain('alice');
    });

    it('Plugins: a long list of those found is cut and counted', () => {
        const installed = Array.from({ length: INSTALLED_LISTED + 5 }, (_, i) => ({ name: `P${i}`, vendor: '', format: 'vst3', installed: true }));
        expect(text(facts({ installed }), 'plugins')).toContain('  - and 5 more');
    });

    it('Kinds and Patch shape: counts and kinds in use; the person’s own kinds counted, not named', () => {
        expect(text(facts(), 'kinds')).toContain('- Offered: 40 shipped, 2 plugin kinds, 1 others');
        expect(text(facts(), 'kinds')).toContain('  - osc.sine ×2');
        expect(text(facts(), 'kinds')).toContain('  - kinds of your own ×2');
        expect(text(facts(), 'patch')).toBe('- Nodes: 5\n- Wires: 4\n- Kinds used: 3');
        expect(text(facts({ patch: null }), 'patch')).toBe('- No patch open');
    });

    it('Settings: low latency, chosen latency and devices, keyboard mode', () => {
        const t = text(facts(), 'settings');
        expect(t).toContain('- Low latency: on (chosen)');
        expect(t).toContain('- Chosen latency: 10 ms');
        expect(t).toContain('- Chosen output: “Scarlett 2i2 USB”');
        expect(t).toContain('- Keyboard mode: 3 (playing a keyboard)');
    });

    it('Recent errors: engine faults, plugin faults, shown errors and logged ones, cleaned', () => {
        const f = facts({ engine: { status: 'live', protocol: 1, desktop: { state: 'gave-up', patch: '/home/alice/x.oj', attempts: 5, reason: 'cannot read /home/alice/x.oj', safe: true }, health: { state: 'LIVE', reason: '' } } });
        const t = text(f, 'errors');
        expect(t).toContain('- Engine gave up: cannot read <the patch>');
        expect(t).toContain('- Plugin “Verb”: Crashed ×2');
        expect(t).toContain('- Shown (error): Could not open ~/<the patch>.wav');
        expect(t).toContain('Error audio: token=«redacted» failed');
        expect(t).toContain('slow at ~\\AppData');
        expect(t).not.toContain('started');
        expect(t).not.toContain('alice');
    });

    it('Log: the tail, cleaned', () => {
        const t = text(facts(), 'log');
        expect(t).toContain('Info  audio: started');
        expect(t).not.toContain('ghp_DEADBEEF');
    });
});

describe('cleaning', () => {
    it('writes home paths from ~ and leaves other paths', () => {
        expect(cleanReportText('/home/milo/a and /Users/milo/b and C:\\Users\\milo\\c and /opt/x')).toBe('~/a and ~/b and ~\\c and /opt/x');
    });

    it('still leaves keys and LAN addresses out', () => {
        expect(cleanReportText('OPENJAMMER_PROVIDER_KEY=sk-abcdef123456 peer 192.168.1.4')).not.toMatch(/sk-abcdef|192\.168/);
    });

    it('takes the patch out: its path, its folder and its name, in any shape', () => {
        const patch = '/home/alice/Documents/Secret Song/Secret Song.oj';
        expect(hidePatch('cannot read /home/alice/Documents/Secret Song/Secret Song.oj: gone', patch)).toBe('cannot read <the patch>: gone');
        expect(hidePatch('sample /home/alice/Documents/Secret Song/takes/1.wav', patch)).toBe('sample <the patch’s folder>/takes/1.wav');
        expect(hidePatch('song Secret Song.song saved', patch)).toBe('song <the patch>.song saved');
        expect(cleanReportText('"C:\\\\Users\\\\alice\\\\Songs\\\\Night Drive.oj"', { patch: 'C:\\Users\\alice\\Songs\\Night Drive.oj' })).toBe('"<the patch>"');
        // A patch right in the home folder does not hide every home path.
        expect(cleanReportText('/home/alice/Music/x.fxp', { patch: '/home/alice/Jam.oj' })).toBe('~/Music/x.fxp');
    });

    it('keeps a line from mentioning anyone or linking an issue', () => {
        expect(breakMentions('ask @someone about #12')).toBe('ask @\u200bsomeone about #\u200b12');
    });
});

describe('what a review found', () => {
    it('says a patch served with no sound card as such', () => {
        const heard = facts().heard as Exclude<ReportFacts['heard'], 'reading' | 'silent' | null>;
        expect(text(facts({ heard: { ...heard, audio: null, input: null, audioKnown: true } }), 'audio')).toContain('- Output: no sound card');
    });

    it('says an engine that gave up in Safe Mode, and its reason without the patch', () => {
        const f = facts({ engine: { status: 'closed', protocol: 1, desktop: { state: 'gave-up', patch: '/home/alice/Documents/Secret Song/Secret Song.oj', attempts: 5, reason: 'cannot read /home/alice/Documents/Secret Song/Secret Song.oj', safe: true }, health: { state: 'LIVE', reason: '' } } });
        expect(text(f, 'engine')).toContain('- Desktop engine: gave-up, gave up after 5 restarts, Safe Mode');
        expect(text(f, 'errors')).toContain('- Engine gave up: cannot read <the patch>');
        const all = reportParts(f).flatMap((p) => p.lines).join('\n');
        expect(all).not.toContain('Secret Song');
        expect(all).not.toContain('alice');
    });

    it('says an engine that did not answer, and reads what it refused as unknown', () => {
        const silent = facts({ heard: 'silent' });
        expect(text(silent, 'engine')).toContain('- Engine: did not answer in 5 s');
        expect(text(silent, 'audio')).toBe('- The engine did not answer in 5 s');
        expect(text(silent, 'plugins')).toContain('- The engine did not answer in 5 s');
        const heard = facts().heard as Exclude<ReportFacts['heard'], 'reading' | 'silent' | null>;
        expect(text(facts({ heard: { ...heard, audio: null, input: null, audioKnown: false } }), 'audio')).toContain('- Output: the engine did not say');
    });

    it('counts the errors shown whose words are not safe, and quotes none of them', () => {
        const f = facts({ errors: { pluginFaults: [], toasts: [{ type: 'error', text: 'Sound stopped' }], toastsLeftOut: 3 } });
        expect(text(f, 'errors')).toContain('- Shown (error): Sound stopped');
        expect(text(f, 'errors')).toContain('- 3 more errors shown, left out: their words can name your files');
    });

    it('fences the log so no line can close it, and mentions nobody', () => {
        const f = facts({ logs: [log(1, 'Info', 'a ``` b @someone #1')] });
        const lines = reportParts(f).find((p) => p.id === 'log')!.lines;
        expect(lines[0]).toBe('````');
        expect(lines.at(-1)).toBe('````');
        expect(lines[1]).toContain('@\u200bsomeone #\u200b1');
    });

    it('writes a home path in a log field from ~, and masks a field named like a secret', () => {
        const f = facts({ logs: [{ ...log(1, 'Warn', 'm'), fields: { apiKey: 'abcdef1234567890', path: 'C:\\Users\\alice\\x', nested: { client_secret: 42 } } }] });
        const t = text(f, 'log');
        expect(t).toContain('"apiKey":"«redacted»"');
        expect(t).toContain('"path":"~\\\\x"');
        expect(t).toContain('"client_secret":"«redacted»"');
        expect(t).not.toContain('abcdef1234567890');
        expect(t).not.toContain('alice');
    });
});
