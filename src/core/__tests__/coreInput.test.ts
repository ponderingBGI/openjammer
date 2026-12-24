import { afterEach, expect, it } from 'vitest';
import type { CoreSession } from '../CoreSession';
import { _resetCoreAudioSettings } from '../coreAudioSettings';
import { openInputFor } from '../coreInput';
import { useCoreLive } from '../coreLiveStore';
import { docFromLines } from '../protocol';

afterEach(() => {
    _resetCoreAudioSettings();
    useCoreLive.setState({ input: null });
});

function session(lines: string[], asked: string[], refuses?: string): CoreSession {
    return {
        patch: docFromLines(lines),
        changeAudio: async (what: string, value: string) => {
            asked.push(`${what} ${value}`);
            return refuses
                ? { audio: null, input: null, answer: { ok: false, gone: false, lines: [], reasons: [refuses] } }
                : { audio: null, input: { device: 'Mic' }, answer: { ok: true, lines: [], reasons: [] } };
        },
        request: async () => ({ ok: true, lines: [], reasons: [] }),
        devices: async () => ({ outputs: [], inputs: [] }),
    } as unknown as CoreSession;
}

const SUNG = ['node mic audio.in', 'node room audio.reverb', 'node loop audio.looper', 'wire mic.audio -> room.audio', 'wire room.audio -> loop.audio'];

it('opens the microphone a take is recorded from, also through an effect, and only once', async () => {
    const asked: string[] = [];
    expect(await openInputFor(session(SUNG, asked), 'loop')).toBeNull();
    // Open, there is nothing to wait for.
    expect(openInputFor(session(SUNG, asked), 'loop')).toBeNull();
    expect(asked).toEqual(['input default']);
});

it('leaves it shut for a take of something else, and goes round no circle', async () => {
    const asked: string[] = [];
    const other = [...SUNG, 'node tone audio.sine', 'node tape audio.recorder', 'node a audio.mix', 'node b audio.delay', 'wire tone.audio -> a.a', 'wire b.audio -> a.b', 'wire a.audio -> b.audio', 'wire a.audio -> tape.audio'];
    expect(openInputFor(session(other, asked), 'tape')).toBeNull();
    expect(asked).toEqual([]);
});

it('says why it stays shut, and whether the take has anything else in it', async () => {
    expect(await openInputFor(session(SUNG, [], 'no microphone here'), 'loop')).toEqual({ why: 'no microphone here', silent: true });
    const played = [...SUNG, 'node keys keys.in', 'node voice audio.voice', 'node both audio.mix', 'node tape audio.recorder', 'wire keys.notes -> voice.notes', 'wire voice.audio -> both.a', 'wire mic.audio -> both.b', 'wire both.audio -> tape.audio'];
    expect(await openInputFor(session(played, [], 'no microphone here'), 'tape')).toEqual({ why: 'no microphone here', silent: false });
});

it('opens none that would howl: one that comes out of the speaker as it is sung', async () => {
    const heard = (lines: string[]) => [...SUNG, 'node out audio.out', 'wire loop.audio -> out.audio', ...lines];
    const asked: string[] = [];
    expect((await openInputFor(session(heard([]), asked), 'loop'))?.why).toContain('closed');
    expect((await openInputFor(session(heard(['node lfo ctl.lfo', 'set loop.dry 0', 'wire lfo.value -> loop.dry']), asked), 'loop'))?.why).toContain('closed');
    expect(asked).toEqual([]);
    expect(await openInputFor(session(heard(['set loop.dry 0']), asked), 'loop')).toBeNull();
    useCoreLive.setState({ input: null });
    expect(await openInputFor(session(heard(['set mic.mute 1']), asked), 'loop')).toBeNull();
    expect(asked).toEqual(['input default', 'input default']);
});

it('opens one whose track lets nothing through but what it recorded', async () => {
    const track = ['node mic audio.in', 'node voice timeline.track', 'node out audio.out', 'wire mic.audio -> voice.sound', 'wire voice.audio -> out.audio'];
    const asked: string[] = [];
    expect((await openInputFor(session(track, asked), 'voice'))?.why).toContain('closed');
    expect(await openInputFor(session([...track, 'set voice.monitor 0'], asked), 'voice')).toBeNull();
    expect(asked).toEqual(['input default']);
});
