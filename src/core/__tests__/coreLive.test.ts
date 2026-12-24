import { describe, expect, it } from 'vitest';
import {
    BLOB_PIECE,
    blobLines,
    blobName,
    describeAudio,
    formatRate,
    midiLine,
    noteLine,
    parseAudioLine,
    parseBlobRef,
    soundCalled,
    parseDeviceLine,
    parseRouteLine,
    routesOf,
    parseInputLine,
    parseMissingLine,
    parseNote,
    parsePluginLine,
    parseTimeLine,
    printBlobRef,
    quoteDevice,
    sha256Hex,
} from '../coreLive';
import { parseConst, printConst } from '../protocol';

const HASH = 'e64574dc2c2eb8c2c4ef6d42daae2751d37c9d46055a51ebb98cdf836b316d0c';

describe('the live lines', () => {
    it('reads the input line of audio, and how each plugin node runs', () => {
        expect(parseInputLine('device="file in.wav" rate=48000 channels=2 period=256 behind=640 latency_ms=13.3 taken=96000 dropped=0 short=0 skipped=0 drift_ppm=0')).toEqual({
            device: 'file in.wav', rate: 48000, channels: 2, latencyMs: 13.3, taken: 96000, dropped: 0,
        });
        expect(parseInputLine('nothing')).toBeNull();
        expect(parsePluginLine('verb clap.com.acme.verb running latency=64 blocks=900 late=2 pid=4242 editor=open confined=yes "Acme Verb"')).toEqual({
            node: 'verb', kind: 'clap.com.acme.verb', state: 'running', latency: 64, late: 2, editor: true, confined: true, said: 'Acme Verb',
        });
        expect(parsePluginLine('crash clap.org.test.crash stopped latency=0 blocks=3 late=0 pid=0 editor=closed confined=no "the host ended: \\"signal 11\\""')).toMatchObject({
            state: 'stopped', editor: false, confined: false, said: 'the host ended: "signal 11"',
        });
        expect(parsePluginLine('verb')).toBeNull();
    });

    it('reads what audio says of the device, quoted names and all', () => {
        const audio = parseAudioLine(
            'device="USB Audio \\"2\\"" rate=44100 channels=2 period=256 ahead=1764 latency_ms=40.0 played=88200 underruns=2 silent=441 longest=300 held_ms=3.5 muted=yes',
        );
        expect(audio).toMatchObject({ device: 'USB Audio "2"', rate: 44100, latencyMs: 40, underruns: 2, muted: true });
        expect(describeAudio(audio!)).toContain('44.1 kHz');
        expect(describeAudio(audio!)).toContain('2 dropouts (10 ms of silence)');
        expect(parseAudioLine('off')).toBeNull();
        // An engine from before muting always plays.
        expect(parseAudioLine('device="null" rate=48000 channels=2')?.muted).toBe(false);
    });

    it('says a rate in kHz, and reads whether the patch sounds, records or rolls', () => {
        expect(formatRate(22050)).toBe('22.05 kHz');
        expect(formatRate(44100)).toBe('44.1 kHz');
        expect(formatRate(48000)).toBe('48 kHz');
        const audio = parseAudioLine('device="null" rate=48000 channels=2 muted=no sounding=yes recording=1 rolling=2');
        expect(audio).toMatchObject({ sounding: true, recording: 1, rolling: 2 });
        expect(parseAudioLine('device="null" rate=48000 channels=2')).toMatchObject({ sounding: null });
    });

    it('reads a device of devices, and quotes a name as the engine reads it', () => {
        expect(parseDeviceLine('"USB \\"Pro\\"" default=no current=yes channels=2 rate=48000 rates=44100,48000,96000')).toEqual({
            name: 'USB "Pro"', isDefault: false, current: true, channels: 2, rate: 48000, rates: [44100, 48000, 96000],
        });
        expect(parseDeviceLine('null default=yes')).toBeNull();
        expect(quoteDevice('a "b" \\c')).toBe('"a \\"b\\" \\\\c"');
        expect(parseDeviceLine(`${quoteDevice('a "b" \\c')} default=yes`)?.name).toBe('a "b" \\c');

        // The engine writes names as Rust's `{:?}` does: control characters are escaped, not dropped.
        expect(parseDeviceLine('"USB\\tAudio\\n\\u{1b}\\\'s" default=no')?.name).toBe("USB\tAudio\n\u001b's");
        expect(parseAudioLine('device="USB\\tAudio" rate=48000 latency_ms=12.0 asked_ms=10.0')).toMatchObject({ device: 'USB\tAudio', askedMs: 10 });
        expect(parseAudioLine('device="null" rate=48000 latency_ms=12.0')?.askedMs).toBeNull();
        // No card: whether it records or rolls is said, but it plays on nothing.
        expect(parseAudioLine('off sounding=no recording=1 rolling=0')).toBeNull();
        const odd = 'USB\tAudio\r\n\u0007 "2"';
        expect(quoteDevice(odd)).toBe('"USB\\tAudio\\r\\n\\u{7} \\"2\\""');
        expect(parseDeviceLine(`${quoteDevice(odd)} default=yes`)?.name).toBe(odd);
    });

    it('writes notes as the engine reads them, and reads what others played', () => {
        expect(noteLine('keys', { what: 'on', key: 60, velocity: 0.75 })).toBe('note keys on 60 0.75');
        expect(noteLine('keys', { what: 'off', key: 60, channel: 2 })).toBe('note keys off 60 channel=2');
        expect(noteLine('keys', { what: 'all' })).toBe('note keys off all');
        expect(parseNote(['on', '64', '0.9'])).toEqual({ what: 'on', key: 64, velocity: 0.9, channel: undefined });
        expect(parseNote(['off', 'all', 'channel=3'])).toEqual({ what: 'all', channel: 3 });
        // A key of a row of the computer's keyboard says its row, and is read back with it.
        expect(noteLine('keys', { what: 'on', key: 72, velocity: 0.8, row: 1 })).toBe('note keys on 72 0.8 row=1');
        expect(noteLine('keys', { what: 'off', key: 72, row: 3 })).toBe('note keys off 72 row=3');
        expect(parseNote(['on', '72', '0.8', 'row=1'])).toEqual({ what: 'on', key: 72, velocity: 0.8, channel: undefined, row: 1 });
        expect(midiLine('keys', [0x90, 60, 100])).toBe('note keys midi 90 3c 64');
        // Clock ticks and sysex are not notes.
        expect(midiLine('keys', [0xf8])).toBeNull();
        expect(parseTimeLine('48000 49920 48000')).toEqual({ heard: 48000, made: 49920, rate: 48000 });
    });

    it('names stored bytes as the core does', async () => {
        expect(parseBlobRef(`blob:${HASH}:kick.wav`)).toEqual({ hash: HASH, name: 'kick.wav' });
        expect(parseBlobRef(`blob:${HASH}`)).toEqual({ hash: HASH, name: '' });
        expect(parseBlobRef('blob:abc')).toBeNull();
        expect(soundCalled({ hash: HASH, name: 'kick.wav' })).toBe('kick.wav');
        expect(soundCalled({ hash: HASH, name: '' })).toBe(`Sound ${HASH.slice(0, 4)}`);
        expect(printBlobRef({ hash: HASH, name: 'kick.wav' })).toBe(`blob:${HASH}:kick.wav`);
        expect(parseConst(`blob:${HASH}:kick.wav`)).toEqual({ type: 'blob', hash: HASH, name: 'kick.wav' });
        expect(printConst({ type: 'blob', hash: HASH, name: '' })).toBe(`blob:${HASH}`);
        expect(() => parseConst(`blob:${HASH}:a b`)).toThrow();
        expect(blobName('Grosse Caisse (été) #2.wav')).toBe('Grosse-Caisse-ete-2.wav');
        expect(blobName('???')).toBe('sample');
        expect(blobName('My Tone (1).wav')).toBe('My-Tone-1.wav');
        expect(parseMissingLine(`blob:${HASH}:kick.wav (read by kick.sample, two.sample)`)).toEqual({
            hash: HASH,
            name: 'kick.wav',
            readers: ['kick.sample', 'two.sample'],
        });
        expect(await sha256Hex(new TextEncoder().encode('abc'))).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    });

    it('cuts bytes into pieces the engine takes', () => {
        const bytes = new Uint8Array(BLOB_PIECE * 2 + 5).map((_, i) => i & 0xff);
        const lines = [...blobLines(HASH, bytes)];
        expect(lines).toHaveLength(3);
        expect(lines[2]!.startsWith(`blob ${HASH} ${bytes.length} ${BLOB_PIECE * 2} `)).toBe(true);
        const back = Buffer.from(lines[0]!.split(' ')[4]!, 'base64');
        expect(back.length).toBe(BLOB_PIECE);
        expect(back[257]).toBe(1);
        expect([...blobLines(HASH, new Uint8Array())]).toEqual([`blob ${HASH} 0 0`]);
    });
});

