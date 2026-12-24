/**
 * "Pause loopers" said in the field holds every looper of the served patch
 * through the session (`fire <node>.pause`). Once the engine says one is held
 * the field offers to resume, which lets the held ones go on (`fire <node>.play`).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildAppCommands } from '../useCommandSources';
import { useCoreRuntime } from '../../../core/coreRuntime';
import { docFromLines } from '../../../core/protocol';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const fire = vi.fn(async (_ref: string) => ({ ok: true, lines: [], reasons: [] }));
let say: (ref: string, value: string) => void = () => {};

beforeEach(() => {
    const values = new Map<string, string>();
    say = (ref, value) => void values.set(ref, value);
    const session = {
        values,
        patch: docFromLines(['node a audio.looper', 'node b audio.looper', 'node out audio.out', 'node g group.1']),
        fire,
        kinds: new Map([['group.1', { id: 'group.1', in: [], out: [], patch: true }]]),
        insides: new Map<string, { patch: ReturnType<typeof docFromLines>; layout: ReturnType<typeof docFromLines> }>(),
        readInside: vi.fn(async (kind: string) => {
            const read = { patch: docFromLines(['node inner audio.looper']), layout: docFromLines([]) };
            session.insides.set(kind, read);
            return read;
        }),
        status: 'live',
    };
    useCoreRuntime.setState({ binding: { session } as never, status: 'live' });
});

afterEach(() => {
    fire.mockClear();
    useCoreRuntime.setState({ binding: null, status: 'idle' });
});

const command = (id: string) => buildAppCommands().find((one) => one.id === `app.loopers.${id}`)!;
const offered = () => ['pause', 'resume'].filter((id) => (command(id) as { enabled?: () => boolean }).enabled?.());

async function run(id: string) {
    fire.mockClear();
    void command(id).run({} as never);
    await vi.waitFor(() => expect(fire).toHaveBeenCalled());
    return fire.mock.calls.map(([ref]) => ref);
}

describe('the loopers, all at once', () => {
    it('are held, and then the held ones go on', async () => {
        expect(offered()).toEqual(['pause']);
        expect(await run('pause')).toEqual(['a.pause', 'b.pause', 'g/inner.pause']);
        for (const looper of ['a', 'b', 'g/inner']) say(`${looper}.state`, '6');
        expect(offered()).toEqual(['resume']);
        expect(await run('resume')).toEqual(['a.play', 'b.play', 'g/inner.play']);
    });

    it('are not spoken of where there are none', () => {
        useCoreRuntime.setState({ binding: null });
        expect(offered()).toEqual([]);
    });
});
