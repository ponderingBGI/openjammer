import { describe, expect, it } from 'vitest';
import { ProjectWriter } from '../webProjects';
import { WebSteps } from '../webSteps';
import { memory } from './memoryStorage';

describe('WebSteps', () => {
    it('writes a step down and says it back, in pieces of whole lines', async () => {
        const { storage, steps } = memory();
        const meta = await storage.create('A');
        const writer = new ProjectWriter({ append: (id, text) => storage.appendSteps(id, text) }, meta.id, () => {});
        const kept = new WebSteps('', writer, false);
        expect(kept.answer('steps').text).toBe('steps-pen yes\nok');
        const notes = Array.from({ length: 30 }, (_, i) => JSON.stringify({ k: 'step', id: i + 1, says: `${i}`.padEnd(9000, 'x') }));
        for (const note of notes) expect(kept.answer(`steps add ${note}`).text).toBe('ok');
        await writer.drained();
        expect(steps.get(meta.id)).toBe(`${notes.join('\n')}\n`);

        const again = new WebSteps(steps.get(meta.id)!, null, false);
        const said: string[] = [];
        let from: string | undefined = '0';
        while (from !== undefined) {
            const { text }: { text: string } = again.answer(`steps ${from}`);
            expect(text.length).toBeLessThan(80_000);
            said.push(...text.split('\n').flatMap((line) => (line.startsWith('steps-line ') ? [line.slice(11)] : [])));
            from = /^steps-next (\d+)$/m.exec(text)?.[1];
        }
        expect(said).toEqual(notes);
    });

    it('lets a tab that only reads look, and write nothing', () => {
        const kept = new WebSteps('{"k":"base"}\n', null, true);
        expect(kept.answer('steps').text).toBe('steps-line {"k":"base"}\nsteps-pen no\nok');
        expect(kept.answer('steps pen').text).toBe('steps-pen no\nok');
        expect(kept.answer('steps add {"k":"at"}').text).toMatch(/refused$/);
        expect(kept.answer('steps').text).not.toContain('"at"');
        expect(kept.answer('steps what').text).toMatch(/refused$/);
    });

    it('says and writes nothing of steps that could not be read', () => {
        const kept = new WebSteps(null, null, false);
        expect(['steps', 'steps pen', 'steps add {"k":"at"}'].map((line) => kept.answer(line).text)).toEqual(Array(3).fill(expect.stringMatching(/refused$/)));
        expect(kept.blobs()).toBeNull();
    });

    it('names the sounds an earlier moment plays', () => {
        const hash = 'a'.repeat(64);
        expect(new WebSteps(`{"k":"step","lines":["set s.sample blob:${hash}:tone.wav"]}\n`, null, false).blobs()).toEqual([hash]);
    });
});
