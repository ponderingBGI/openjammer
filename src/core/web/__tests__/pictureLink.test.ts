/** A blob given while the page sounds comes in pieces between the blocks: no block waits for all of it. */

import { describe, expect, it } from 'vitest';
import { PictureLink } from '../pictureLink';
import type { DecodedSound, GuardedEngine } from '../webEngine';

function link() {
    const asked: string[] = [];
    const told: string[] = [];
    let answer = 'ok';
    const engine = {
        say: () => 'why no picture reads it\nrefused',
        asks: () => null,
        give: (hash: string, bytes: Uint8Array) => (asked.push(`${hash} whole ${bytes.length}`), 'ok'),
        givePiece: (hash: string, size: number, at: number, piece: Uint8Array) => (asked.push(`${hash} ${size} ${at} ${piece.length}`), answer),
        giveSound: (hash: string, sound: DecodedSound, at = 0, length = Infinity) => (asked.push(`${hash} sound ${at} ${Math.min(length, sound.samples.byteLength - at)}`), answer),
    } as unknown as GuardedEngine;
    const made = new PictureLink(engine, 48000, () => {}, (lines) => told.push(...lines));
    return { link: made, asked, told, refuse: (why: string) => (answer = why) };
}

const PIECE = 524288;

describe('PictureLink.give', () => {
    it('gives a blob at once until the page sounds, and then a piece after each block, one blob after another', () => {
        const { link: to, asked } = link();
        to.give('a', new Uint8Array(3 * PIECE));
        to.sounds(true);
        to.give('b', new Uint8Array(PIECE + 1));
        to.give('c', new Uint8Array(2 * PIECE));
        // The engine lacks it still, and is given it once.
        to.give('b', new Uint8Array(PIECE + 1));
        to.give('d', new Uint8Array(10));
        expect(asked.splice(0)).toEqual([`a whole ${3 * PIECE}`, `b ${PIECE + 1} 0 ${PIECE}`, `c ${2 * PIECE} 0 ${PIECE}`, 'd whole 10']);
        to.ran();
        expect(asked.splice(0)).toEqual([`b ${PIECE + 1} ${PIECE} 1`]);
        to.ran();
        to.ran();
        expect(asked).toEqual([`c ${2 * PIECE} ${PIECE} ${PIECE}`]);
    });

    it('has given a grand piano of 17 MB after a tenth of a second', () => {
        const { link: to, asked } = link();
        to.sounds(true);
        to.give('piano', new Uint8Array(17_291_504));
        for (let block = 0; block < (0.1 * 48_000) / 128; block++) to.ran();
        const [, , at, length] = asked.at(-1)!.split(' ').map(Number);
        expect(at! + length!).toBe(17_291_504);
    });

    it('gives the rest at once when a note is played, and before the note', () => {
        const { link: to, asked } = link();
        to.sounds(true);
        to.give('a', new Uint8Array(3 * PIECE));
        to.say('watch keys.notes');
        expect(asked.filter((said) => said.startsWith('a '))).toHaveLength(1);
        to.say('note keys on 60 1');
        expect(asked.filter((said) => said.startsWith('a '))).toHaveLength(3);
        to.ran();
        expect(asked.filter((said) => said.startsWith('a '))).toHaveLength(3);
    });

    it('gives the rest at once when the sound stops, and says what was refused', () => {
        const { link: to, asked, told, refuse } = link();
        to.sounds(true);
        to.give('a', new Uint8Array(4 * PIECE));
        to.sounds(false);
        expect(asked).toHaveLength(4);
        to.sounds(true);
        to.give('b', new Uint8Array(4 * PIECE));
        refuse('why blob b: not these bytes\nrefused');
        to.ran();
        to.ran();
        expect(told).toEqual(['problem blob b: not these bytes']);
        expect(asked).toHaveLength(6);
    });
});

describe('PictureLink.giveSound', () => {
    const sound = (bytes: number): DecodedSound => ({ rate: 48000, channels: 1, samples: new Float32Array(bytes / 4), attacks: new Uint32Array(0) });

    it('gives a sound of the song at once until the page sounds, and then a piece a block, after the blobs', () => {
        const { link: to, asked } = link();
        to.giveSound('a', sound(3 * PIECE));
        to.sounds(true);
        to.giveSound('b', sound(2 * PIECE + 8));
        to.give('blob', new Uint8Array(PIECE + 1));
        expect(asked.splice(0)).toEqual([`a sound 0 ${3 * PIECE}`, `b sound 0 ${PIECE}`, `blob ${PIECE + 1} 0 ${PIECE}`]);
        for (let block = 0; block < 5; block++) to.ran();
        expect(asked).toEqual([`blob ${PIECE + 1} ${PIECE} 1`, `b sound ${PIECE} ${PIECE}`, `b sound ${2 * PIECE} 8`]);
    });

    it('gives the rest at once when the sound stops, waits with no note for it, and gives no more of one the song let go of', () => {
        const { link: to, asked, told, refuse } = link();
        to.sounds(true);
        to.giveSound('a', sound(4 * PIECE));
        to.say('note keys on 60 1');
        expect(asked).toHaveLength(1);
        to.sounds(false);
        expect(asked).toHaveLength(4);
        to.sounds(true);
        to.giveSound('b', sound(4 * PIECE));
        refuse('why sound b: the song no longer plays it\nrefused');
        to.ran();
        to.ran();
        expect(asked).toHaveLength(6);
        expect(told).toEqual([]);
    });
});
