/** The keyboard over the list of shortcuts in the field. */

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useKeybindingsStore } from '../../../store/keybindingsStore';
import { allShortcuts } from '../../Settings/settings';
import { ShortcutKeys } from '../ShortcutKeys';

const all = allShortcuts();
const named = (title: string) => all.find((action) => action.title === title)!;
const board = (over: Partial<Parameters<typeof ShortcutKeys>[0]> = {}) => {
    const onGo = vi.fn();
    render(<ShortcutKeys listed={all} looksAt={undefined} onSay={() => {}} onGo={onGo} onMove={() => {}} {...over} />);
    return onGo;
};
const key = (name: RegExp) => screen.getByRole('button', { name });

beforeEach(() => useKeybindingsStore.setState({ customBindings: {} }));
afterEach(cleanup);

it('has the key of the row that is looked at down, with what is held for it', () => {
    board({ looksAt: named('Undo') });
    expect(key(/^Ctrl\+Z: /)).toHaveClass('is-picked');
    expect(screen.getAllByRole('button', { name: 'Hold Ctrl' })[0]).toHaveAttribute('aria-pressed', 'true');
});

it('goes to the shortcut of a key that is pressed, and by the next press to the next of that key', () => {
    const onGo = board();
    fireEvent.click(key(/^Del: /));
    const first = onGo.mock.calls[0]![0];
    cleanup();
    const again = board({ looksAt: first });
    fireEvent.click(key(/^Del: /));
    const second = again.mock.calls[0]![0];
    expect(first.title).toBe('Delete Selected');
    expect(second.setting.read().combo.key).toBe('Delete');
});

it('stands up only for those that are listed, and leads to the others all the same', () => {
    const onGo = board({ listed: [named('Undo')] });
    expect(key(/^Del: /)).toHaveClass('is-beside');
    fireEvent.click(key(/^Del: /));
    expect(onGo).toHaveBeenCalledWith(expect.objectContaining({ title: 'Delete Selected' }));
});
