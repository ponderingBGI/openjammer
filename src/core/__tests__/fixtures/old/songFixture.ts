/**
 * An old project with a song, written by the old app's own code: its song
 * verbs (`song/verbs.ts`, the edits the arrangement made), its save step
 * (`arrangementForExport`, which every save ran) and its workflow writer
 * (`exportWorkflow`). Nothing here writes the file's shape by hand, so the
 * file is one the old app wrote; `importOldSong.test.ts` checks that the file
 * kept beside this is still what this makes.
 *
 * The song: two tracks of 3/4 at 92 BPM. "Keys" plays an electric piano
 * through a low-pass into the song's speaker, two clips of one riff, a lane
 * of its gain and one of the filter's frequency. "Vox" is a sound track (its
 * ref is a microphone, as the old app's audio tracks were) with one recorded
 * take, at a gain, faded in and out. A mark, and a loop over two bars.
 *
 * The old song held one tempo and one meter (`Arrangement.tempoBpm`,
 * `timeSignature`; `buildTempoMap` made its map of exactly one point each):
 * it had no tempo changes and no meter changes to write.
 */

import { exportWorkflow } from '../../../../engine/serialization';
import { applyVerbs, type Verb } from '../../../../song/verbs';
import { arrangementForExport } from '../../../../song/project';
import { specToGraph } from '../../../../song/spec';
import type { Arrangement } from '../../../../song/types';
import type { SerializedWorkflow } from '../../../../engine/types';

/** The asset number the old engine gave the recorded take: the test supplies its bytes under it. */
export const TAKE_ASSET = '2a';
/** How long the take was, in frames at 48 kHz: one second. */
export const TAKE_FRAMES = 48_000;

/** The song fixture as the old app saved it. */
export function songFixture(): SerializedWorkflow {
    // The canvas: a piano into a speaker (the song's graph is its own, beside it).
    const canvas = specToGraph({
        nodes: [
            { ref: 'piano', type: 'instrument', data: { instrumentId: 'gm-electric-piano-1' } },
            { ref: 'spk', type: 'speaker' },
        ],
        connections: [{ from: 'piano', to: 'spk' }],
    });

    let arr: Arrangement = { name: 'Two takes', schemaVersion: 2, tempoBpm: 120, ppq: 960, timeSignature: [4, 4], graph: { nodes: [], connections: [] }, tracks: [] };
    const run = (...verbs: Verb[]) => {
        arr = applyVerbs(arr, verbs).next;
    };
    const bar = 2880;
    run({ kind: 'setTempo', tempoBpm: 92 }, { kind: 'setTimeSignature', timeSignature: [3, 4] });
    // The song's own graph: a speaker, a filter into it, an electric piano into that, a microphone into the speaker.
    run(
        { kind: 'addGraphNode', node: { ref: 'out', type: 'speaker' } },
        { kind: 'addGraphNode', node: { ref: 'lp', type: 'effect', data: { effectType: 'filter', params: { frequency: 1200, q: 0.9 } } }, connections: [{ from: 'lp', to: 'out' }] },
        { kind: 'addGraphNode', node: { ref: 'keys-voice', type: 'instrument', data: { instrumentId: 'gm-electric-piano-1' } }, connections: [{ from: 'keys-voice', to: 'lp' }] },
        { kind: 'addGraphNode', node: { ref: 'vox-mic', type: 'microphone' }, connections: [{ from: 'vox-mic', to: 'out' }] },
    );
    run(
        { kind: 'addTrack', index: 0, track: { id: 't-keys', name: 'Keys', ref: 'keys-voice', clips: [] } },
        { kind: 'addTrack', index: 1, track: { id: 't-vox', name: 'Vox', ref: 'vox-mic', clips: [] } },
        { kind: 'setTrackColor', trackId: 't-keys', color: '#c8553d' },
        { kind: 'setTrackColor', trackId: 't-vox', color: '#3d7cc8' },
        { kind: 'setTrackGain', trackId: 't-keys', gainDb: -3 },
        { kind: 'setTrackPan', trackId: 't-keys', pan: -0.2 },
        { kind: 'setTrackPan', trackId: 't-vox', pan: 0.3 },
    );
    // A riff of eight notes, two bars long, played twice.
    const riff = [60, 64, 67, 72, 67, 64, 62, 59].map((pitch, index) => ({ id: `riff.n${index}`, tick: index * 720, durTick: 600, pitch, vel: 90 + index }));
    run(
        { kind: 'addSource', source: { id: 'src:midi:riff', kind: 'midi', name: 'Riff', notes: riff, lengthTick: 2 * bar } },
        { kind: 'addClip', trackId: 't-keys', clip: { id: 'keys-a', sourceId: 'src:midi:riff', startTick: 0, lengthTick: 2 * bar, name: 'Riff' } },
        { kind: 'addClip', trackId: 't-keys', clip: { id: 'keys-b', sourceId: 'src:midi:riff', startTick: 2 * bar, lengthTick: 2 * bar, name: 'Riff again' } },
    );
    // A recorded take, as recording made it (`captureResultToVerbs`): its id is its content address.
    run(
        { kind: 'addSource', source: { id: `src:audio:${TAKE_ASSET}`, kind: 'audio', name: 'Take 1', assetId: TAKE_ASSET, frames: TAKE_FRAMES, sampleRate: 48_000, channels: 1 } },
        { kind: 'addClip', trackId: 't-vox', clip: { id: 'vox-take', sourceId: `src:audio:${TAKE_ASSET}`, startTick: bar, lengthTick: 1440, domain: 'samples', name: 'Take 1' } },
        { kind: 'setClipGain', clipId: 'vox-take', gain: 0.8 },
        { kind: 'setClipFades', clipId: 'vox-take', fadeIn: { lengthTick: 240, shape: 'constantPower' }, fadeOut: { lengthTick: 480 } },
    );
    run(
        { kind: 'addLocation', index: 0, location: { id: 'verse', name: 'Verse', kind: 'mark', startTick: bar } },
        { kind: 'setLoopRange', location: { id: 'loop', name: 'Loop', kind: 'loop', startTick: 0, endTick: 2 * bar } },
    );
    // A lane of the Keys track's gain (dB) and one of the filter's frequency (the effect's parameter 1).
    run(
        { kind: 'addAutomationLane', trackId: 't-keys', index: 0, lane: { id: 'keys-gain', ref: 'keys-voice:output:gain', param: 0, points: [{ tick: 0, value: -6 }, { tick: 2 * bar, value: 0 }], interp: 'Linear' } },
        { kind: 'addAutomationLane', trackId: 't-keys', index: 1, lane: { id: 'keys-sweep', ref: 'lp', param: 1, points: [{ tick: 0, value: 400 }, { tick: 4 * bar, value: 4000 }], interp: 'Linear' } },
    );
    const workflow = exportWorkflow(canvas.nodes, canvas.connections, 'Two takes', arrangementForExport(arr));
    return { ...workflow, createdAt: '2026-12-10T00:00:00.000Z' };
}
