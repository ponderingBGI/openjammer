/** Every catalogue instrument finds the family of voices it is played with. */

import { describe, it, expect } from 'vitest';
import { resolveVoiceFamily, type VoiceFamily } from '../voiceFamily';

describe('resolveVoiceFamily — instrument → timbre', () => {
    const cases: Array<[string, string, VoiceFamily]> = [
        ['gm-acoustic-grand-piano', 'Acoustic Grand Piano', 'piano'],
        ['gm-electric-piano-1', 'Electric Piano 1', 'epiano'],
        ['gm-church-organ', 'Church Organ', 'organ'],
        ['gm-vibraphone', 'Vibraphone', 'mallet'],
        ['gm-tubular-bells', 'Tubular Bells', 'bell'],
        ['karplus-acoustic', 'Acoustic Guitar', 'pluck'],
        ['gm-cello', 'Cello', 'strings'],
        ['gm-violin', 'Violin', 'strings'],
        ['gm-trumpet', 'Trumpet', 'brass'],
        ['gm-alto-sax', 'Alto Sax', 'reed'],
        ['gm-flute', 'Flute', 'flute'],
        ['gm-acoustic-bass', 'Acoustic Bass', 'bass'],
        // A real bass stays `bass`, but `\bbass\b` must NOT swallow these: a bowed
        // contrabass is a (sampler) string, and a bassoon is a (sampler) reed —
        // neither is a plucked bass.
        ['gm-contrabass', 'Contrabass', 'strings'],
        ['gm-bassoon', 'Bassoon', 'reed'],
        ['gm-lead-1-square', 'Lead 1 (square)', 'lead'],
        ['gm-pad-1-new-age', 'Pad 1 (new age)', 'pad'],
        ['gm-acoustic-snare', 'Acoustic Snare', 'percussion'],
    ];
    for (const [id, name, want] of cases) {
        it(`${name} → ${want}`, () => {
            expect(resolveVoiceFamily(id, name)).toBe(want);
        });
    }

    it('falls back to the catalogue category when no keyword matches', () => {
        expect(resolveVoiceFamily('myinst', 'Weird Thing', 'brass')).toBe('brass');
        expect(resolveVoiceFamily('myinst', 'Weird Thing', 'guitar')).toBe('pluck');
    });

    it('falls back to the warm default for a totally unknown instrument', () => {
        expect(resolveVoiceFamily('zzz', 'zzz')).toBe('keys');
    });
});
