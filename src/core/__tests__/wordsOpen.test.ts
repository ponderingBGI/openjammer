import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useGraphStore } from '../../store/graphStore';
import { useUiViewStore } from '../../store/uiViewStore';
import { useHands } from '../../song/hands';
import { useInk } from '../../song/ink';
import type { CoreGraphBinding } from '../coreGraph';
import type { CoreParts } from '../coreMode';
import { coreParts, provideCoreParts } from '../coreParts';
import { useCoreRuntime } from '../coreRuntime';
import { parseTransportLine, useCoreTransport } from '../coreTransport';
import { CORE_KIND_KEY } from '../nodeKeys';
import { pressLine, startTapping, stepLine, stepOut, stopTapping, useWordsOpen } from '../wordsOpen';
import { openWords } from '../wordsStay';

/** An engine whose song is where the test puts it. */
let position = 0;
const asked: string[] = [];
const says = (state: string) => `clock ${state} position=${position} bar=1 beat=1 bpm=120 meter=4/4`;
const stands = (state: 'playing' | 'stopped') => useCoreTransport.setState({ node: 'clock', status: parseTransportLine(says(state)), asked: null });
const words = () => (useGraphStore.getState().nodes.get('words')!.data as Record<string, unknown>).lyrics;

beforeEach(() => {
    position = 0;
    asked.length = 0;
    const session = {
        transport: (verb: string) => {
            if (verb) asked.push(verb);
            return Promise.resolve({ ok: true, lines: [{ head: 'transport', rest: says('playing') }], reasons: [] });
        },
    };
    useCoreRuntime.setState({ binding: { session } as unknown as CoreGraphBinding });
    useGraphStore.setState({ nodes: new Map([['words', { id: 'words', type: 'core', position: { x: 0, y: 0 }, data: { [CORE_KIND_KEY]: 'text.lyrics', lyrics: 'One\nTwo\nThree' } } as never]]) });
    vi.spyOn(useGraphStore.getState(), 'updateNodeData').mockImplementation(((id: string, data: object) => {
        const node = useGraphStore.getState().nodes.get(id)!;
        useGraphStore.setState({ nodes: new Map([[id, { ...node, data: { ...node.data, ...data } }]]) });
    }) as never);
    openWords('words');
});

afterEach(() => {
    vi.restoreAllMocks();
    stopTapping();
    useCoreRuntime.setState({ binding: null });
    useCoreTransport.setState({ node: null, status: null });
    useUiViewStore.setState({ surface: 'canvas', wordsNodeId: null });
    sessionStorage.clear();
});

describe('the words that are open', () => {
    it('are timed line by line, and written down once with the last one', async () => {
        stands('playing');
        await startTapping();
        for (const at of [4.2, 8.3]) {
            position = at;
            await stepLine(1);
        }
        expect(words()).toBe('One\nTwo\nThree');
        position = 13.2;
        await stepLine(1);
        expect(words()).toBe('[2] One\n[3] Two\n[4.2] Three');
        expect(useWordsOpen.getState().tapping).toBeNull();
    });

    it('start the song also while something is still being played, whose Stop is not meant', async () => {
        stands('stopped');
        const toggled = vi.fn();
        const were = coreParts();
        provideCoreParts({ transport: { toggleCoreTransport: toggled } } as unknown as CoreParts);
        useHands.setState({ playing: true, clock: { from: 0, since: 0, ticksPerMs: 2 } });
        const ended = vi.spyOn(useInk.getState(), 'end').mockImplementation(() => useHands.setState({ playing: false, clock: null }));
        await startTapping();
        expect(ended).toHaveBeenCalledOnce();
        expect(toggled).toHaveBeenCalledOnce();
        provideCoreParts(were);
    });

    it('keep what was tapped when they are closed halfway', async () => {
        stands('playing');
        await startTapping();
        position = 4;
        await stepLine(1);
        // As Tab does: the canvas is back before the sheet is gone.
        useUiViewStore.getState().setSurface('canvas');
        stopTapping();
        expect(words()).toBe('[2] One\nTwo\nThree');
    });

    it('move the song while it stands, and nothing while it plays', async () => {
        stands('playing');
        pressLine(2);
        await stepLine(1);
        expect(asked).toEqual([]);
        stands('stopped');
        await stepLine(1);
        pressLine(2);
        expect(asked).toEqual(['seek 8', 'seek 16']);
        expect(words()).toBe('One\nTwo\nThree');
    });

    it('are gone through by hand where there is no transport', async () => {
        await stepLine(1);
        await stepLine(1);
        expect(useWordsOpen.getState().held).toBe(1);
        await stepLine(-1);
        expect(useWordsOpen.getState().held).toBe(0);
        stepOut();
        expect(useWordsOpen.getState().held).toBeNull();
        expect(useUiViewStore.getState().surface).toBe('canvas');
    });
});
