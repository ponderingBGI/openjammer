/** The keyboard of the computer, switched on and off by name. */

import { afterEach, describe, expect, it } from 'vitest';
import { modeNode, setKeysMode, setKeysModes } from '../../../core/coreKeys';
import { buildPaletteCtx } from '../../../store/actionContext';
import { useGraphStore } from '../../../store/graphStore';
import { keysCommands } from '../keysCommands';

const offered = () => keysCommands().filter(({ id, enabled }) => /^keys\.(on|off)$/.test(id) && enabled!(buildPaletteCtx())).map(({ title }) => title);
const run = (title: string) => void keysCommands().find((one) => one.title === title)!.run(buildPaletteCtx());

afterEach(() => {
    setKeysMode(1);
    setKeysModes(new Map());
    useGraphStore.setState({ selectedNodeIds: new Set() });
});

describe('the keyboard, by name', () => {
    it('goes on and off, the first one or the one that is chosen', () => {
        expect(offered()).toEqual([]);
        setKeysModes(new Map([['two', 3], ['keys', 2]]));
        expect(offered()).toEqual(['Keyboard on']);
        run('Keyboard on');
        expect(modeNode()).toBe('keys');
        expect(offered()).toEqual(['Keyboard off']);
        run('Keyboard off');
        expect(modeNode()).toBeNull();
        useGraphStore.setState({ selectedNodeIds: new Set(['two']) });
        run('Keyboard on');
        expect(modeNode()).toBe('two');
    });
});
