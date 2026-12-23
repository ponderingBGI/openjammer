import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VideoInPanel, VideoOutPanel } from '../CoreVideo';
import { CoreSession } from '../../../core/CoreSession';
import { useCoreRuntime } from '../../../core/coreRuntime';
import { useGraphStore } from '../../../store/graphStore';
import type { GraphNode } from '../../../engine/types';

const where = vi.hoisted(() => ({ page: false }));

vi.mock('../../../core/coreSwitch', async (actual) => ({
    ...(await actual<typeof import('../../../core/coreSwitch')>()),
    inWebCore: () => where.page,
}));

/** An engine that answers `videos` with what `now` holds, and one frame of 2 by 1. */
function engine(now: { lines: { head: string; rest: string }[] }) {
    const heard = new Map<string, () => void>();
    const pixels = `cam.picture 2x1 ${btoa(String.fromCharCode(9, 9, 9, 255, 9, 9, 9, 255))}`;
    const session = {
        request: async (line: string) => ({ ok: true, reasons: [], lines: line === 'videos' ? now.lines : line.startsWith('pixels') ? [{ head: 'pixels', rest: pixels }] : [] }),
        on: (event: string, listener: () => void) => {
            heard.set(event, listener);
            return () => heard.delete(event);
        },
        videos: CoreSession.prototype.videos,
        patch: { nodes: new Map(), wires: [] },
        kinds: new Map(),
        insides: new Map(),
    };
    return { session, changed: () => heard.get('videosChanged')?.() };
}

const cam = (data: Record<string, unknown> = {}) => ({ id: 'cam', type: 'utility', data: { from: '', live: 1, ...data }, position: { x: 0, y: 0 }, ports: [] }) as unknown as GraphNode;

describe('the card of live video coming in', () => {
    const update = vi.fn();
    const was = useGraphStore.getState().updateNodeData;
    beforeEach(() => {
        where.page = false;
        update.mockClear();
        useGraphStore.setState({ updateNodeData: update as never });
    });
    afterEach(() => {
        useGraphStore.setState({ updateNodeData: was });
        useCoreRuntime.setState({ binding: null, status: 'idle' });
    });

    it('offers every source, one that comes later too, and one chosen that is away', async () => {
        const now = { lines: [{ head: 'video', rest: 'Webcam' }] };
        const { session, changed } = engine(now);
        useCoreRuntime.setState({ binding: { session } as never, status: 'live' });
        render(<VideoInPanel node={cam({ from: 'Stage' })} />);
        fireEvent.click(screen.getByRole('combobox'));
        const names = () => screen.getAllByRole('option').map((option) => option.textContent);
        await waitFor(() => expect(names()).toEqual(['Any camera', 'Webcam', 'Stage']));
        now.lines.push({ head: 'video', rest: 'OBS Virtual Camera' });
        act(changed);
        await waitFor(() => expect(names()).toEqual(['Any camera', 'Webcam', 'OBS Virtual Camera', 'Stage']));
        fireEvent.click(screen.getByRole('option', { name: 'Webcam' }));
        expect(update).toHaveBeenCalledWith('cam', { from: 'Webcam' });
    });

    it('a press on the picture holds the frame, and another lets it go on', async () => {
        const { session } = engine({ lines: [] });
        useCoreRuntime.setState({ binding: { session } as never, status: 'live' });
        const card = render(<VideoInPanel node={cam()} />);
        fireEvent.click(await screen.findByRole('button', { name: 'cam: hold the frame' }));
        expect(update).toHaveBeenLastCalledWith('cam', { live: 0 });
        card.rerender(<VideoInPanel node={cam({ live: 0 })} />);
        expect(screen.getByText('Held')).toBeTruthy();
        fireEvent.click(screen.getByRole('button', { name: 'cam: hold the frame' }));
        expect(update).toHaveBeenLastCalledWith('cam', { live: 1 });
    });

    it('is a camera in a page too, and nothing goes out to other programs from there', () => {
        where.page = true;
        const card = render(<VideoInPanel node={cam()} />);
        expect(screen.getByRole('combobox')).toBeTruthy();
        expect(screen.getByText('No video')).toBeTruthy();
        card.rerender(<VideoOutPanel node={cam()} />);
        expect(screen.getByText('No picture')).toBeTruthy();
    });
});
