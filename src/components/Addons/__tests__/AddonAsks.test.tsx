/** What a dropped file that asks does with the keys: Enter is yes, Esc is no, and Space still plays the song. */

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const accept = vi.hoisted(() => vi.fn());
vi.mock('../../../core/dropFiles', () => ({ acceptAsk: accept }));

import { put, useAddonAsks } from '../../../core/addonAsks';
import type { Addon } from '../../../core/protocol';
import { AddonAsks } from '../AddonAsks';

const comfy = { id: 'comfyui', title: 'ComfyUI' } as Addon;
const heard = vi.fn((event: KeyboardEvent) => event.key);
const listen = (event: KeyboardEvent) => void heard(event);

beforeEach(() => {
    accept.mockClear();
    heard.mockClear();
    window.addEventListener('keydown', listen);
    render(<AddonAsks />);
    act(() => { put({ names: ['flux.json'], needs: [comfy], place: async () => [], at: { x: 0, y: 0 }, holder: null, state: 'asking' }); });
});

afterEach(() => {
    window.removeEventListener('keydown', listen);
    cleanup();
    useAddonAsks.setState({ asks: [] });
});

describe('a dropped file that asks', () => {
    it('is added with Enter, and leaves Space to the song', () => {
        const ask = screen.getByRole('group');
        expect(document.activeElement).toBe(ask);
        fireEvent.keyDown(ask, { key: ' ' });
        expect(heard).toHaveBeenCalledTimes(1);
        expect(accept).not.toHaveBeenCalled();
        fireEvent.keyDown(ask, { key: 'Enter' });
        expect(heard).toHaveBeenCalledTimes(1);
        expect(accept).toHaveBeenCalledWith(useAddonAsks.getState().asks[0]!.id);
    });

    it('keeps Space on a button of its own for that button', () => {
        fireEvent.keyDown(screen.getByRole('button', { name: 'Always' }), { key: ' ' });
        fireEvent.keyDown(screen.getByRole('button', { name: 'Always' }), { key: 'Enter' });
        expect(heard).not.toHaveBeenCalled();
        expect(accept).not.toHaveBeenCalled();
    });

    it('goes with Esc', () => {
        fireEvent.keyDown(screen.getByRole('group'), { key: 'Escape' });
        expect(useAddonAsks.getState().asks).toEqual([]);
    });
});
