import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { phraseId } from '../heardKinds';
import { RECORDED } from '../recorded';

it('every instrument that ships has a phrase to be heard by, and nothing else claims one', () => {
    for (const { kind } of RECORDED) {
        expect(phraseId(kind)).toBe(`phrase:${kind}`);
        // Missing: `bun scripts/hear-instruments.ts <kind>`.
        expect(existsSync(join(process.cwd(), 'public/heard', `${kind}.ogg`)), kind).toBe(true);
    }
    expect(phraseId('audio.reverb')).toBeUndefined();
    expect(phraseId(undefined)).toBeUndefined();
});
