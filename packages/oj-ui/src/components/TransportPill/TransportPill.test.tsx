import { useState } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { TransportPill } from './TransportPill';

afterEach(() => vi.useRealTimers());

describe('TransportPill', () => {
    it('renders only the parts it is given', () => {
        render(<TransportPill playing={false} onPlayToggle={() => {}} />);
        expect(screen.getAllByRole('button').map((el) => el.getAttribute('aria-label'))).toEqual(['Play']);
    });

    it('flips the play button between Play and Stop', () => {
        const onPlayToggle = vi.fn();
        const { rerender } = render(<TransportPill playing={false} onPlayToggle={onPlayToggle} />);
        fireEvent.click(screen.getByRole('button', { name: 'Play' }));
        expect(onPlayToggle).toHaveBeenCalledTimes(1);

        rerender(<TransportPill playing onPlayToggle={onPlayToggle} />);
        expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy();
    });

    it('disables record with the honest reason rather than a shrug', () => {
        render(
            <TransportPill
                playing={false}
                onPlayToggle={() => {}}
                record={{ recording: false, disabled: true, disabledReason: 'Arm a track first', onToggle: () => {} }}
            />,
        );
        const button = screen.getByRole('button', { name: 'Record' }) as HTMLButtonElement;
        expect(button.disabled).toBe(true);
        expect(button).toHaveAccessibleDescription('Arm a track first');
        expect(button.hasAttribute('title')).toBe(false);
    });

    it('shows the pending position in the muted voice', () => {
        const { container, rerender } = render(
            <TransportPill playing={false} onPlayToggle={() => {}} position={{ display: '3.2' }} />,
        );
        expect(container.querySelector('.oj-transport__position')?.className).not.toContain('is-pending');
        rerender(<TransportPill playing={false} onPlayToggle={() => {}} position={{ display: '3.2', pending: true }} />);
        expect(container.querySelector('.oj-transport__position')?.className).toContain('is-pending');
    });

    it('seeks with the typed position on Enter', () => {
        const onSeek = vi.fn();
        render(<TransportPill playing={false} onPlayToggle={() => {}} position={{ display: '1.1', onSeek }} />);
        fireEvent.click(screen.getByRole('button', { name: 'Playhead at 1.1' }));
        const input = screen.getByLabelText('Go to position') as HTMLInputElement;
        fireEvent.change(input, { target: { value: '9.3' } });
        fireEvent.keyDown(input, { key: 'Enter' });
        expect(onSeek).toHaveBeenCalledWith('9.3');
    });

    it('opens the position editor on what the readout shows, and seeks nothing when left unchanged', () => {
        const onSeek = vi.fn();
        const ref = { current: null as HTMLSpanElement | null };
        render(<TransportPill playing onPlayToggle={() => {}} position={{ display: '1.1', onSeek }} positionRef={ref} />);
        // The owner wrote a rolling playhead straight onto the readout.
        ref.current!.textContent = '3.2';
        fireEvent.click(screen.getByRole('button', { name: 'Playhead at 1.1' }));
        const input = screen.getByLabelText('Go to position') as HTMLInputElement;
        expect(input.value).toBe('3.2');
        fireEvent.blur(input);
        expect(onSeek).not.toHaveBeenCalled();
    });

    describe('tempo', () => {
        function Host({ onCommit }: { onCommit: (v: number) => void }) {
            const [value, setValue] = useState(120);
            return (
                <TransportPill
                    playing={false}
                    onPlayToggle={() => {}}
                    tempo={{ value, onCommit: (v) => { setValue(v); onCommit(v); } }}
                />
            );
        }

        function drag(dx: number, modifiers: { shiftKey?: boolean; altKey?: boolean } = {}) {
            const el = screen.getByRole('button', { name: /^Tempo/ });
            fireEvent.pointerDown(el, { button: 0, clientX: 200 });
            act(() => {
                fireEvent.pointerMove(window, { clientX: 200 + dx, ...modifiers });
            });
            act(() => {
                fireEvent.pointerUp(window);
            });
        }

        it('commits exactly ONE setTempo per drag, at 3px per BPM', () => {
            const onCommit = vi.fn();
            render(<Host onCommit={onCommit} />);
            drag(90);
            expect(onCommit).toHaveBeenCalledTimes(1);
            expect(onCommit).toHaveBeenCalledWith(150);
        });

        it('honours Shift for fine and Alt for coarse', () => {
            const onCommit = vi.fn();
            const { unmount } = render(<Host onCommit={onCommit} />);
            drag(90, { shiftKey: true });
            expect(onCommit).toHaveBeenLastCalledWith(123);
            unmount();

            render(<Host onCommit={onCommit} />);
            drag(6, { altKey: true });
            expect(onCommit).toHaveBeenLastCalledWith(130);
        });

        it('clamps to 20–300 whatever the gesture asks for', () => {
            const onCommit = vi.fn();
            const { unmount } = render(<Host onCommit={onCommit} />);
            drag(3000);
            expect(onCommit).toHaveBeenLastCalledWith(300);
            unmount();

            render(<Host onCommit={onCommit} />);
            drag(-3000);
            expect(onCommit).toHaveBeenLastCalledWith(20);
        });

        it('is the number alone', () => {
            render(<Host onCommit={() => {}} />);
            expect(screen.getByRole('button', { name: 'Tempo 120 BPM' }).textContent).toBe('120');
        });

        it('does not commit when the pointer never moved', () => {
            const onCommit = vi.fn();
            render(<Host onCommit={onCommit} />);
            drag(0);
            expect(onCommit).not.toHaveBeenCalled();
        });

        it('is inert and explains itself when there is no song', () => {
            render(
                <TransportPill
                    playing={false}
                    onPlayToggle={() => {}}
                    tempo={{ value: 120, onCommit: () => {}, disabled: true, disabledReason: 'Add a Song to set the tempo' }}
                />,
            );
            const el = screen.getByRole('button', { name: 'Tempo 120 BPM' });
            expect(el.getAttribute('aria-disabled')).toBe('true');
            expect(el.getAttribute('tabindex')).toBe('-1');
            expect(el).toHaveAccessibleDescription('Add a Song to set the tempo');
        });

        it('opens on a press, and asks for nothing when it is left as it was', () => {
            const onCommit = vi.fn();
            render(<TransportPill playing={false} tempo={{ value: 125.49, onCommit }} />);
            drag(0);
            const field = screen.getByRole('spinbutton', { name: 'Tempo in BPM' });
            expect(field).toHaveValue('125');
            fireEvent.blur(field);
            expect(onCommit).not.toHaveBeenCalled();
            drag(0);
            fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '97.55' } });
            fireEvent.keyDown(screen.getByRole('spinbutton'), { key: 'Enter' });
            expect(onCommit).toHaveBeenCalledExactlyOnceWith(97.55);
        });

        it('names what it can play in time with while it is open, and wears the one that is on', () => {
            vi.useFakeTimers();
            const onCommit = vi.fn();
            const onToggle = vi.fn();
            const pill = (on: boolean) => (
                <TransportPill playing={false} tempo={{ value: 125.5, onCommit, inTime: [{ name: 'Ableton Link', words: { hint: 'Together' }, on, others: 1, onToggle }] }} />
            );
            const { rerender } = render(pill(false));
            expect(screen.getByRole('button', { name: /^Tempo/ }).textContent).toBe('126');
            const name = screen.getByText('Ableton Link');
            expect(name.closest('[inert]')).not.toBeNull();
            drag(0);
            expect(name.closest('[inert]')).toBeNull();
            fireEvent.click(name);
            expect(onToggle).toHaveBeenCalledTimes(1);
            rerender(pill(true));
            expect(name.closest('button')).toHaveAttribute('aria-pressed', 'true');
            act(() => { vi.advanceTimersByTime(1000); });
            vi.useRealTimers();
            // It closed by itself, onto the number they share, to the hundredth.
            const tempo = screen.getByRole('button', { name: 'Tempo 125.5 BPM' });
            expect(tempo).toHaveClass('is-in-time');
            expect(tempo).toHaveAccessibleDescription(/With Ableton Link, 1 other/);
            expect(onCommit).not.toHaveBeenCalled();
        });

        it('shows the number of a machine that leads, and takes none', () => {
            const onCommit = vi.fn();
            const onToggle = vi.fn();
            const machine = { name: 'Rhythm', words: { hint: 'Leads' }, on: true, way: 'from' as const, onToggle };
            const { rerender } = render(<TransportPill playing={false} tempo={{ value: 126, onCommit, led: true, inTime: [machine] }} />);
            const tempo = screen.getByRole('button', { name: 'Tempo 126 BPM' });
            expect(tempo).toHaveAccessibleDescription(/With Rhythm/);
            fireEvent.keyDown(tempo, { key: 'ArrowUp' });
            drag(60);
            const field = screen.getByRole('spinbutton');
            expect(field).toHaveAttribute('readonly');
            fireEvent.keyDown(field, { key: 'ArrowUp' });
            fireEvent.keyDown(field, { key: 'Enter' });
            expect(onCommit).not.toHaveBeenCalled();
            // Chosen and not there: the song has its own tempo.
            rerender(<TransportPill playing={false} tempo={{ value: 126, onCommit, inTime: [{ ...machine, waits: true }] }} />);
            expect(screen.getByRole('button', { name: 'Tempo 126 BPM' })).not.toHaveClass('is-in-time');
        });

        it('steps with the arrow keys and clamps there too', () => {
            const onCommit = vi.fn();
            render(<Host onCommit={onCommit} />);
            const el = screen.getByRole('button', { name: /^Tempo/ });
            fireEvent.keyDown(el, { key: 'ArrowUp' });
            expect(onCommit).toHaveBeenLastCalledWith(121);
            fireEvent.keyDown(el, { key: 'ArrowDown', shiftKey: true });
            expect(onCommit).toHaveBeenLastCalledWith(111);
        });
    });

    it('opens the count-in popover on right-click and reports the choice', () => {
        const onCountIn = vi.fn();
        const onToggle = vi.fn();
        render(
            <TransportPill
                playing={false}
                onPlayToggle={() => {}}
                metronome={{ on: false, countInBars: 0, onToggle, onCountIn }}
            />,
        );
        const button = screen.getByRole('button', { name: 'Metronome' });
        fireEvent.contextMenu(button);
        fireEvent.click(screen.getByRole('menuitemradio', { name: '2 bars' }));
        expect(onCountIn).toHaveBeenCalledWith(2);
        expect(onToggle).not.toHaveBeenCalled();
    });

    it('opens the count-in down when there is no room above the pill', () => {
        const place = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect');
        render(<TransportPill playing={false} onPlayToggle={() => {}} metronome={{ on: false, countInBars: 0, onToggle: () => {}, onCountIn: () => {} }} />);
        const button = screen.getByRole('button', { name: 'Metronome' });
        const below = () => screen.getByRole('menu', { name: 'Count-in' }).classList.contains('is-below');
        place.mockReturnValue(new DOMRect(0, 40, 80, 90));
        fireEvent.contextMenu(button);
        expect(below()).toBe(false);
        fireEvent.click(screen.getByRole('menuitemradio', { name: 'Off' }));
        place.mockReturnValue(new DOMRect(0, -80, 80, 90));
        fireEvent.contextMenu(button);
        expect(below()).toBe(true);
        place.mockRestore();
    });

    it('toggles the click on a plain press', () => {
        const onToggle = vi.fn();
        render(
            <TransportPill
                playing={false}
                onPlayToggle={() => {}}
                metronome={{ on: false, countInBars: 0, onToggle, onCountIn: () => {} }}
            />,
        );
        fireEvent.click(screen.getByRole('button', { name: 'Metronome' }));
        expect(onToggle).toHaveBeenCalledTimes(1);
    });

    it('exposes loop as a pressed toggle', () => {
        const onToggle = vi.fn();
        render(<TransportPill playing={false} onPlayToggle={() => {}} loop={{ on: true, onToggle }} />);
        const loop = screen.getByRole('button', { name: 'Loop' });
        expect(loop.getAttribute('aria-pressed')).toBe('true');
        fireEvent.click(loop);
        expect(onToggle).toHaveBeenCalled();
    });

    describe('the play button', () => {
        /** The mark it draws, by its shape: a lone triangle is Play, a lone square is Stop. */
        function transportGlyph(container: HTMLElement) {
            const svg = container.querySelector('.oj-transport__play svg');
            if (!svg) return 'none';
            const paths = svg.querySelectorAll('path').length;
            const rects = svg.querySelectorAll('rect').length;
            if (paths === 1 && rects === 0) return 'play';
            if (paths === 0 && rects === 1) return 'stop';
            return `unknown (${paths} paths, ${rects} rects)`;
        }

        it('draws a triangle at rest and a square while it rolls', () => {
            const { container, rerender } = render(<TransportPill playing={false} onPlayToggle={() => {}} />);
            expect(transportGlyph(container)).toBe('play');
            rerender(<TransportPill playing onPlayToggle={() => {}} />);
            expect(transportGlyph(container)).toBe('stop');
        });

        it('says what it does and the key that does it', () => {
            render(<TransportPill playing={false} hint="space" onPlayToggle={() => {}} />);
            expect(screen.getByRole('button', { name: 'Play' })).toHaveAccessibleDescription('Starts and stops the transport. space');
        });
    });

    it('keeps every control in tab order, left to right', () => {
        const { container } = render(
            <TransportPill
                playing={false}
                onPlayToggle={() => {}}
                record={{ recording: false, onToggle: () => {} }}
                position={{ display: '1.1', onSeek: () => {} }}
                tempo={{ value: 120, onCommit: () => {} }}
                loop={{ on: false, onToggle: () => {} }}
                metronome={{ on: false, countInBars: 0, onToggle: () => {}, onCountIn: () => {} }}
                hint="space"
            />,
        );
        const focusables = [...container.querySelectorAll<HTMLElement>('button, [tabindex]')]
            .filter((el) => el.getAttribute('tabindex') !== '-1');
        expect(focusables.map((el) => el.getAttribute('aria-label'))).toEqual([
            'Play',
            'Record',
            'Playhead at 1.1',
            'Loop',
            'Metronome',
            'Tempo 120 BPM',
        ]);
    });
});
