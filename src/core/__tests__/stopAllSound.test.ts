import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useArrangementStore } from '../../store/arrangementStore';
import type { CoreSession } from '../CoreSession';
import { useCoreTransport } from '../coreTransport';
import { docFromLines, type Kind } from '../protocol';
import { stopAllSound } from '../stopAllSound';

const KINDS = new Map([['group.1', { id: 'group.1', in: [], out: [], patch: true } as unknown as Kind]]);
const took = { ok: true, lines: [], reasons: [] as string[] };

describe('stopping all sound', () => {
    const asked: string[] = [];
    const ask = (what: string) => vi.fn(async (words: string, node?: string) => {
        asked.push([what, node, words].filter(Boolean).join(' '));
        return words.startsWith('note gone') ? { ...took, ok: false, reasons: ['no node gone'] } : took;
    });
    const session = (lines: string[], values: [string, string][] = []) => {
        const insides = new Map();
        return {
            patch: docFromLines(lines), kinds: KINDS, insides, values: new Map(values),
            fire: ask('fire'), note: ask(''), transport: ask('transport'), mute: vi.fn(async (muted: boolean) => { asked.push(`mute ${muted}`); return { audio: null, answer: took }; }),
            readInside: async (kind: string) => { insides.set(kind, { patch: docFromLines(['node pad midi.in', 'node loop audio.looper']) }); },
        } as unknown as CoreSession & Parameters<typeof stopAllSound>[0];
    };
    beforeEach(() => {
        asked.length = 0;
        useCoreTransport.setState({ node: null, status: null, asked: null, alone: false });
        useArrangementStore.setState({ isPlaying: false });
    });

    it('lets go of every keyboard and holds every loop, inside groups too, once each', async () => {
        expect(await stopAllSound(session(['node keys keys.in', 'node loop audio.looper', 'node held audio.looper', 'node g group.1', 'node lp audio.lowpass'], [['held.state', '6']]))).toEqual([]);
        expect(asked).toEqual(['note keys off all', 'fire loop.pause', 'note g/pad off all', 'fire g/loop.pause']);
    });

    it('stops every player, which goes on without the transport', async () => {
        await stopAllSound(session(['node deck audio.player', 'node other audio.player']));
        expect(asked).toEqual(['fire deck.stop', 'fire other.stop']);
    });

    it('stops the song that plays', async () => {
        const stop = vi.spyOn(useArrangementStore.getState(), 'stop').mockImplementation(() => {});
        useArrangementStore.setState({ isPlaying: true, stop });
        useCoreTransport.setState({ node: 'transport' });
        await stopAllSound(session([]));
        expect(stop).toHaveBeenCalledOnce();
        expect(asked).toEqual([]);
    });

    it('says what did not stop', async () => {
        expect(await stopAllSound(session(['node gone keys.in', 'node keys keys.in']))).toEqual(['no node gone']);
        expect(asked).toHaveLength(2);
    });
});
