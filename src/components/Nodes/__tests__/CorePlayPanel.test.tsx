import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import type { GraphNode } from '../../../engine/types';
import { PlayPanel } from '../CoreLiveFaces';
import { setKeysMode, setKeysModes, useCoreKeys } from '../../../core/coreKeys';
import { CORE_KIND_KEY } from '../../../core/nodeKeys';
import { useAudioStore } from '../../../store/audioStore';
import { useGraphStore } from '../../../store/graphStore';

const node = (id: string, kind: string) => ({ id, type: 'core', position: { x: 0, y: 0 }, data: { [CORE_KIND_KEY]: kind } }) as unknown as GraphNode;

describe('the Play panel', () => {
    afterEach(() => {
        cleanup();
        useCoreKeys.setState({ playing: null, modes: new Map() });
        useAudioStore.getState().setCurrentMode(1);
    });

    it('says the keys play the node Play was pressed on, not the one of the mode', () => {
        const a = node('a', 'midi.in');
        const b = node('b', 'keys.in');
        useGraphStore.setState({ nodes: new Map([['a', a], ['b', b]]) });
        setKeysModes(new Map([['b', 2]]));
        setKeysMode(2);
        const state = (n: GraphNode, kind: string) => {
            const { container, unmount } = render(<PlayPanel node={n} kind={kind} />);
            const text = container.querySelector('.core-play__state')!.textContent;
            unmount();
            return text;
        };
        expect(state(b, 'keys.in')).toMatch(/^Keys play/);
        useCoreKeys.setState({ playing: 'a' });
        expect(state(b, 'keys.in')).not.toMatch(/^Keys play/);
        expect(state(a, 'midi.in')).toMatch(/^Keys play/);
        // Play on a node that is gone takes nothing: the mode's plays again.
        useCoreKeys.setState({ playing: 'gone' });
        expect(state(b, 'keys.in')).toMatch(/^Keys play/);
    });
});
