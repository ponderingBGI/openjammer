import { afterEach, describe, expect, it, vi } from 'vitest';
import { useCoreClock } from '../coreClock';
import type { CoreGraphBinding } from '../coreGraph';
import { useCoreLink } from '../coreLink';
import { useCoreTransport, type CoreTransportStatus } from '../coreTransport';
import { pressPlayer, takeTempo } from '../playerPress';
import { emptySong } from '../../song/emptySong';
import { useArrangementStore } from '../../store/arrangementStore';

const ok = { ok: true, lines: [], reasons: [] };
const status: CoreTransportStatus = { node: 't', state: 'stopped', position: 0, bar: 1, beat: 1, bpm: 126, meter: [4, 4], map: false, loop: false };

/** A patch with a transport that stands still at 126 BPM: what is asked of the engine, in order. */
function stage(sets: Record<string, string> = { bpm: '126', given: '126' }) {
    const asked: string[] = [];
    const say = (line: string) => { asked.push(line); return Promise.resolve(ok); };
    const session = { patch: { nodes: new Map([['t', { kind: 'ctl.transport', sets: new Map(Object.entries(sets)) }]]) }, fire: (port: string) => say(`fire ${port}`), transport: (verb: string) => say(verb) };
    const binding = {
        session,
        setInput: (node: string, input: string, value: string, _label: string, more: Record<string, string>) => say([`set ${node}.${input} ${value}`, ...Object.entries(more).map(([other, to]) => `${other} ${to}`)].join(', ')).then(() => true),
        applyEdit: (plan: () => string[]) => say(plan().at(-1)!),
    } as unknown as CoreGraphBinding;
    useCoreTransport.setState({ node: 't', status, asked: null });
    return { binding, asked };
}

const shared = { can: true, on: true, others: 1 };
const alone = { can: true, on: true, others: 0 };
const song = { bpm: 100, on: false, follow: true };

describe('a song that begins the set', () => {
    afterEach(() => {
        useCoreLink.setState({ can: false, on: false, others: 0 });
        useCoreClock.setState({ machines: [] });
        useCoreTransport.setState({ node: null, status: null, asked: null });
        useArrangementStore.setState({ arrangement: null });
        vi.restoreAllMocks();
    });

    it('gives it its tempo while nobody else plays along', async () => {
        useCoreLink.setState(alone);
        const { binding, asked } = stage();
        await pressPlayer(binding, 'p', song);
        expect(asked).toEqual(['set t.bpm 100, given 100', 'play', 'fire p.play']);
    });

    it('gives it to a patch whose tempo nobody has touched', async () => {
        const { binding, asked } = stage({});
        await pressPlayer(binding, 'p', song);
        expect(asked[0]).toBe('set t.bpm 100, given 100');
    });

    it('leaves a tempo that was set by hand, also the one a patch is made with', async () => {
        for (const bpm of ['126', '120']) {
            const { binding, asked } = stage({ bpm, given: '100' });
            await pressPlayer(binding, 'p', song);
            expect(asked).toEqual(['play', 'fire p.play']);
        }
    });

    it('goes along with the tempo others share', async () => {
        useCoreLink.setState(shared);
        const { binding, asked } = stage();
        await pressPlayer(binding, 'p', song);
        expect(asked).toEqual(['play', 'fire p.play']);
    });

    it('goes along with a machine that leads', async () => {
        useCoreClock.setState({ machines: [{ port: 'Rhythm', leads: 'on', follows: 'off', waits: false }] });
        const { binding, asked } = stage();
        await pressPlayer(binding, 'p', song);
        expect(asked).toEqual(['play', 'fire p.play']);
    });

    it('leaves a song that changes its tempo its own, unless somebody asks', async () => {
        const { binding, asked } = stage();
        useArrangementStore.setState({ arrangement: { ...emptySong(), tempos: [{ tick: 0, bpm: 120 }, { tick: 3840, bpm: 60 }] } });
        await pressPlayer(binding, 'p', song);
        expect(asked).not.toContain('set t.bpm 100');
        expect(await takeTempo(binding, 90, { byHand: true })).toBe(true);
        const { tempoBpm, tempos } = useArrangementStore.getState().arrangement!;
        expect([tempoBpm, tempos!.map(({ bpm }) => bpm)]).toEqual([90, [90, 45]]);
    });

    it('changes the shared tempo only where somebody asks for it', async () => {
        useCoreLink.setState(shared);
        const { binding, asked } = stage();
        expect(await takeTempo(binding, 100, { aside: true })).toBe(false);
        expect(asked).toEqual([]);
        expect(await takeTempo(binding, 100)).toBe(true);
        expect(asked).toEqual(['set t.bpm 100']);
    });
});
