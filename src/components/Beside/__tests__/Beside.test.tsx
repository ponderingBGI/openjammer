/** What stands beside the canvas leaves it live. */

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
});
