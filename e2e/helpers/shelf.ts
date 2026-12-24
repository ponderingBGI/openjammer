import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';

/** What the tests of the library share: sounds to fill it with, its rows, and what the page plays. */

/** A WAV of a tone that dies away. */
export function tone(hz: number, seconds: number): Buffer {
    const rate = 48_000;
    const frames = Math.round(rate * seconds);
    const wav = Buffer.alloc(44 + frames * 2);
    wav.write('RIFF', 0);
    wav.writeUInt32LE(36 + frames * 2, 4);
    wav.write('WAVEfmt ', 8);
    wav.writeUInt32LE(16, 16);
    wav.writeUInt16LE(1, 20);
    wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(rate, 24);
    wav.writeUInt32LE(rate * 2, 28);
    wav.writeUInt16LE(2, 32);
    wav.writeUInt16LE(16, 34);
    wav.write('data', 36);
    wav.writeUInt32LE(frames * 2, 40);
    for (let i = 0; i < frames; i++) wav.writeInt16LE(Math.round(Math.sin((2 * Math.PI * hz * i) / rate) * 20_000 * (1 - i / frames)), 44 + i * 2);
    return wav;
}

/** An MP3 of that many seconds, about: the frames of a short one, again and again. */
export function mp3(seconds: number): Buffer {
    const file = readFileSync(join(import.meta.dirname, '..', '..', 'core', 'oj-sound', 'tests', 'files', 'tone.mp3'));
    const second = file.indexOf(Buffer.from([0xff, 0xfb]), file.indexOf(Buffer.from([0xff, 0xfb])) + 4);
    const frames = file.subarray(second);
    return Buffer.concat(Array.from({ length: Math.ceil((seconds * 32_000) / frames.length) }, () => frames));
}

type Core = { __ojCore: { session: { patch: { nodes: Map<string, { kind: string; sets: Map<string, string> }>; wires: Map<string, string> } } }; heard?: () => number };

export const row = (page: Page, name: string) => page.locator('[data-sound]', { hasText: name });

export const patch = (page: Page) => page.evaluate(() => {
    const { nodes, wires } = (window as unknown as Core).__ojCore.session.patch;
    return { players: [...nodes].filter(([, { kind }]) => kind === 'audio.player').map(([id, { sets }]) => `${id} ${sets.get('song')?.split(':')[2]}`), samples: [...nodes].filter(([, { kind }]) => kind === 'audio.sample').map(([id, { sets }]) => `${id} ${sets.get('sample')?.split(':')[2]}`), wires: [...wires].flat().join(' ') };
});

/** Hear what the page itself plays, beside its engine. Call it before the page is opened. */
export const hearThePage = (page: Page) => page.addInitScript(() => {
    const connect = AudioNode.prototype.connect as (this: AudioNode, to: AudioNode) => AudioNode;
    AudioNode.prototype.connect = function (this: AudioNode, to: AudioNode) {
        if (to instanceof AudioDestinationNode && this instanceof GainNode) {
            const look = new AnalyserNode(this.context);
            connect.call(this, look);
            const wave = new Float32Array(look.fftSize);
            (window as unknown as Core).heard = () => {
                look.getFloatTimeDomainData(wave);
                return Math.max(...wave.map(Math.abs));
            };
        }
        return connect.call(this, to);
    } as typeof AudioNode.prototype.connect;
});

export const heard = (page: Page) => page.evaluate(() => (window as unknown as Core).heard?.() ?? 0);
