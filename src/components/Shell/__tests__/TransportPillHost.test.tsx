import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { getHintState, resetHints } from '@openjammer/oj-ui';
import { timebase } from '../../../song/time';
import type { GraphNode } from '../../../engine/types';

const { setSongTransportDriver, useArrangementStore } = await import('../../../store/arrangementStore');
const { useAudioStore } = await import('../../../store/audioStore');
const { useUiViewStore } = await import('../../../store/uiViewStore');
const { TransportPillHost } = await import('../TransportPillHost');
const { parseBarBeat } = await import('../barBeat');
const { resolveKeydown } = await import('../../../keymap/arbiter');
const { emptySong } = await import('../../../song/emptySong');
const { useCoreRuntime } = await import('../../../core/coreRuntime');
const { useCoreLive } = await import('../../../core/coreLiveStore');
const { useCoreTransport } = await import('../../../core/coreTransport');
const { CoreValueHub } = await import('../../../core/coreValues');
const { provideCoreParts } = await import('../../../core/coreParts');
const { CORE_PARTS } = await import('../../../core/coreMode');
const { useGraphStore } = await import('../../../store/graphStore');
const { useInk } = await import('../../../song/ink');

const IN_FOUR = timebase({ ppq: 960, tempoBpm: 120 });

describe('parseBarBeat', () => {
    it('reads the positions a musician actually types', () => {
        expect(parseBarBeat('1', IN_FOUR)).toBe(0);
        expect(parseBarBeat('3.2', IN_FOUR)).toBe(2 * 3840 + 960);
        expect(parseBarBeat('3.2.480', IN_FOUR)).toBe(2 * 3840 + 960 + 480);
    });

    it('refuses to guess rather than seeking somewhere unasked', () => {
        expect(parseBarBeat('', IN_FOUR)).toBeNull();
        expect(parseBarBeat('bar three', IN_FOUR)).toBeNull();
        expect(parseBarBeat('1.2.3.4', IN_FOUR)).toBeNull();
    });
});

