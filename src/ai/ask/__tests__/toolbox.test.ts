import { describe, expect, it } from 'vitest';
import { lineHelp } from '../lineHelp';
import { MUSIC_LINES, parseMusic } from '../music';
import { ASK_TOOLS } from '../toolbox';

const edit = ASK_TOOLS.find(({ name }) => name === 'edit')!.description;

describe('the words of the tools', () => {
    it('an edit is told in as much as every agent reads', () => {
        expect(edit.length).toBeLessThanOrEqual(4000);
    });

    it('an edit names every line of music, and those it marks have more to read', () => {
        for (const word of new Set(MUSIC_LINES.map((line) => line.split(' ')[0]!))) expect(edit, word).toMatch(new RegExp(`(^|, )${word}\\b`, 'm'));
        const marked = [...edit.matchAll(/(?:^|, )(\w+)\*/gm)].map(([, word]) => word!);
        expect(marked.length).toBeGreaterThan(10);
        for (const word of marked) expect(lineHelp(word), word).toHaveProperty('text');
        expect(lineHelp('share at')).toMatchObject({ text: expect.stringMatching(/^share .*\nat /) });
        expect(lineHelp('')).toMatchObject({ refused: expect.stringContaining('tempo, meter') });
    });

    it('its examples are lines that can be written', () => {
        const examples = edit.split('\n').filter((line) => /^(notes|chords|drums|clear|bars|key|automate|share) /.test(line.replace('*', ''))).map((line) => line.replace('*', '').split('   (')[0]!);
        expect(examples.length).toBeGreaterThan(6);
        for (const line of examples) expect(typeof parseMusic(line), line).toBe('object');
    });
});
