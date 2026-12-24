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

it('says why it stays shut', async () => {
    expect(await openInputFor(session(SUNG, [], 'no microphone here'), 'loop')).toBe('no microphone here');
});
