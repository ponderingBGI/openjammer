/**
 * The pill's transport on the core: status lines read, the transport chosen,
 * what a press asks for and shows at once, and the engine's word taking over.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CoreAnswer, CoreSession, CoreSessionEvents } from '../CoreSession';
import { useArrangementStore } from '../../store/arrangementStore';
import { useCoreLive } from '../coreLiveStore';
import {
    attachCoreTransport,
    barBeat,
    firstTransport,
    isPlayed,
    isRolling,
    parseTransportLine,
    seekCoreTransport,
    seekPlace,
    setCoreTempo,
    rollCoreTransport,
    soundsByItself,
    toggleCoreTransport,
    transportRolling,
    useCoreTransport,
} from '../coreTransport';
import { applyOp, docFromLines, parseOp, type Kind } from '../protocol';
import type { CoreGraphBinding } from '../coreGraph';
import shipped from './fixtures/kinds';

const KINDS = new Map((shipped as Kind[]).map((kind) => [kind.id, kind]));

describe('reading a transport', () => {
    it('reads a status line, and turns away one that is not', () => {
        expect(parseTransportLine('clock playing position=4.5 bar=2 beat=2 bpm=96 meter=3/4 loop=off count=0 map=none frame=134400')).toEqual({
            node: 'clock',
            state: 'playing',
            position: 4.5,
            bar: 2,
            beat: 2,
            bpm: 96,
            meter: [3, 4],
            map: false,
            loop: false,
        });
        expect(parseTransportLine('clock counting position=0 bar=1 beat=1 bpm=120 meter=6/8 map=given')).toMatchObject({ state: 'counting', meter: [6, 8], map: true });
        // For the bar of those it plays in time with: Play was pressed, so it rolls.
        expect(isRolling(parseTransportLine('clock waiting position=0 bpm=125.5')?.state)).toBe(true);
        expect(parseTransportLine('clock dancing position=0')).toBeNull();
        expect(parseTransportLine('')).toBeNull();
    });

    it('chooses the first transport the patch holds', () => {
        expect(firstTransport(docFromLines(['node out audio.out', 'node b ctl.transport', 'node a ctl.transport']))).toBe('b');
        expect(firstTransport(docFromLines(['node out audio.out']))).toBeNull();
    });

    it('knows a patch that goes on by itself from one only hands play', () => {
        const alone = (patch: readonly string[]) => soundsByItself(docFromLines(patch), KINDS);
        const played = ['node keys keys.in', 'node synth audio.poly', 'node out audio.out', 'wire keys.notes -> synth.notes', 'wire synth.audio -> out.audio'];
        expect(alone(played)).toBe(false);
        // Lying there unwired, it feeds nothing.
        expect(alone([...played, 'node osc audio.saw'])).toBe(false);
        // A slow wave on the wheel makes no sound, and a microphone is sung into: Play and the tempo stay.
        expect(alone([...played, 'node lfo ctl.lfo', 'wire lfo.out -> synth.bend'])).toBe(false);
        expect(alone([...played, 'node mic audio.in', 'node room audio.reverb', 'wire mic.audio -> room.audio', 'wire room.audio -> out.audio'])).toBe(false);
        expect(alone(['node osc audio.saw', 'node lfo ctl.lfo', 'node out audio.out', 'wire lfo.out -> osc.freq', 'wire osc.audio -> out.audio'])).toBe(true);
        expect(alone(['node osc audio.saw', 'node out audio.out', 'wire osc.audio -> out.audio'])).toBe(true);
        // What presses a speaker's `keep` is not heard.
        expect(alone([...played, 'node pad ctl.trigger', 'wire pad.press -> out.keep'])).toBe(false);
        // A track that counts along with the transport plays what the hands play, or nothing.
        const track = ['node clock ctl.transport', 'node lane timeline.track', 'wire clock.beat -> lane.clock', 'node bass audio.voice', 'wire lane.notes -> bass.notes', 'wire bass.audio -> out.audio'];
        expect(alone([...played, ...track])).toBe(false);
        expect(alone([...played, ...track, 'wire keys.notes -> lane.input'])).toBe(false);
        // A kit under the hand is as silent as a synth under its keyboard, and so are a sample nothing starts and an effect nothing runs into.
        expect(alone([...played, 'node kit audio.drums', 'wire kit.audio -> out.audio'])).toBe(false);
        expect(alone(['node kick audio.sample', 'node out audio.out', 'wire kick.audio -> out.audio'])).toBe(false);
        expect(alone([...played, 'node echo audio.delay', 'wire echo.audio -> out.audio'])).toBe(false);
        // A sequencer waits for the song, unless something else steps it.
        const steps = [...played, 'node steps note.steps beats=0.25', 'node low audio.voice', 'wire steps.notes -> low.notes', 'wire low.audio -> out.audio'];
        expect(alone(steps)).toBe(false);
        expect(alone([...steps, 'node osc audio.saw', 'node out2 audio.out', 'wire osc.audio -> out2.audio'])).toBe(false);
        expect(alone([...steps, 'node beat ctl.pulse', 'wire beat.tick -> steps.step'])).toBe(true);
        // Decks with no song on them yet are silent.
        expect(alone(['node decks audio.decks', 'node out audio.out', 'wire decks.audio -> out.audio'])).toBe(false);
        // A looper plays on what it holds.
        expect(alone(['node loop audio.looper', 'node out audio.out', 'wire loop.audio -> out.audio'])).toBe(true);
    });

    it('writes bar.beat and reads a typed one as the place a seek names', () => {
        expect(barBeat(3, 2)).toBe('3.2');
        expect(barBeat(0, 0)).toBe('1.1');
        // The engine counts the beats, in its meters (oj-transport's
        // a_seek_to_a_bar_goes_there_in_the_meters_it_has, 3/4's missing
        // fourth beat included).
        expect(seekPlace('1.1')).toBe('1:1');
        expect(seekPlace('3.2')).toBe('3:2');
        expect(seekPlace('3:2')).toBe('3:2');
        expect(seekPlace('2')).toBe('2:1');
        expect(seekPlace('0.1')).toBeNull();
        expect(seekPlace('2.0')).toBeNull();
        expect(seekPlace('soon')).toBeNull();
    });
});

/** A session that answers every request with `ok` (or what `answers` says) and lets a test say news. */
function fakeSession(lines: string[]) {
    const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
    const asked: string[] = [];
    const answers = new Map<string, CoreAnswer>();
    const patch = docFromLines(lines);
    const session = {
        status: 'live',
        patch,
        kinds: new Map(),
        on<K extends keyof CoreSessionEvents>(event: K, listener: CoreSessionEvents[K]) {
            const set = listeners.get(event) ?? new Set();
            listeners.set(event, set);
            set.add(listener as (...args: unknown[]) => void);
            return () => set.delete(listener as (...args: unknown[]) => void);
        },
        transport(words: string, node?: string) {
            const line = ['transport', node, words].filter(Boolean).join(' ');
            asked.push(line);
            return Promise.resolve(answers.get(line) ?? { ok: true, lines: [], reasons: [] });
        },
        request(line: string) {
            asked.push(line);
            return Promise.resolve(answers.get(line) ?? { ok: true, lines: [], reasons: [] });
        },
        mute(muted: boolean) {
            asked.push(muted ? 'audio mute' : 'audio unmute');
            return Promise.resolve({ audio: null, answer: { ok: true, lines: [], reasons: [] } });
        },
    };
    const say = (event: string, ...args: unknown[]) => {
        for (const listener of listeners.get(event) ?? []) listener(...args);
    };
    const edit = (op: string) => {
        const parsed = parseOp(op)!;
        applyOp(patch, parsed);
        say('op', parsed, op);
    };
    return { session: session as unknown as CoreSession, asked, answers, say, edit };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

afterEach(() => {
    useCoreLive.setState({ audio: null, audioKnown: false });
});

describe('the transport store', () => {
    it('follows the first transport, asks where it is, and takes the news said to everyone', async () => {
        const { session, asked, answers, say } = fakeSession(['node clock ctl.transport bpm=96', 'node click audio.click']);
        answers.set('transport clock', { ok: true, lines: [{ head: 'transport', rest: 'clock playing position=2 bar=1 beat=3 bpm=96 meter=3/4 map=none frame=1' }], reasons: [] });
        const detach = attachCoreTransport(session);
        await settle();
        expect(asked).toEqual(['transport clock']);
        expect(useCoreTransport.getState()).toMatchObject({ node: 'clock', status: { state: 'playing', bpm: 96, bar: 1, beat: 3 } });
        expect(transportRolling(useCoreTransport.getState())).toBe(true);

        // Another client paused it: the news line says so.
        say('transport', 'clock', 'clock paused position=2 bar=1 beat=3 bpm=96 meter=3/4 map=none frame=9');
        expect(useCoreTransport.getState().status?.state).toBe('paused');
        expect(transportRolling(useCoreTransport.getState())).toBe(false);
        // News of a transport the pill does not play changes nothing.
        say('transport', 'other', 'other playing position=0 bar=1 beat=1 bpm=60 meter=4/4 map=none frame=9');
        expect(useCoreTransport.getState().status?.state).toBe('paused');

        detach();
        expect(useCoreTransport.getState()).toEqual({ node: null, status: null, asked: null, alone: false });
    });

    it('is not played by anybody while it only runs since the patch was opened and nothing is heard of it', async () => {
        const hands = ['node clock ctl.transport', 'node keys keys.in', 'node synth audio.poly', 'wire keys.notes -> synth.notes'];
        const runs = async (lines: string[]) => {
            const { session, say, asked } = fakeSession(lines);
            const detach = attachCoreTransport(session);
            await settle();
            say('transport', 'clock', 'clock playing position=0 bar=1 beat=1 bpm=120 meter=4/4');
            const view = useCoreTransport.getState();
            return { asked, say, detach, played: isPlayed(view, null), withSong: isPlayed(view, {}) };
        };
        const still = await runs(hands);
        expect([still.played, still.withSong]).toEqual([false, true]);
        useArrangementStore.setState({ arrangement: { tracks: [] } as never });
        expect(still.asked, 'a song that begins on it stands').toContain('transport clock pause');
        useArrangementStore.setState({ arrangement: null });
        // Stopped and started, it is somebody's.
        still.say('transport', 'clock', 'clock paused position=0 bar=1 beat=1 bpm=120 meter=4/4');
        still.say('transport', 'clock', 'clock playing position=0 bar=1 beat=1 bpm=120 meter=4/4');
        expect(isPlayed(useCoreTransport.getState(), null)).toBe(true);
        still.detach();
        // A player may be heard with it.
        const heard = await runs([...hands, 'node song audio.player']);
        expect(heard.played).toBe(true);
        heard.detach();
    });

    it('reads whether the patch goes on by itself once for an edit of many lines, when it ends', () => {
        const { session, say } = fakeSession(['node osc audio.saw', 'node out audio.out']);
        const detach = attachCoreTransport(session);
        let read = 0;
        const wires = session.patch.wires;
        const each = wires[Symbol.iterator].bind(wires);
        wires[Symbol.iterator] = () => {
            read++;
            return each();
        };
        for (const line of ['wire osc.audio -> out.audio', 'unwire out.audio', 'wire osc.audio -> out.audio']) {
            const op = parseOp(line)!;
            applyOp(session.patch, op);
            say('op', op, line, true);
        }
        expect(useCoreTransport.getState().alone).toBe(false);
        expect(read).toBe(0);
        say('settled');
        expect(useCoreTransport.getState().alone).toBe(true);
        expect(read).toBe(1);
        detach();
    });

    it('asks again for a transport the engine does not know before the new patch plays', async () => {
        vi.useFakeTimers();
        try {
            const { session, asked, answers } = fakeSession(['node clock ctl.transport']);
            answers.set('transport clock', { ok: false, lines: [], reasons: ['not a node'] });
            const detach = attachCoreTransport(session);
            await vi.advanceTimersByTimeAsync(150);
            expect(useCoreTransport.getState().status).toBeNull();
            answers.set('transport clock', { ok: true, lines: [{ head: 'transport', rest: 'clock stopped position=0 bar=1 beat=1 bpm=90 meter=4/4 map=none frame=1' }], reasons: [] });
            await vi.advanceTimersByTimeAsync(100);
            expect(useCoreTransport.getState().status?.bpm).toBe(90);
            const times = asked.length;
            await vi.advanceTimersByTimeAsync(1_000);
            expect(asked).toHaveLength(times);
            detach();
        } finally {
            vi.useRealTimers();
        }
    });

    it('keeps newer news over the answer of a read that was asked before it', async () => {
        const { session, answers, say } = fakeSession(['node clock ctl.transport']);
        answers.set('transport clock', { ok: true, lines: [{ head: 'transport', rest: 'clock paused position=0 bar=1 beat=1 bpm=120 meter=4/4 map=none frame=1' }], reasons: [] });
        const detach = attachCoreTransport(session);
        // The read's answer is on its way; newer news comes first to the page's code.
        say('transport', 'clock', 'clock playing position=1 bar=1 beat=2 bpm=120 meter=4/4 map=none frame=2');
        await settle();
        expect(useCoreTransport.getState().status?.state).toBe('playing');
        detach();
    });

    it('keeps a play asked for over a status said before the engine took it', async () => {
        const { session, answers, say } = fakeSession(['node clock ctl.transport']);
        answers.set('transport clock', { ok: true, lines: [{ head: 'transport', rest: 'clock paused position=0 bar=1 beat=1 bpm=120 meter=4/4 map=none frame=1' }], reasons: [] });
        const detach = attachCoreTransport(session);
        await settle();
        toggleCoreTransport(session);
        // A paused line the engine said before it answered the play is older than it.
        say('transport', 'clock', 'clock paused position=0 bar=1 beat=1 bpm=120 meter=4/4 map=none frame=1');
        expect(useCoreTransport.getState().asked).toBe(true);
        expect(transportRolling(useCoreTransport.getState())).toBe(true);
        // Once the play is answered, what the engine says is the truth, whatever it is.
        await settle();
        say('transport', 'clock', 'clock paused position=0 bar=1 beat=1 bpm=120 meter=4/4 map=none frame=3');
        expect(useCoreTransport.getState().asked).toBeNull();
        detach();
    });

    it('chooses again when the transport is removed or one is added', async () => {
        const { session, edit } = fakeSession(['node out audio.out']);
        const detach = attachCoreTransport(session);
        await settle();
        expect(useCoreTransport.getState().node).toBeNull();
        edit('node t ctl.transport');
        expect(useCoreTransport.getState().node).toBe('t');
        edit('del t');
        expect(useCoreTransport.getState().node).toBeNull();
        detach();
    });

    it('plays and pauses on a press, shown at once and taken back on a refusal; the first play gives the muted card the patch', async () => {
        const { session, asked, answers, say } = fakeSession(['node clock ctl.transport']);
        answers.set('transport clock', { ok: true, lines: [{ head: 'transport', rest: 'clock paused position=0 bar=1 beat=1 bpm=120 meter=4/4 map=none frame=1' }], reasons: [] });
        useCoreLive.setState({ audio: { muted: true } as never, audioKnown: true });
        const detach = attachCoreTransport(session);
        await settle();
        asked.length = 0;

        toggleCoreTransport(session);
        expect(useCoreTransport.getState().asked).toBe(true);
        expect(transportRolling(useCoreTransport.getState())).toBe(true);
        expect(asked).toEqual(['audio unmute', 'transport clock play']);
        // The engine's word replaces what was asked.
        say('transport', 'clock', 'clock playing position=0 bar=1 beat=1 bpm=120 meter=4/4 map=none frame=2');
        expect(useCoreTransport.getState().asked).toBeNull();

        // A pause does not touch the card. A refused one is taken back.
        useCoreLive.setState({ audio: { muted: false } as never });
        answers.set('transport clock pause', { ok: false, lines: [], reasons: ['the transport holds 64 requests'] });
        asked.length = 0;
        toggleCoreTransport(session);
        expect(asked).toEqual(['transport clock pause']);
        expect(transportRolling(useCoreTransport.getState())).toBe(false);
        await settle();
        expect(useCoreTransport.getState().asked).toBeNull();
        expect(transportRolling(useCoreTransport.getState())).toBe(true);
        detach();
    });

    it('holds the sound when the patch has no transport, as before', async () => {
        const { session, asked } = fakeSession(['node out audio.out']);
        useCoreLive.setState({ audio: { muted: false } as never, audioKnown: true });
        const detach = attachCoreTransport(session);
        await settle();
        toggleCoreTransport(session);
        expect(asked).toEqual(['audio mute']);
        expect(useCoreLive.getState().audio?.muted).toBe(true);
        detach();
    });

    it('is put in the state that is asked for: the same asked twice changes nothing, and a refusal is told', async () => {
        const { session, asked, answers, say, edit } = fakeSession(['node out audio.out']);
        useCoreLive.setState({ audio: { muted: false } as never, audioKnown: true });
        const detach = attachCoreTransport(session);
        await settle();
        asked.length = 0;
        // No transport: what is heard already stays heard, and a pause holds it.
        expect((await rollCoreTransport(session, true)).ok).toBe(true);
        expect(asked).toEqual([]);
        await rollCoreTransport(session, false);
        await rollCoreTransport(session, false);
        expect(asked).toEqual(['audio mute']);

        useCoreLive.setState({ audio: { muted: false } as never });
        edit('node clock ctl.transport');
        await settle();
        say('transport', 'clock', 'clock playing position=0 bar=1 beat=1 bpm=120 meter=4/4 map=none frame=2');
        asked.length = 0;
        await rollCoreTransport(session, true);
        expect(asked).toEqual([]);
        answers.set('transport clock pause', { ok: false, lines: [], reasons: ['the transport holds 64 requests'] });
        expect(await rollCoreTransport(session, false)).toMatchObject({ ok: false, reasons: ['the transport holds 64 requests'] });
        expect(transportRolling(useCoreTransport.getState())).toBe(true);
        detach();
    });

    it('seeks a typed bar.beat before any status and under a tempo map, leaving the meter to the engine', async () => {
        const { session, asked, answers } = fakeSession(['node clock ctl.transport']);
        // No status yet: the page knows no meter, and needs none.
        answers.set('transport clock', { ok: true, lines: [], reasons: [] });
        const detach = attachCoreTransport(session);
        await settle();
        expect(useCoreTransport.getState().status).toBeNull();
        asked.length = 0;
        seekCoreTransport(session, '2.1');
        // A map sets the time: the engine still finds bar 3 in it.
        useCoreTransport.setState({ status: parseTransportLine('clock paused position=0 bar=1 beat=1 bpm=120 meter=4/4 map=given') });
        seekCoreTransport(session, '3.2');
        expect(asked).toEqual(['transport clock seek 2:1', 'transport clock seek 3:2']);
        detach();
    });

    it('seeks a typed bar.beat in the meter, and sets the tempo through the edit path', async () => {
        const { session, asked, answers } = fakeSession(['node clock ctl.transport']);
        answers.set('transport clock', { ok: true, lines: [{ head: 'transport', rest: 'clock playing position=0 bar=1 beat=1 bpm=96 meter=3/4 map=none frame=1' }], reasons: [] });
        const detach = attachCoreTransport(session);
        await settle();
        asked.length = 0;
        seekCoreTransport(session, '3.2');
        seekCoreTransport(session, 'later');
        expect(asked).toEqual(['transport clock seek 3:2']);

        const setInput = vi.fn(async () => true);
        const binding = { setInput } as unknown as CoreGraphBinding;
        expect(await setCoreTempo(binding, 132.5)).toBe(true);
        expect(setInput).toHaveBeenCalledWith('clock', 'bpm', '132.5', 'Set tempo');
        expect(await setCoreTempo(binding, Number.NaN)).toBe(false);
        expect(await setCoreTempo(null, 100)).toBe(false);
        detach();
    });
});
