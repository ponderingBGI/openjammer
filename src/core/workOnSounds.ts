/**
 * What is done to the chosen sounds of the song themselves: the loudest place
 * brought to full level, and played backwards. A clip as loud as its line
 * goes stays the sound it is; what has to be another sound is made as one
 * beside it, so the first is there for every other clip and for undo.
 */

import { chosenSounds } from '../song/editingActions';
import { framesHeard, loudestOf, turnedRound } from '../song/turnedRound';
import type { ArrangementClip, AudioSource } from '../song/types';
import type { Verb } from '../song/verbs';
import { bringSound, gestureOver, songOpened, useArrangementStore } from '../store/arrangementStore';
import { useHistoryStore } from '../store/historyStore';
import { parseBlobRef } from './coreLive';
import { useCoreRuntime } from './coreRuntime';
import { asWav, fetchBlob, writeWav } from './coreSamples';

/** Full level, a decibel below the most there is: what is stretched or made a file of comes out a little higher in between. */
const FULL = 10 ** (-1 / 20);
/** The loudest a clip's gain goes. */
const MOST = 4;
/** Nothing is heard in a sound no louder than this, and it is not made noise of. */
const SILENT = 1e-4;
/** So much of a sound before and after what the clip plays goes along, in seconds: its edges can still be pulled out. */
const BESIDE = 10;
/** Into so many parts is what a clip plays cut to look for the loudest. */
const PARTS = 2048;

/** A sound as samples: `at` of a channel, by the frames the song counts in. */
interface Samples {
    rate: number;
    channels: number;
    /** Frames of the file for one of the song's. */
    per: number;
    at(frame: number, channel: number): number;
}

async function samplesOf(source: AudioSource): Promise<Samples | string> {
    const session = useCoreRuntime.getState().binding?.session;
    const ref = parseBlobRef(source.blob ?? '');
    const bytes = session && ref && await fetchBlob(session, ref.hash);
    if (!bytes) return `${source.name} is not here to be read`;
    const read = await asWav(bytes, source.name);
    if (typeof read === 'string') return read;
    const { wav } = read;
    return { rate: wav.rate, channels: wav.channels, per: wav.rate / source.sampleRate, at: (frame, channel) => (frame >= 0 && frame < wav.frames ? wav.at(frame, channel) : 0) };
}

/** The part of a sound from the frame `from` to `to`, `gain` times as loud, and backwards where that is asked. */
function madeOf({ rate, channels, at }: Samples, from: number, to: number, gain: number, backwards: boolean): Uint8Array {
    return writeWav(Array.from({ length: channels }, (_, channel) => {
        const out = new Float32Array(to - from);
        for (let i = 0; i < out.length; i++) out[i] = gain * at(backwards ? to - 1 - i : from + i, channel);
        return out;
    }), rate);
}

/** Do `work` to each of the chosen sounds, all in one step called `step`; one that cannot be worked on says why where the song says such things. */
async function onChosen(step: string, work: (clip: ArrangementClip, source: AudioSource, samples: Samples, made: (bytes: Uint8Array, name: string) => Promise<AudioSource>) => Promise<Verb[]>): Promise<void> {
    const { arrangement } = useArrangementStore.getState();
    const song = songOpened();
    const read = new Map<string, Promise<Samples | string>>();
    const brought = new Map<string, AudioSource>();
    const problems: string[] = [];
    const verbs: Verb[] = [];
    for (const clip of chosenSounds()) {
        const source = arrangement?.sources?.[clip.sourceId];
        if (source?.kind !== 'audio') continue;
        if (!read.has(source.id)) read.set(source.id, samplesOf(source));
        const samples = await read.get(source.id)!;
        if (typeof samples === 'string') {
            problems.push(samples);
            continue;
        }
        try {
            verbs.push(...await work(clip, source, samples, async (bytes, name) => {
                const made = await bringSound({ file: new File([bytes.slice()], `${name}.wav`, { type: 'audio/wav' }), name });
                if (typeof made === 'string') throw new Error(made);
                // It goes with the song as the one it is made of does.
                const own = { ...made, ...(source.naturalBpm && { naturalBpm: source.naturalBpm }) };
                brought.set(own.id, own);
                return own;
            }));
        } catch (error) {
            problems.push(`${source.name}: ${error instanceof Error ? error.message : String(error)}`);
        }
    }
    await gestureOver();
    const now = useArrangementStore.getState();
    // Another song was opened meanwhile, or the clip was taken away.
    const there = new Set(now.arrangement?.tracks.flatMap((track) => track.clips.map((clip) => clip.id)));
    if (song !== songOpened()) return;
    const wanted = verbs.filter((verb) => !('clipId' in verb) || there.has(verb.clipId));
    const sources = [...brought.values()].filter(({ id }) => !now.arrangement?.sources?.[id]).map((source): Verb => ({ kind: 'addSource', source }));
    if (wanted.length) {
        useHistoryStore.getState().begin(step, 'arrangement');
        try {
            now.apply([...sources, ...wanted]);
        } finally {
            useHistoryStore.getState().commit();
        }
    }
    if (problems.length) useArrangementStore.setState({ transportError: [...new Set(problems)].join('; ') });
}

/** Bring the loudest place of each chosen sound to full level. */
export const toFullLevel = (): Promise<void> => onChosen('Normalize', async (clip, source, samples, made) => {
    const { arrangement } = useArrangementStore.getState();
    const heard = framesHeard(arrangement!, clip);
    const [from, to] = [Math.round(heard.from * samples.per), Math.round(heard.to * samples.per)];
    const peaks = new Float32Array(Math.min(PARTS, to - from));
    for (let frame = from; frame < to; frame++) {
        const part = Math.floor(((frame - from) / (to - from)) * peaks.length);
        for (let channel = 0; channel < samples.channels; channel++) peaks[part] = Math.max(peaks[part]!, Math.abs(samples.at(frame, channel)));
    }
    const loudest = loudestOf(clip, peaks);
    if (loudest < SILENT) return [];
    const gain = FULL / loudest;
    // There already: nothing to do is no step.
    if (Math.abs(gain / (clip.gain ?? 1) - 1) < 1e-4) return [];
    const set = (gain: number): Verb => ({ kind: 'setClipGain', clipId: clip.id!, gain: Math.abs(gain - 1) < 1e-4 ? undefined : gain });
    if (gain <= MOST) return [set(gain)];
    // So quiet that its line cannot bring it there: the same sound, louder.
    const [first, last] = [Math.max(0, from - BESIDE * samples.rate), to + BESIDE * samples.rate];
    const louder = await made(madeOf(samples, first, Math.max(to, Math.min(last, Math.round(source.frames * samples.per))), gain, false), source.name);
    return [{ kind: 'setClipSource', clipId: clip.id!, sourceId: louder.id, sourceStart: from - first }, set(1)];
});

const BACKWARDS = / reversed$/;

/** Play each chosen sound backwards; again, and it is as it was. */
export const backwards = (): Promise<void> => onChosen('Reverse', async (clip, source, samples, made) => {
    const heard = framesHeard(useArrangementStore.getState().arrangement!, clip);
    const [from, to] = [Math.round(heard.from * samples.per), Math.round(heard.to * samples.per)];
    const first = Math.max(0, from - BESIDE * samples.rate);
    const last = Math.max(to, Math.min(to + BESIDE * samples.rate, Math.round(source.frames * samples.per)));
    const turned = await made(madeOf(samples, first, last, 1, true), BACKWARDS.test(source.name) ? source.name.replace(BACKWARDS, '') : `${source.name} reversed`);
    return turnedRound(clip, turned.id, last - to);
});
