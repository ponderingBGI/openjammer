/**
 * A Play pressed while the browser engine still warms up (its worklet has not
 * said `ready`: the wasm is still compiling) is kept and started once the
 * worklet is ready. Dropped, it left the transport waiting for an answer that
 * never came ("The audio engine did not acknowledge the transport command").
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OjGraph } from '../../../../packages/oj-protocol-ts/src/index';
import type { ArrangementPlayback } from '../timelinePlayback';

const fakeContext = {
    audioWorklet: { addModule: vi.fn(async () => {}) },
    destination: {},
    sampleRate: 48_000,
    state: 'running',
    baseLatency: 0,
    outputLatency: 0,
};
vi.mock('../../audioContext', () => ({ getAudioContext: () => fakeContext }));

const { OjcoreWasmExecutor } = await import('../OjcoreWasmExecutor');

type Posted = { type: string; bytes?: Uint8Array };

class FakeWorkletNode {
    static last: FakeWorkletNode | null = null;
    readonly posted: Posted[] = [];
    readonly port = {
        onmessage: null as ((event: MessageEvent) => void) | null,
        postMessage: (message: Posted) => { this.posted.push(message); },
    };
    constructor() { FakeWorkletNode.last = this; }
    connect(): void {}
    disconnect(): void {}
    /** The worklet says something to the page. */
    say(data: unknown): void { this.port.onmessage?.({ data } as MessageEvent); }
    commands(): string[] {
        return this.posted
            .filter((message) => message.type === 'command' && message.bytes)
            .map((message) => {
                const command = JSON.parse(new TextDecoder().decode(message.bytes)) as string | Record<string, unknown>;
                return typeof command === 'string' ? command : Object.keys(command)[0]!;
            });
    }
}

const playback = (end: number): ArrangementPlayback => ({
    graph: { ir_version: 1, sample_rate: 48_000, block_size: 128, nodes: [], edges: [], schedule: [] } as unknown as OjGraph,
    tempoMap: {
        ppq: 960, sample_rate: 48_000,
        tempos: [{ tick: 0, sample: 0, bpm_start: 120, bpm_end: 120, continuing: false }],
        meters: [{ tick: 0, sample: 0, bar: 1, divisions_per_bar: 4, note_value: 4 }],
    },
    timeline: { sample_rate: 48_000, events: [], loop_range: null, punch_range: null, armed_tracks: [], count_in_beats: 0, end },
} as unknown as ArrangementPlayback);

async function warmingUp(): Promise<{ executor: InstanceType<typeof OjcoreWasmExecutor>; node: FakeWorkletNode }> {
    const executor = new OjcoreWasmExecutor();
    executor.initialize(() => () => {}, () => () => {}, () => new Map(), () => new Map());
    // The worklet exists and has been sent its wasm, and has not answered yet.
    await vi.waitFor(() => expect(FakeWorkletNode.last?.posted.some((message) => message.type === 'init')).toBe(true));
    return { executor, node: FakeWorkletNode.last! };
}

describe('the browser engine, Play before its worklet is ready', () => {
    beforeEach(() => {
        FakeWorkletNode.last = null;
        vi.stubGlobal('AudioWorkletNode', FakeWorkletNode);
        vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(8) })));
    });
    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('starts the song once the worklet is ready, with the song as it is then', async () => {
        const { executor, node } = await warmingUp();
        executor.startArrangementPreview(playback(96_000), 4_800);
        executor.updateArrangementPreview(playback(192_000));
        expect(node.commands()).toEqual([]);

        node.say({ type: 'ready' });
        expect(node.commands()).toEqual(['Seek', 'TransportPlay']);
        const timelines = node.posted.filter((message) => message.type === 'load_timeline');
        expect(timelines).toHaveLength(1);
        expect(JSON.parse(new TextDecoder().decode(timelines[0]!.bytes)).end).toBe(192_000);
        executor.dispose();
    });

    it('does not start a song that was stopped before the worklet was ready', async () => {
        const { executor, node } = await warmingUp();
        executor.startArrangementPreview(playback(96_000), 0);
        executor.stopArrangementPreview();
        node.say({ type: 'ready' });
        expect(node.commands()).not.toContain('TransportPlay');
        executor.dispose();
    });

    it('a Play once the worklet is ready goes at once, as before', async () => {
        const { executor, node } = await warmingUp();
        node.say({ type: 'ready' });
        executor.startArrangementPreview(playback(96_000), 0);
        expect(node.commands()).toEqual(['TransportPlay']);
        executor.dispose();
    });
});