describe('the route lines of the answer to audio', () => {
    it('reads where each routed node plays, its latency and its drift', () => {
        const playing = parseRouteLine('click device="USB \\"Cue\\" Box" state=playing rate=44100 channels=2 period=256 latency_ms=46.2 played=88200 underruns=1 silent=64 dropped=0 skipped=0 drift_ppm=-37 sounding=yes');
        expect(playing).toEqual({ node: 'click', device: 'USB "Cue" Box', state: 'playing', latencyMs: 46.2, driftPpm: -37, underruns: 1 });
        expect(parseRouteLine('cue device="Headphones" state=away')).toEqual({ node: 'cue', device: 'Headphones', state: 'away', latencyMs: 0, driftPpm: 0, underruns: 0 });
        // Not a route line: no device, or a state the engine does not say.
        expect(parseRouteLine('cue state=away')).toBeNull();
        expect(parseRouteLine('cue device="X" state=lost')).toBeNull();
        expect(parseRouteLine('')).toBeNull();
        const lines = [{ head: 'audio', rest: 'device="null" rate=48000' }, { head: 'route', rest: 'a device="X" state=main' }, { head: 'route', rest: 'b device="Y" state=opening' }];
        expect(Object.keys(routesOf(lines))).toEqual(['a', 'b']);
    });
});
