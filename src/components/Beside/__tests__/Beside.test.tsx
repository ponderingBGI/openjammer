/** What stands beside the canvas leaves it live. */

import type { ReactNode } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Beside } from '../Beside';

afterEach(cleanup);

describe('beside the canvas', () => {
    it('is a part of the page and no window over it, and Escape in it closes it alone', () => {
        const close = vi.fn();
        const outer = vi.fn();
        render(<div onKeyDown={outer}><Beside label="Things" onClose={close}><button type="button">One</button></Beside></div>);
        const panel = screen.getByRole('region', { name: 'Things' });
        expect(panel).not.toHaveAttribute('aria-modal');
        fireEvent.keyDown(screen.getByRole('button', { name: 'One' }), { key: 'a' });
        expect(close).not.toHaveBeenCalled();
        outer.mockClear();
        fireEvent.keyDown(screen.getByRole('button', { name: 'One' }), { key: 'Escape' });
        expect(close).toHaveBeenCalledOnce();
        expect(outer).not.toHaveBeenCalled();
    });

    it('has room for one: the one that comes asks the one before to close, and one that cannot waits behind it', () => {
        const close = vi.fn();
        const last = vi.fn();
        const stands = (label: string, onClose: () => void) => <Beside key={label} label={label} onClose={onClose}>{label}</Beside>;
        const view = render(<>{stands('Export', close)}</>);
        view.rerender(<>{stands('Export', close)}{stands('Settings', last)}</>);
        expect(close).toHaveBeenCalledOnce();
        expect(screen.getAllByRole('region').map((panel) => panel.getAttribute('aria-label'))).toEqual(['Settings']);
        view.rerender(<>{stands('Export', close)}</>);
        expect(screen.getByRole('region', { name: 'Export' })).toBeVisible();
        expect(last).not.toHaveBeenCalled();
    });

    it('takes the keys with it, to where there is something to write, and gives them back', () => {
        const page = (open: boolean, inside: ReactNode) => <><button type="button">Opens it</button>{open && <Beside label="Things" onClose={() => {}}>{inside}</Beside>}</>;
        const view = render(page(false, null));
        const opener = screen.getByRole('button', { name: 'Opens it' });
        opener.focus();
        view.rerender(page(true, <input aria-label="Title" data-autofocus="true" />));
        expect(screen.getByRole('textbox')).toHaveFocus();
        view.rerender(page(false, null));
        expect(opener).toHaveFocus();
        view.rerender(page(true, <input aria-label="Title" />));
        expect(screen.getByRole('region')).toHaveFocus();
    });
});