describe('TransportPillHost', () => {
    beforeEach(() => {
        useArrangementStore.getState().setArrangement(null);
        useAudioStore.setState({ currentMode: 1 });
        useUiViewStore.setState({ surface: 'canvas' });
        useArrangementStore.setState({ transportAwaitedCommand: null, transportError: null, transportPending: null });
        vi.clearAllMocks();
    });

    it('shows only the sound on a canvas whose patch goes on by itself', () => {
        render(<TransportPillHost />);
        expect(screen.getByRole('button', { name: 'Start sound' })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Record' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Loop' })).toBeNull();
        expect(screen.queryByRole('button', { name: /^Tempo/ })).toBeNull();
        expect(screen.queryByRole('meter')).toBeNull();
    });

    describe('with a song', () => {
        beforeEach(() => {
            useArrangementStore.getState().setArrangement(emptySong());
        });

        const looped = () => ({ ...emptySong(), locations: [{ id: 'loop-1', kind: 'loop' as const, name: 'Loop', startTick: 0, endTick: 3840 }] });

        it('shows the place, the metronome and the tempo, and no meter or way back', () => {
            render(<TransportPillHost />);
            expect(screen.getByRole('button', { name: 'Playhead at 1.1' })).toBeInTheDocument();
            expect(screen.getByRole('button', { name: 'Metronome' })).toBeInTheDocument();
            const tempo = screen.getByRole('button', { name: 'Tempo 120 BPM' });
            expect(tempo.getAttribute('aria-disabled')).toBeNull();
            expect(tempo.textContent).toBe('120');
            expect(screen.queryByRole('meter')).toBeNull();
            expect(screen.queryByRole('button', { name: /return/i })).toBeNull();
        });

        it('says the bar and the beat, and no ticks', () => {
            render(<TransportPillHost />);
            act(() => useArrangementStore.getState().seek(3840 + 960 + 480));
            expect(screen.getByRole('button', { name: 'Playhead at 2.2' }).textContent).toBe('2.2');
        });

        it('has Record at any time, and records into the armed track with one press', () => {
            const record = vi.spyOn(useArrangementStore.getState(), 'record').mockResolvedValue(undefined);
            render(<TransportPillHost />);
            expect(screen.getByRole('button', { name: 'Record' })).toHaveAttribute('aria-pressed', 'false');
            act(() => useArrangementStore.setState({ armedTrackIds: ['track-1'] }));
            fireEvent.click(screen.getByRole('button', { name: 'Record' }));
            expect(useArrangementStore.getState().armedTrackIds).toEqual(['track-1']);
            expect(record).toHaveBeenCalledOnce();
            record.mockRestore();
        });

        it('has Loop once there is something to go round, and a first press loops it', () => {
            const empty = looped();
            render(<TransportPillHost />);
            act(() => useArrangementStore.getState().setArrangement({ ...empty, locations: [], tracks: empty.tracks.map((track) => ({ ...track, clips: [] })) }));
            expect(screen.queryByRole('button', { name: 'Loop' })).toBeNull();
            const source = { id: 'notes', kind: 'midi' as const, name: 'Notes', lengthTick: 3840, notes: [] };
            act(() => useArrangementStore.getState().setArrangement({
                ...empty, locations: [], sources: { notes: source },
                tracks: empty.tracks.map((track, i) => ({ ...track, clips: i ? [] : [{ id: 'clip', sourceId: 'notes', startTick: 0, lengthTick: 3840 }] })),
            }));
            fireEvent.click(screen.getByRole('button', { name: 'Loop' }));
            const { arrangement, loopEnabled } = useArrangementStore.getState();
            expect(arrangement!.locations).toMatchObject([{ kind: 'loop', startTick: 0 }]);
            expect(loopEnabled).toBe(true);
            fireEvent.click(screen.getByRole('button', { name: 'Loop' }));
            expect(useArrangementStore.getState().loopEnabled).toBe(false);
        });

        it('has Loop as soon as something was played, and a press puts it into the song and loops it', () => {
            const beats = vi.fn();
            HTMLElement.prototype.animate = beats;
            render(<TransportPillHost />);
            expect(screen.queryByRole('button', { name: 'Loop' })).toBeNull();
            useGraphStore.setState({ nodes: new Map([['synth', { id: 'synth', type: 'core-kind', category: 'instruments', position: { x: 0, y: 0 }, data: { name: 'Synth' }, ports: [], parentId: null, childIds: [] } as unknown as GraphNode]]) });
            const played = () => act(() => useInk.setState({ looked: {}, phrases: [{ id: 1, node: 'keys', on: 'synth', startTick: 0, startedAt: performance.now() - 2000, ticksPerMs: 1.92, along: false, notes: [0, 1, 2, 3].map((beat) => ({ pitch: 36, vel: 100, tick: beat * 960, durTick: 100 })) }] }));
            played();
            const button = screen.getByRole('button', { name: 'Loop' });
            // It began two seconds before the press, however long the button took to be drawn.
            played();
            fireEvent.click(button);
            const { arrangement, loopEnabled } = useArrangementStore.getState();
            expect(arrangement!.locations).toMatchObject([{ kind: 'loop', startTick: 0, endTick: 3840 }]);
            expect(arrangement!.tempoBpm).toBe(120);
            expect(beats, 'the tempo is seen').toHaveBeenCalledOnce();
            expect(arrangement!.tracks.flatMap((track) => track.clips)).toHaveLength(1);
            expect(loopEnabled).toBe(true);
            useInk.setState({ phrases: [] });
        });

        it('swings the metronome\'s rod while the song counts in, with the metronome off, and lets it rest after', () => {
            const { container } = render(<TransportPillHost />);
            const rod = container.querySelector<SVGGElement>('.oj-transport__rod')!;
            const lean = container.querySelector<SVGGElement>('.oj-transport__lean')!;
            const rests = lean.style.rotate;
            act(() => useArrangementStore.setState({ isPlaying: true, clickEnabled: false, countInBars: 1, transportMotion: 3 }));
            expect([rod.style.rotate, lean.style.rotate]).toEqual(['26deg', '0deg']);
            act(() => useArrangementStore.setState({ transportMotion: 1 }));
            expect(rod.style.rotate).toBe('');
            expect(lean.style.rotate).not.toBe('0deg');
            act(() => useArrangementStore.setState({ isPlaying: false, countInBars: 0, transportMotion: 0 }));
            expect(lean.style.rotate).toBe(rests);
        });

        it('drives the loop toggle through the engine', () => {
            // The song's transport (the core's), asked to loop.
            const loop = vi.fn();
            setSongTransportDriver({ play: vi.fn(), pause: vi.fn(), seek: vi.fn(), loop, lacks: () => 'lacks' });
            try {
                useArrangementStore.getState().setArrangement(looped());
                render(<TransportPillHost />);
                fireEvent.click(screen.getByRole('button', { name: 'Loop' }));
                expect(loop).toHaveBeenCalledOnce();
                expect(useArrangementStore.getState().loopEnabled).toBe(true);
            } finally {
                setSongTransportDriver(null);
            }
        });

        it('commits a clamped tempo through the arrangement store', () => {
            render(<TransportPillHost />);
            const tempo = screen.getByRole('button', { name: /^Tempo/ });
            fireEvent.keyDown(tempo, { key: 'ArrowUp', shiftKey: true });
            expect(useArrangementStore.getState().arrangement!.tempoBpm).toBe(130);
        });

        /* What the engine said of the song's transport: the readout, the reason and the way out. */
        describe('the transport says what the engine said', () => {
            const transport = (patch: Partial<ReturnType<typeof useArrangementStore.getState>>) =>
                act(() => { useArrangementStore.setState(patch); });

            it('mutes the readout while a start is unconfirmed', () => {
                const { container } = render(<TransportPillHost />);
                transport({ isPlaying: true, transportPending: 'play', transportError: null });

                expect(screen.getByRole('button', { name: 'Play' })).toBeInTheDocument();
                expect(container.querySelector('.oj-transport__position')?.className).toContain('is-pending');
            });

            /*
             * U7. The report used to render on the arrangement's sky band and
             * nowhere else — a surface the player is not looking at while they
             * press Play on the canvas. The pill is the one place a performer is
             * told about the transport.
             */
            /*
             * G-01. The reason belongs to the BUTTON that wears the warning dot
             * — that is what a pointer hovers and what a keyboard lands on. On
             * the surrounding `role="group"` it was unreachable: the button's
             * own hardcoded title still said "Play (space)", and a description
             * on a group is read on entry and never again.
             */
            it('carries the reason on the PLAY BUTTON, in ink and in words', () => {
                const { container } = render(<TransportPillHost />);
                const reason = 'Track 1 has no instrument yet — choose one on the track and it will play.';
                transport({ isPlaying: true, transportPending: null, transportError: reason, transportAwaitedCommand: 'play' });

                expect(container.querySelector('.oj-transport-host')?.getAttribute('data-transport-fault')).toBe('true');
                const play = screen.getByRole('button', { name: 'Play' });
                const describedBy = play.getAttribute('aria-describedby');
                expect(describedBy).not.toBeNull();
                expect(container.querySelector(`#${CSS.escape(describedBy!)}`)?.textContent).toContain(reason);
                // The hidden gesture that ends it is named where the dot is explained.
                expect(play).toHaveAccessibleDescription(/Press Esc to stop/);
            });

            /*
             * G-03. Escape is the ONE gesture that always means stop while a
             * start is unconfirmed — without it a performer had no way to end a
             * song the engine may still be sounding.
             */
            it('Escape stops a transport wedged on an unconfirmed start', () => {
                render(<TransportPillHost />);
                transport({ isPlaying: true, transportPending: null, transportError: 'silence', transportAwaitedCommand: 'play' });

                act(() => { resolveKeydown(new KeyboardEvent('keydown', { key: 'Escape' })); });

                expect(useArrangementStore.getState().isPlaying).toBe(false);
                // On its way back to where playing began.
                expect(useArrangementStore.getState().transportPending).toBe('seek');
            });

            it('leaves Escape alone when the transport is not wedged', () => {
                render(<TransportPillHost />);
                transport({ isPlaying: true, transportPending: null, transportError: null });

                act(() => { resolveKeydown(new KeyboardEvent('keydown', { key: 'Escape' })); });

                expect(useArrangementStore.getState().isPlaying).toBe(true);
            });

            /*
             * G-11. The pill is the same above the canvas and the timeline, and
             * the one place that says why, so it is heard on both.
             */
            it('announces the reason above the canvas and the timeline alike', () => {
                const { container } = render(<TransportPillHost />);
                transport({ isPlaying: true, transportPending: null, transportError: 'silence', transportAwaitedCommand: 'play' });

                const region = container.querySelector('.oj-transport-host__reason')!;
                expect(region.getAttribute('role')).toBe('status');
                expect(region.getAttribute('aria-live')).toBe('polite');
                expect(region.textContent).toBe('silence');

                act(() => { useUiViewStore.setState({ surface: 'arrangement' }); });
                expect(container.querySelector('.oj-transport-host__reason')?.textContent).toBe('silence');
            });

            it('shows no fault marking while the transport is simply stopped', () => {
                const { container } = render(<TransportPillHost />);
                transport({ isPlaying: false, transportPending: null, transportError: null });

                expect(container.querySelector('.oj-transport-host')?.getAttribute('data-transport-fault')).toBeNull();
            });
        });
    });

    /*
     * The chrome hands focus back to the stage after a mouse activation, so bare
     * `Tab` still switches surface the way the topbar's keycap promises. A
     * keyboard activation keeps focus, so a player traversing the pill stays in it.
     */
    describe('chrome focus', () => {
        it('releases focus after a pointer activation', () => {
            render(<TransportPillHost />);
            const play = screen.getByRole('button', { name: 'Start sound' });
            play.focus();

            fireEvent.click(play, { detail: 1 });

            expect(document.activeElement).toBe(document.body);
        });

        it('keeps focus when the same control is activated from the keyboard', () => {
            render(<TransportPillHost />);
            const play = screen.getByRole('button', { name: 'Start sound' });
            play.focus();

            fireEvent.click(play, { detail: 0 });

            expect(document.activeElement).toBe(play);
        });
    });

    describe('the space hint', () => {
        const keys = () => {
            fireEvent.pointerEnter(screen.getByRole('button', { name: 'Start sound' }), { pointerType: 'mouse' });
            const shown = getHintState().target?.keys;
            act(() => resetHints());
            return shown;
        };

        it('is said on hover, never on the pill, and only while Space is the transport key', () => {
            const { rerender, container } = render(<TransportPillHost />);
            expect(container.querySelector('kbd')).toBeNull();
            expect(keys()).toBe('space');
            // Modes 2 to 9 give Space to the sustain pedal, so the hint must go.
            useAudioStore.setState({ currentMode: 2 });
            rerender(<TransportPillHost />);
            expect(keys()).toBeUndefined();
        });

        it('is said above the timeline too, where Space plays as well', () => {
            useUiViewStore.setState({ surface: 'arrangement' });
            render(<TransportPillHost />);
            expect(keys()).toBe('space');
        });
    });

    describe('on a served patch (core=1)', () => {
        const transport = vi.fn(async (_words: string, _node?: string) => ({ ok: true, lines: [], reasons: [] }));
        const mute = vi.fn(async (muted: boolean) => ({ audio: { muted } as never, answer: { ok: true, lines: [], reasons: [] } }));
        const setInput = vi.fn(async () => true);
        let say: (ref: string, value: string) => void = () => {};
        let frames: Array<() => void> = [];

        beforeEach(() => {
            // As `main.tsx` does once the core's chunk has come.
            provideCoreParts(CORE_PARTS);
            const values = new Map<string, string>();
            const listeners = new Set<(ref: string, value: string) => void>();
            say = (ref, value) => {
                values.set(ref, value);
                for (const listener of listeners) listener(ref, value);
            };
            frames = [];
            const session = {
                status: 'live',
                values,
                patch: { nodes: new Map() },
                kinds: new Map([['ctl.transport', { id: 'ctl.transport', in: [{ name: 'bpm', flow: 'value', type: 'number', min: 10, max: 999 }], out: [] }]]),
                on: (_event: string, listener: (ref: string, value: string) => void) => {
                    listeners.add(listener);
                    return () => listeners.delete(listener);
                },
                watch: async () => ({ ok: true, lines: [], reasons: [] }),
                unwatch: async () => ({ ok: true, lines: [], reasons: [] }),
                transport,
                mute,
            };
            const hub = new CoreValueHub(session as never, (flush) => void frames.push(flush));
            useCoreRuntime.setState({ binding: { session, setInput } as never, hub, status: 'live' });
            useCoreLive.setState({ audio: { muted: false } as never, audioKnown: true });
            useCoreTransport.setState({
                node: 'clock',
                status: { node: 'clock', state: 'playing', position: 4, bar: 2, beat: 2, bpm: 96, meter: [3, 4], map: false, loop: false },
                asked: null,
            });
        });

        afterEach(() => {
            // Unmounted before the stores it reads are emptied.
            cleanup();
            provideCoreParts(null);
            useCoreRuntime.setState({ binding: null, hub: null, status: 'idle' });
            useCoreLive.setState({ audio: null, audioKnown: false });
            useCoreTransport.setState({ node: null, status: null, asked: null, alone: false });
        });

        it('takes a typed place for the song\'s, so Stop returns to it', async () => {
            const seek = vi.fn();
            const { seek: real } = useArrangementStore.getState();
            onTestFinished(() => useArrangementStore.setState({ arrangement: null, seek: real }));
            useArrangementStore.setState({ arrangement: emptySong(), seek });
            await act(async () => { render(<TransportPillHost />); });
            fireEvent.click(screen.getByLabelText('Playhead at 2.2'));
            const field = screen.getByRole('textbox');
            fireEvent.change(field, { target: { value: '5.1' } });
            fireEvent.keyDown(field, { key: 'Enter' });
            fireEvent.blur(field);
            expect(seek).toHaveBeenCalledWith(4 * 3840);
            expect(transport).not.toHaveBeenCalled();
        });

        it('shows the place asked for at once while nothing plays, before the engine is there', async () => {
            onTestFinished(() => useArrangementStore.setState({ arrangement: null, playheadTick: 0, transportPending: null }));
            useArrangementStore.setState({ arrangement: emptySong(), isPlaying: false, playheadTick: 4 * 3840, transportPending: 'seek', transportAwaitedCommand: null });
            await act(async () => { render(<TransportPillHost />); });
            expect(screen.getByLabelText('Playhead at 5.1')).toBeTruthy();
            // Answered: the engine's own bar and beat again.
            act(() => useArrangementStore.setState({ transportPending: null }));
            expect(screen.getByLabelText('Playhead at 2.2')).toBeTruthy();
        });

        it('plays and pauses the patch\'s transport, shows its tempo and its bar and beat', async () => {
            await act(async () => {
                render(<TransportPillHost />);
            });
            expect(screen.getByRole('button', { name: 'Tempo 96 BPM' })).toBeInTheDocument();
            const readout = screen.getByLabelText('Playhead at 2.2');
            // While it rolls, the engine's watched bar and beat are written straight onto the readout.
            act(() => {
                say('clock.bar_number', '3');
                say('clock.beat_number', '1');
                for (const flush of frames.splice(0)) flush();
            });
            expect(readout.textContent).toBe('3.1');

            await act(async () => {

                fireEvent.click(screen.getByRole('button', { name: 'Pause' }));

            });
            expect(transport).toHaveBeenLastCalledWith('pause', 'clock');
            // Shown at once, ahead of the engine's word.
            expect(screen.getByRole('button', { name: 'Play' })).toBeInTheDocument();
            await act(async () => {
                fireEvent.click(screen.getByRole('button', { name: 'Play' }));
            });
            expect(transport).toHaveBeenLastCalledWith('play', 'clock');
            expect(mute).not.toHaveBeenCalled();
        });

        it('shows Stop recording only once the engine\'s transport rolls, and a press before then does nothing', async () => {
            const record = vi.spyOn(useArrangementStore.getState(), 'record');
            useArrangementStore.getState().setArrangement(emptySong());
            // Record was pressed: the engine records once its transport rolls.
            useArrangementStore.setState({ armedTrackIds: ['x'], isRecording: true, isPlaying: true, transportPending: 'play' });
            await act(async () => {
                render(<TransportPillHost />);
            });
            const button = screen.getByRole('button', { name: 'Record' });
            expect(button.getAttribute('aria-pressed')).toBe('false');
            fireEvent.click(button);
            expect(record).not.toHaveBeenCalled();
            // It rolls: now it records.
            act(() => useArrangementStore.setState({ transportPending: null }));
            expect(screen.getByRole('button', { name: 'Stop recording' }).getAttribute('aria-pressed')).toBe('true');
            record.mockRestore();
            useArrangementStore.setState({ armedTrackIds: [], isRecording: false, isPlaying: false });
        });

        it('follows the transport\'s watched bpm through a glide that says no status', async () => {
            await act(async () => {
                render(<TransportPillHost />);
            });
            expect(screen.getByRole('button', { name: 'Tempo 96 BPM' })).toBeInTheDocument();
            // A glide to 132: the status said 96 as it began, the output goes on.
            act(() => {
                say('clock.bpm', '118.4');
                for (const flush of frames.splice(0)) flush();
            });
            expect(screen.getByRole('button', { name: 'Tempo 118 BPM' })).toBeInTheDocument();
            act(() => {
                say('clock.bpm', '132');
                for (const flush of frames.splice(0)) flush();
            });
            expect(screen.getByRole('button', { name: 'Tempo 132 BPM' })).toBeInTheDocument();
        });

        it('opens the position editor on the watched bar and beat, not the last status', async () => {
            await act(async () => {
                render(<TransportPillHost />);
            });
            act(() => {
                say('clock.bar_number', '5');
                say('clock.beat_number', '3');
                for (const flush of frames.splice(0)) flush();
            });
            await act(async () => {
                fireEvent.click(screen.getByRole('button', { name: 'Playhead at 5.3' }));
            });
            const input = screen.getByLabelText('Go to position') as HTMLInputElement;
            expect(input.value).toBe('5.3');
            // Left unchanged, it goes nowhere: not back to the status's 2.2.
            await act(async () => {
                fireEvent.blur(input);
            });
            expect(transport).not.toHaveBeenCalled();
        });

        it('sets the tempo as an edit of the transport\'s bpm', async () => {
            await act(async () => {
                render(<TransportPillHost />);
            });
            const tempo = screen.getByRole('button', { name: 'Tempo 96 BPM' });
            await act(async () => {
                fireEvent.keyDown(tempo, { key: 'ArrowUp' });
            });
            expect(setInput).toHaveBeenLastCalledWith('clock', 'bpm', '97', 'Set tempo');
            await act(async () => {
                fireEvent.keyDown(tempo, { key: 'Enter' });
            });
            const field = screen.getByRole('spinbutton', { name: 'Tempo in BPM' });
            await act(async () => {
                fireEvent.change(field, { target: { value: '132' } });
            });
            await act(async () => {
                fireEvent.keyDown(field, { key: 'Enter' });
            });
            expect(setInput).toHaveBeenLastCalledWith('clock', 'bpm', '132', 'Set tempo');
        });

        it('says the engine has no sound card while a transport plays silently', async () => {
            useCoreLive.setState({ audio: null, audioKnown: true });
            await act(async () => {
                render(<TransportPillHost />);
            });
            const why = 'The engine plays nothing: it was started without a sound card. Start it again with oj serve --play.';
            expect(screen.getByRole('button', { name: 'Pause' })).toHaveAccessibleDescription(new RegExp(why.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
            expect(screen.getByRole('status').textContent).toBe(why);
        });

        it('with no song and nothing that sounds by itself, is at 1.1 and 120, ready to play', async () => {
            useCoreTransport.setState({ node: null, status: null, asked: null, alone: false });
            await act(async () => {
                render(<TransportPillHost />);
            });
            expect(screen.getByRole('button', { name: 'Play' })).toBeInTheDocument();
            expect(screen.getByLabelText('Playhead at 1.1').textContent).toBe('1.1');
            expect(screen.getByRole('button', { name: 'Tempo 120 BPM' }).textContent).toBe('120');
            expect(screen.getByRole('button', { name: 'Record' })).toBeInTheDocument();
            for (const name of ['Loop', 'Metronome']) expect(screen.queryByRole('button', { name })).toBeNull();
            // A place put on the empty timeline is shown, song or none.
            act(() => useArrangementStore.getState().seek(2 * 3840));
            expect(screen.getByLabelText('Playhead at 3.1').textContent).toBe('3.1');
        });

        it('holds a patch that sounds by itself, and lets it sound again', async () => {
            useCoreTransport.setState({ node: null, status: null, asked: null, alone: true });
            await act(async () => {
                render(<TransportPillHost />);
            });
            expect(screen.queryByRole('button', { name: /^Tempo/ })).toBeNull();
            await act(async () => {
                fireEvent.click(screen.getByRole('button', { name: 'Hold all sound' }));
            });
            expect(mute).toHaveBeenLastCalledWith(true);
            act(() => useCoreLive.setState((state) => ({ audio: { ...state.audio!, muted: true } })));
            await act(async () => {
                fireEvent.click(screen.getByRole('button', { name: 'Start sound' }));
            });
            expect(mute).toHaveBeenLastCalledWith(false);
            expect(transport).not.toHaveBeenCalled();
        });
    });
});
