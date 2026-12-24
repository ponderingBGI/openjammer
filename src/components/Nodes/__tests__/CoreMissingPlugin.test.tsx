/** The card of a plugin that is not here: a button that gets it when the app can, else only the word it had. */

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const more = vi.hoisted(() => ({ fetchFor: vi.fn(async () => undefined) }));
vi.mock('../../../core/morePlugins', async (original) => ({ ...(await original<typeof import('../../../core/morePlugins')>()), ...more }));

import { CoreMissingPlugin } from '../CoreMissingPlugin';
import { nodeKeys } from '../selectedNodeKeys';
import { useMorePlugins, type Offered } from '../../../core/morePlugins';
import { useCoreRuntime } from '../../../core/coreRuntime';
import type { CoreGraphBinding } from '../../../core/coreGraph';
import type { Kind } from '../../../core/protocol';
import type { GraphNode } from '../../../engine/types';

const DEXED: Offered = { id: 'asb2m10/dexed', name: 'Dexed', by: 'Digital Suburban', words: [] };
const kind = { id: 'clap.com.digital-suburban.dexed', in: [], out: [], plugin: { format: 'clap', name: 'Dexed', vendor: 'Digital Suburban', installed: false } } as unknown as Kind;
const node = { id: 'fm', position: { x: 10, y: 100 } } as unknown as GraphNode;
const binding = {} as CoreGraphBinding;
const card = () => render(<CoreMissingPlugin node={node} kind={kind}><i>Not here</i></CoreMissingPlugin>);

beforeEach(() => {
    vi.stubGlobal('__TAURI__', { core: { invoke: async () => undefined }, event: { listen: async () => () => undefined } });
    useCoreRuntime.setState({ binding });
    useMorePlugins.setState({ offered: [DEXED] });
});
afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    more.fetchFor.mockClear();
    useCoreRuntime.setState({ binding: null });
    useMorePlugins.setState({ offered: [] });
});

it('gets it with one press, or Enter on the chosen card, just above the card', () => {
    card();
    fireEvent.click(screen.getByRole('button', { name: 'Get Dexed' }));
    expect(more.fetchFor).toHaveBeenCalledExactlyOnceWith(binding, DEXED, kind, expect.anything(), { x: 10, y: 44 }, null);
    expect(nodeKeys('fm')!.enter!()).toBe(true);
    expect(more.fetchFor).toHaveBeenCalledTimes(2);
});

it('says only that it is missing when the app cannot fetch it', () => {
    useMorePlugins.setState({ offered: [] });
    card();
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByText('Not here')).toBeTruthy();
    expect(nodeKeys('fm')).toBeUndefined();
});
