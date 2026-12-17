/** Finding a missing sample again by name. */

import { describe, expect, it } from 'vitest';
import { fileFor, namesMatch } from '../coreRelink';

const blob = (name: string) => ({ hash: 'a'.repeat(64), name, readers: ['s.sample'] });
const file = (name: string) => new File(['x'], name);

describe('finding a missing sample by name', () => {
    it('takes the same name first, then the same stem with another ending', () => {
        expect(namesMatch(blob('kick.wav'), 'kick.wav')).toBe(true);
        expect(namesMatch(blob('Big-Kick.wav'), 'Big Kick.wav')).toBe(true);
        expect(namesMatch(blob('kick.wav'), 'Kick.mp3')).toBe(true);
        expect(namesMatch(blob('kick.wav'), 'kick2.wav')).toBe(false);
        expect(namesMatch(blob(''), 'kick.wav')).toBe(false);
        expect(fileFor(blob('kick.wav'), [file('kick.mp3'), file('kick.wav')])?.name).toBe('kick.wav');
        expect(fileFor(blob('kick.wav'), [file('snare.wav')])).toBeNull();
        // Only a sound file stands in by its stem.
        expect(namesMatch(blob('kick.wav'), 'kick.txt')).toBe(false);
        expect(fileFor(blob('kick.wav'), [file('kick.txt'), file('Kick.mp3')])?.name).toBe('Kick.mp3');
        expect(namesMatch(blob('piano.sf2'), 'piano.sf2')).toBe(true);
    });
});
