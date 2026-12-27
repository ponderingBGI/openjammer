import { describe, expect, it } from 'vitest';
import { emptyOverlay, projectGraph, type CoreModel } from '../projection';
import { docFromLines, type Kind } from '../protocol';
import { canQuickSetRef, reprojectNodeValues } from '../quickValue';

function makeKinds(): Map<string, Kind> {
    return new Map<string, Kind>([
        ['ctl.transport', {
            id: 'ctl.transport',
            dir: '',
            in: [{ name: 'bpm', flow: 'value', type: 'number', default: 120, min: 20, max: 300 }],
            out: [{ name: 'beat', flow: 'value', type: 'number' }],
        }],
        ['audio.lowpass', {
            id: 'audio.lowpass',
            dir: '',
            in: [
                { name: 'audio', flow: 'stream', type: 'audio' },
                { name: 'cutoff', flow: 'value', type: 'number', default: 1000, min: 20, max: 20000 },
                { name: 'q', flow: 'value', type: 'number', default: 0.7, min: 0.1, max: 20 },
                { name: 'sync', flow: 'value', type: 'number', from: 'ctl.transport.beat' },
            ],
            out: [{ name: 'audio', flow: 'stream', type: 'audio' }],
        }],
        ['text.join', {
            id: 'text.join',
            dir: '',
            in: [
                { name: 'a', flow: 'value', type: 'text', default: '' },
                { name: 'b', flow: 'value', type: 'text', default: '' },
            ],
            out: [{ name: 'out', flow: 'value', type: 'text' }],
        }],
        ['picture.plasma', {
            id: 'picture.plasma',
            dir: '',
            in: [
                { name: 'low', flow: 'value', type: 'colour', default: [0, 0, 0, 1] },
                { name: 'tint', flow: 'value', type: 'colour' },
                { name: 'speed', flow: 'value', type: 'number', default: 1, min: 0, max: 10 },
            ],
            out: [{ name: 'out', flow: 'stream', type: 'picture' }],
        }],
        ['audio.voice', {
            id: 'audio.voice',
            dir: '',
            in: [{ name: 'family', flow: 'value', type: 'number', default: 0, min: 0, max: 5 }],
            out: [{ name: 'audio', flow: 'stream', type: 'audio' }],
        }],
        ['audio.out', {
            id: 'audio.out',
            dir: '',
            in: [
                { name: 'audio', flow: 'stream', type: 'audio' },
                { name: 'mute', flow: 'value', type: 'number', default: 0 },
            ],
            out: [],
        }],
        ['ctl.sway', {
            id: 'ctl.sway',
            dir: '',
            in: [{ name: 'depth', flow: 'value', type: 'number', default: 0.5, min: 0, max: 1 }],
            out: [{ name: 'value', flow: 'value', type: 'number' }],
        }],
    ]);
}

function makeModel(lines: string[]): CoreModel {
    return {
        kinds: makeKinds(),
        patch: docFromLines(lines),
        layout: docFromLines([]),
        song: docFromLines([]),
    };
}

describe('incremental quickValue reprojection', () => {
    it('matches full projectGraph identically for number, text, and colour sets', () => {
        const m = makeModel([
            'node lp audio.lowpass cutoff=800 q=1.2',
            'node join text.join a="hello"',
            'node plasma picture.plasma low=1,0,0 speed=2',
            'node out audio.out',
            'wire lp.audio -> out.audio',
        ]);
        const overlay = emptyOverlay();
        const drawn = projectGraph(m, overlay);

        expect(canQuickSetRef(m, drawn.nodes, 'lp.cutoff')).toBe('lp');
        expect(canQuickSetRef(m, drawn.nodes, 'join.a')).toBe('join');
        expect(canQuickSetRef(m, drawn.nodes, 'plasma.low')).toBe('plasma');
        expect(canQuickSetRef(m, drawn.nodes, 'plasma.speed')).toBe('plasma');

        // Apply overlay updates and compare reprojectNodeValues against full projectGraph.
        overlay.sets.set('lp.cutoff', '2400');
        overlay.sets.set('join.a', '"world"');
        overlay.sets.set('plasma.low', '0,0.5,1,0.75');
        overlay.sets.set('plasma.speed', '4.5');

        const full = projectGraph(m, overlay);
        for (const id of ['lp', 'join', 'plasma'] as const) {
            const quick = reprojectNodeValues(m, overlay, drawn.nodes.get(id)!, id);
            expect(quick).toEqual(full.nodes.get(id));
        }

        // Unchanged card returns exact same object identity.
        expect(reprojectNodeValues(m, overlay, full.nodes.get('lp')!, 'lp')).toBe(full.nodes.get('lp'));
    });

    it('declines kinds and ports that can affect visibility, names, sways, or follows', () => {
        const m = makeModel([
            'node clock ctl.transport autoplay=1',
            'node lp audio.lowpass cutoff=800',
            'node voice audio.voice family=0',
            'node out audio.out',
            'node sway ctl.sway depth=0.3',
        ]);
        const drawn = projectGraph(m, emptyOverlay());

        expect(canQuickSetRef(m, drawn.nodes, 'lp.sync')).toBeNull(); // port.from toggles follows
        expect(canQuickSetRef(m, drawn.nodes, 'lp.audio')).toBeNull(); // stream port, not value
        expect(canQuickSetRef(m, drawn.nodes, 'voice.family')).toBeNull(); // changes node name
        expect(canQuickSetRef(m, drawn.nodes, 'out.mute')).toBeNull(); // affects backstage metronome
        expect(canQuickSetRef(m, drawn.nodes, 'clock.bpm')).toBeNull(); // transport kind
        expect(canQuickSetRef(m, drawn.nodes, 'sway.depth')).toBeNull(); // affects target card sways
        expect(canQuickSetRef(m, drawn.nodes, 'missing.cutoff')).toBeNull();
    });
});
