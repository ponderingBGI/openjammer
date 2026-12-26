import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useInk } from '../../song/ink';
import { useArrangementStore } from '../../store/arrangementStore';
import { installCoreKeys, pressKey, releaseKey } from '../coreKeys';
import { recordedOf } from '../recorded';
import { triedKey } from '../triedKey';
import { tryOut } from '../tryOut';
import { useSoundsComing } from '../web/soundsComing';
import { closePatch, openPatch, type OpenPatch } from './corePatch';

const BASS = recordedOf('instrument.bass')!;

describe('the note an instrument is tried with', () => {
    it('is a C in the middle of what it plays, and the kick of a kit', () => {
        const key = (name: string) => triedKey(recordedOf(`instrument.${name}`)!);
        expect([key('piano'), key('synth'), key('bass'), key('flute')]).toEqual([60, 60, 48, 72]);
        // Played two octaves below where it sounds.
        expect(key('glockenspiel')).toBe(72);
        expect([key('drums'), key('drum-machine')]).toEqual([36, 36]);
    });
});

describe('an instrument that is tried', () => {
    let open: OpenPatch;
    let letGo: () => void;
    let notes: string[];
    beforeEach(async () => {
        open = await openPatch(['node b instrument.bass']);
        letGo = installCoreKeys(open.session);
        notes = [];
        open.session.on('noted', (line) => notes.push(line));
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    });
    afterEach(() => {
        vi.runAllTimers();
        vi.useRealTimers();
        useSoundsComing.setState({ coming: {}, ofKind: {} });
        useArrangementStore.setState({ isPlaying: false });
        letGo();
        closePatch();
    });

    it('sounds for a moment, and is nothing the timeline keeps', () => {
        tryOut('b', BASS);
        expect(notes).toEqual(['note b on 48 0.7']);
        vi.runAllTimers();
        expect(notes).toEqual(['note b on 48 0.7', 'note b off 48']);
        expect(useInk.getState().phrases).toEqual([]);
        pressKey('b', 50);
        releaseKey('b', 50);
        expect(useInk.getState().phrases).toHaveLength(1);
    });

    it('waits for its recording, and only the last one chosen is heard', () => {
        useSoundsComing.setState({ coming: { one: 'loading', two: 'loading' }, ofKind: { 'instrument.bass': ['one', 'two'] } });
        tryOut('b', BASS);
        tryOut('b', BASS);
        useSoundsComing.setState({ coming: { two: 'loading' } });
        expect(notes).toEqual([]);
        useSoundsComing.setState({ coming: {} });
        expect(notes).toEqual(['note b on 48 0.7']);
        // One pressed before the last has died away starts again.
        tryOut('b', BASS);
        expect(notes).toEqual(['note b on 48 0.7', 'note b off 48', 'note b on 48 0.7']);
    });

    it('is heard by what plays already, and says nothing when its recording did not come', () => {
        useArrangementStore.setState({ isPlaying: true });
        tryOut('b', BASS);
        useArrangementStore.setState({ isPlaying: false });
        pressKey('b', 40);
        tryOut('b', BASS);
        releaseKey('b', 40);
        useSoundsComing.setState({ coming: { one: 'loading' }, ofKind: { 'instrument.bass': ['one'] } });
        tryOut('b', BASS);
        useSoundsComing.setState({ coming: { one: 'failed' } });
        useSoundsComing.setState({ coming: {} });
        expect(notes.filter((line) => line.includes(' 48'))).toEqual([]);
    });
});
