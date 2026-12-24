import { describe, expect, it } from 'vitest';
import shipped from './fixtures/kinds';
import { guitarLines, hearLines, takesInTheRoom } from '../hearYourself';
import { docFromLines, type Kind } from '../protocol';

const KINDS = new Map((shipped as unknown as Kind[]).map((kind) => [kind.id, kind]));
const model = (patch: string[]) => ({ kinds: KINDS, patch: docFromLines(patch), layout: docFromLines([]) });
const hear = (patch: string[], chosen?: string) => hearLines(model(patch), new Set(), chosen);
const MIC = ['node out audio.out', 'node mic audio.in'];

describe('hearing yourself', () => {
    it('leads what a microphone takes in to the speaker, behind its effects', () => {
        expect(hear(MIC)).toEqual(['wire mic.audio -> out.audio']);
        expect(hear([...MIC, 'node room audio.reverb', 'node echo audio.delay', 'wire mic.audio -> room.audio', 'wire room.audio -> echo.audio'])).toEqual(['wire echo.audio -> out.audio']);
        // What only measures it leads nowhere.
        expect(hear([...MIC, 'node tuner audio.tuner', 'wire mic.audio -> tuner.audio'])).toEqual(['wire mic.audio -> out.audio']);
    });

    it('goes beside what plays there already', () => {
        const lines = hear([...MIC, 'node tone audio.sine', 'wire tone.audio -> out.audio'])!;
        expect(lines.some((line) => line.includes('audio.mix'))).toBe(true);
        expect(lines.join('\n')).toContain('tone.audio');
    });

    it('opens what held it back: a mute, a looper that gives only its loop, the track of a voice', () => {
        expect(hear([...MIC, 'set mic.mute 1', 'node loop audio.looper dry=0', 'wire mic.audio -> loop.audio', 'wire loop.audio -> out.audio'])).toEqual(['set mic.mute 0', 'set loop.dry 1']);
        expect(hear([...MIC, 'node t timeline.track monitor=0', 'wire mic.audio -> t.sound', 'wire t.audio -> out.audio'])).toEqual(['set t.monitor 1']);
    });

    it('has nothing to do where it is heard, or where there is no input', () => {
        expect(hear([...MIC, 'wire mic.audio -> out.audio'])).toBeNull();
        expect(hear(['node out audio.out'])).toBeNull();
        expect(hear([...MIC, 'node two audio.in', 'wire mic.audio -> out.audio'], 'mic')).toBeNull();
    });
});

it('adds a guitar that is heard, and loose where the computer would hear the room', () => {
    expect(guitarLines(model(['node out audio.out']), new Set(), true)).toEqual(['node guitar audio.in', 'wire guitar.audio -> out.audio']);
    expect(guitarLines(model(['node out audio.out']), new Set(), false)).toEqual(['node guitar audio.in']);
    for (const device of ['Internal Microphone', 'Built-in Audio Analog Stereo', 'Digital Array (Realtek)', 'HD Webcam C920', 'WH-1000XM4 Hands-Free AG Audio', 'HD-Audio Generic, ALC257 Analog', 'HDA Intel PCH', 'Default ALSA Input (currently PipeWire Media Server)']) expect(takesInTheRoom(device), device).toBe(true);
    for (const device of ['M4 Analog Stereo', 'MOTU M4', 'Scarlett 2i2 USB', 'UMC204HD 192k']) expect(takesInTheRoom(device), device).toBe(false);
});
