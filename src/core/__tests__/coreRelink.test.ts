/** Finding a missing sample or photo again. */

import { describe, expect, it, vi } from 'vitest';

/** The PNG a page writes of a photo, here its bytes and a mark. */
const png = (raw: Uint8Array) => new Uint8Array([...raw, 1]);
vi.mock('../coreStills', () => ({ asStill: async (raw: Uint8Array, name: string) => ({ bytes: png(raw), name: name.replace(/\w+$/, 'png') }) }));

import type { CoreGraphBinding } from '../coreGraph';
import { sha256Hex } from '../coreLive';
import { filesFor, namesMatch, relinkBlob } from '../coreRelink';
import { docFromLines } from '../protocol';

const blob = (name: string) => ({ hash: 'a'.repeat(64), name, readers: ['s.sample'] });
const file = (name: string) => new File(['x'], name);

describe('finding a missing sample by name', () => {
    it('takes the same name first, then the same stem with another ending', () => {
        expect(namesMatch(blob('kick.wav'), 'kick.wav')).toBe(true);
        expect(namesMatch(blob('Big-Kick.wav'), 'Big Kick.wav')).toBe(true);
        expect(namesMatch(blob('kick.wav'), 'Kick.mp3')).toBe(true);
        expect(namesMatch(blob('kick.wav'), 'kick2.wav')).toBe(false);
        expect(namesMatch(blob(''), 'kick.wav')).toBe(false);
        expect(filesFor(blob('kick.wav'), [file('kick.mp3'), file('kick.wav')])[0]?.name).toBe('kick.wav');
        expect(filesFor(blob('kick.wav'), [file('snare.wav')])).toEqual([]);
        // Only a sound file stands in by its stem.
        expect(namesMatch(blob('kick.wav'), 'kick.txt')).toBe(false);
        expect(filesFor(blob('kick.wav'), [file('kick.txt'), file('Kick.mp3')])[0]?.name).toBe('Kick.mp3');
        expect(namesMatch(blob('piano.sf2'), 'piano.sf2')).toBe(true);
    });

    it('takes the photo a PNG was made of, and nothing else of its name', () => {
        expect(namesMatch(blob('poster.png'), 'Poster.webp')).toBe(true);
        expect(namesMatch(blob('poster.sf2'), 'poster.webp')).toBe(false);
        expect(namesMatch(blob('poster.png'), 'poster.opus')).toBe(false);
        expect(namesMatch(blob('piano.sf2'), 'piano.mp3')).toBe(false);
    });
});

it('gives a photo back from the file its PNG was made of, and puts another in as a PNG', async () => {
    const hash = await sha256Hex(png(new TextEncoder().encode('x')));
    const sendBlob = vi.fn(async () => ({ ok: true, lines: [], reasons: [] }));
    const setInput = vi.fn(async () => true);
    const patch = docFromLines([`node p picture.file file=blob:${hash}:poster.png`]);
    const binding = { setInput, session: { patch, sendBlob, missingBlobs: async () => [] } } as unknown as CoreGraphBinding;
    const missing = { hash, name: 'poster.png', readers: ['p.file'] };
    expect(await relinkBlob(binding, missing, [new File(['other'], 'poster.gif'), file('poster.webp')])).toMatchObject({ how: 'supplied' });
    expect(sendBlob).toHaveBeenCalledWith(hash, png(new TextEncoder().encode('x')));
    expect(await relinkBlob(binding, missing, [new File(['other'], 'fox.webp')])).toMatchObject({ how: 'replaced' });
    expect(setInput).toHaveBeenCalledWith('p', 'file', `blob:${await sha256Hex(png(new TextEncoder().encode('other')))}:fox.png`, 'Load file');
});
