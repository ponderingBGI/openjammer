import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { WANTED, wantsFor } from '../wants';

describe('what people want', () => {
    it('is said only of kinds there are', () => {
        expect(WANTED.filter((kind) => !existsSync(join(import.meta.dirname, '../../../core/kinds', kind)))).toEqual([]);
    });
    it('is a list of phrases, none of them empty', () => {
        expect(wantsFor('audio.reverb')).toContain('like in a cave');
        expect(WANTED.flatMap(wantsFor).filter((phrase) => !phrase)).toEqual([]);
        expect(wantsFor('no.such')).toEqual([]);
    });
});
