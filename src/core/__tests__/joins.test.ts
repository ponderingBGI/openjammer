/** Two cables in one socket: they add up, no card shows for it, and pulling one out leaves the other as it was. */

import { describe, expect, it } from 'vitest';
import { throughTrack } from '../backstage';
import { jointsOf, leftToDo, ownMixLines, patchAfter, swingsOn, tidyLines, withJoints } from '../joins';
import { againLines, connectLines, deleteLines, emptyOverlay, projectGraph, takeCopy, type CoreModel } from '../projection';
import { docFromLines, type CoreDoc, type Kind } from '../protocol';
import shipped from './fixtures/kinds';

const KINDS = new Map((shipped as Kind[]).map((kind) => [kind.id, kind]));
const model = (patch: CoreDoc): CoreModel => ({ kinds: KINDS, patch, layout: docFromLines([]) });
const START = docFromLines(['node a audio.sine', 'node b audio.sine', 'node c audio.sine', 'node lfo ctl.lfo', 'node out audio.out', 'wire a.audio -> out.audio']);

const connect = (patch: CoreDoc, from: string, to: string) => patchAfter(patch, connectLines(model(patch), from, throughTrack(patch, to)));
const edited = (patch: CoreDoc, lines: string[]) => patchAfter(patch, [...lines, ...tidyLines(patch, lines)]);
const cables = (patch: CoreDoc) => [...projectGraph(model(patch), emptyOverlay()).connections.values()];
const seen = (patch: CoreDoc) => cables(patch).map((wire) => `${wire.sourceNodeId} -> ${wire.targetNodeId}.${wire.targetPortId}`).sort();
const cards = (patch: CoreDoc) => [...projectGraph(model(patch), emptyOverlay()).nodes.keys()];
const wires = (patch: CoreDoc) => [...patch.wires].map(([to, from]) => `${from} -> ${to}`).sort();
const pull = (patch: CoreDoc, from: string) => edited(patch, [`unwire ${cables(patch).find((wire) => wire.sourceNodeId === from)!.id}`]);

describe('two cables in one socket', () => {
    const two = connect(START, 'b.audio', 'out.audio');
    const three = connect(two, 'c.audio', 'out.audio');

    it('add up, however many, and show as cables with no card between', () => {
        expect(seen(three)).toEqual(['a -> out.audio', 'b -> out.audio', 'c -> out.audio']);
        expect(cards(three)).toEqual(cards(START));
        expect(new Set(cables(three).map((wire) => wire.id)).size).toBe(3);
        expect([...jointsOf(three).keys()].map((id) => three.nodes.get(id)!.kind)).toEqual(['audio.mix', 'audio.mix']);
        // The one that is there already is not put in again.
        expect(connectLines(model(three), 'b.audio', 'out.audio')).toEqual([]);
    });

    it('leave a voice its own way out beside the melody that it only turns down', () => {
        const ducked = docFromLines(['node voice audio.sine', 'node melody audio.sine', 'node duck audio.duck', 'node out audio.out', 'wire voice.audio -> out.audio', 'wire melody.audio -> duck.audio', 'wire voice.audio -> duck.by']);
        expect(seen(connect(ducked, 'duck.audio', 'out.audio')).filter((wire) => wire.endsWith('out.audio'))).toEqual(['duck -> out.audio', 'voice -> out.audio']);
    });

    it('leave the patch as it was when one is pulled out, whichever it is', () => {
        expect(wires(pull(two, 'b'))).toEqual(wires(START));
        expect(pull(two, 'b').nodes.size).toBe(START.nodes.size);
        for (const gone of ['a', 'b', 'c']) expect(seen(pull(three, gone))).toEqual(['a', 'b', 'c'].filter((id) => id !== gone).map((id) => `${id} -> out.audio`));
        const last = pull(pull(three, 'a'), 'c');
        expect(wires(last)).toEqual(['b.audio -> out.audio']);
        expect(jointsOf(last).size).toBe(0);
        expect(last.nodes.size).toBe(START.nodes.size);
    });

    it('go with what they come from, and with what hears them', () => {
        const without = (ids: string[]) => edited(three, deleteLines(model(three), ids));
        expect(seen(without(['b']))).toEqual(['a -> out.audio', 'c -> out.audio']);
        expect(wires(without(['a', 'b']))).toEqual(['c.audio -> out.audio']);
        expect([...without(['out']).nodes.keys()]).toEqual(['a', 'b', 'c', 'lfo']);
    });

    it('are for sounds and notes: a value takes the place of the old one', () => {
        const patch = docFromLines(['node k1 keys.in', 'node k2 keys.in', 'node l1 ctl.lfo', 'node l2 ctl.lfo', 'node v audio.voice', 'node f audio.filter', 'wire k1.notes -> v.notes', 'wire l1.value -> f.cutoff']);
        const after = connect(connect(patch, 'k2.notes', 'v.notes'), 'l2.value', 'f.cutoff');
        expect(seen(after)).toEqual(['k1 -> v.notes', 'k2 -> v.notes', 'l2 -> f.cutoff']);
    });

    it('add up for two pitch wheels and two pedals, and a sum anywhere else is a card', () => {
        const patch = docFromLines(['node m midi.in', 'node n midi.in', 'node o midi.in', 'node v audio.synth', 'wire m.bend -> v.bend', 'wire m.sustain -> v.pedal']);
        const after = [['n.bend', 'v.bend'], ['o.bend', 'v.bend'], ['n.sustain', 'v.pedal']].reduce((now, [from, to]) => connect(now, from!, to!), patch);
        expect(seen(after)).toEqual(['m -> v.bend', 'm -> v.pedal', 'n -> v.bend', 'n -> v.pedal', 'o -> v.bend']);
        expect(cards(after)).toEqual(cards(patch));
        // A device that goes takes its own along and leaves the rest.
        const left = edited(after, deleteLines(model(after), ['n', 'o']));
        expect(wires(left)).toEqual(wires(patch));
        expect([...left.nodes.keys()]).toEqual(['m', 'v']);
        const sum = docFromLines(['node a ctl.lfo', 'node b ctl.lfo', 'node s ctl.add', 'node f audio.filter', 'wire a.value -> s.a', 'wire b.value -> s.b', 'wire s.value -> f.cutoff']);
        expect(cards(sum)).toEqual(['a', 'b', 's', 'f']);
        // An envelope's level is no pedal.
        expect(seen(connect(connect(patch, 'm.k1', 'v.sustain'), 'n.k1', 'v.sustain')).filter((one) => one.endsWith('.sustain'))).toEqual(['n -> v.sustain']);
    });

    it('let an effect in on the way of one of them, right where that one goes in', () => {
        for (const one of ['a', 'b', 'c']) {
            const to = [...three.wires].find(([, from]) => from === `${one}.audio`)![0];
            const through = connect(patchAfter(three, ['node fx audio.delay', `wire ${one}.audio -> fx.audio`]), 'fx.audio', to);
            const others = ['a', 'b', 'c', 'fx'].filter((id) => id !== one).map((id) => `${id} -> out.audio`);
            expect(seen(through)).toEqual([...others, `${one} -> fx.audio`].sort());
        }
    });

    it('let an effect take the place of the sound it hears, and no other', () => {
        const patch = patchAfter(two, ['node fx audio.delay', 'wire a.audio -> fx.audio']);
        const through = connect(patch, 'fx.audio', 'out.audio');
        expect(seen(through)).toEqual(['a -> fx.audio', 'b -> out.audio', 'fx -> out.audio']);
        // The dry sound beside it is one more cable.
        expect(seen(connect(through, 'a.audio', 'out.audio'))).toEqual(['a -> fx.audio', 'a -> out.audio', 'b -> out.audio', 'fx -> out.audio']);
    });

    it('take a track\'s mix off an output that a second sound goes into', () => {
        const patch = docFromLines([
            'node t timeline.track', 'node v audio.voice', 'node p audio.pan', 'node out audio.out', 'node b audio.sine',
            'wire t.notes -> v.notes', 'wire v.audio -> p.audio', 'wire t.pan -> p.pan', 'wire p.audio -> out.audio', 'wire t.gain -> out.volume', 'wire t.muted -> out.mute',
        ]);
        const after = connect(patch, 'b.audio', 'out.audio');
        expect(after.wires.has('out.volume') || after.wires.has('out.mute')).toBe(false);
        expect(after.wires.get('t-gain.gain')).toBe('t.level');
        expect(seen(after).filter((wire) => wire.endsWith('out.audio'))).toEqual(['b -> out.audio', 'v -> out.audio']);
        expect(cards(after).sort()).toEqual(['b', 'out', 'v']);
    });

    it('play a track from two keyboards', () => {
        const patch = docFromLines(['node k1 keys.in', 'node k2 keys.in', 'node t timeline.track', 'node v audio.voice', 'wire k1.notes -> t.input', 'wire t.notes -> v.notes']);
        const after = connect(patch, 'k2.notes', 'v.notes');
        expect(cables(after).map((wire) => [wire.sourceNodeId, wire.targetNodeId, wire.track])).toEqual([['k1', 'v', 't'], ['k2', 'v', 't']]);
        expect(wires(pull(after, 'k1'))).toEqual(['k2.notes -> t.input', 't.notes -> v.notes']);
    });

    it('come along with a copy, and into a group', () => {
        const again = (ids: string[], sameLevel = true) => {
            const { lines, names } = againLines(model(three), takeCopy(model(three), emptyOverlay(), ids)!, 0, 0, new Set(), sameLevel);
            return { patch: patchAfter(three, lines), names };
        };
        const { patch, names } = again(['out', 'b']);
        expect([...names.keys()].sort()).toEqual(['b', 'out']);
        expect(seen(patch)).toEqual([...seen(three), 'a -> out2.audio', 'b2 -> out2.audio', 'c -> out2.audio'].sort());
        // On another level only what was copied is there to hear.
        const elsewhere = again(['out', 'b'], false).patch;
        expect(elsewhere.wires.get('out2.audio')).toBe('b2.audio');
        expect(jointsOf(elsewhere).size).toBe(2);

        const [inner, outer] = [three.wires.get('mix2.a')!.split('.')[0]!, 'mix2'];
        expect(withJoints(three, ['a', 'b'])).toEqual(['a', 'b', inner]);
        expect(withJoints(three, ['a', 'out']).sort()).toEqual(['a', inner, outer, 'out'].sort());
        expect(withJoints(three, ['out'])).toEqual(['out']);
    });

    it('stay a card where what they add up goes to two places', () => {
        const patch = patchAfter(two, ['node rec audio.delay', 'wire mix.audio -> rec.audio']);
        expect(cards(patch)).toContain('mix');
    });
});

it('leaves out of a step of undo the cables that are as it asks already', () => {
    const patch = docFromLines(['node keys keys.in', 'node bass audio.voice', 'node drums audio.voice', 'wire keys.notes -> bass.notes']);
    expect(leftToDo(patch, ['unwire drums.notes', 'del drums', 'wire keys.notes -> bass.notes'])).toEqual(['del drums']);
    const again = ['unwire bass.notes', 'wire keys.notes -> bass.notes'];
    expect(leftToDo(patch, again)).toEqual(again);
    const swap = ['del bass', 'node bass audio.voice', 'wire keys.notes -> bass.notes'];
    expect(leftToDo(patch, swap)).toEqual(swap);
});

it('a step back that fills a socket with a new node\'s cable, and empties it again, keeps both', () => {
    // An effect put in with the mix moved behind it: taken back, the mixer hears the effect for a moment.
    const patch = docFromLines(['node synth audio.voice', 'node fx audio.chorus', 'node gain audio.gain', 'node mix audio.mix', 'wire synth.audio -> fx.audio', 'wire fx.audio -> gain.audio', 'wire gain.audio -> mix.a']);
    const back = ['unwire gain.audio', 'unwire mix.a', 'unwire fx.audio', 'wire synth.audio -> gain.audio', 'wire fx.audio -> mix.a', 'wire gain.audio -> fx.audio', 'unwire mix.a', 'wire gain.audio -> mix.a', 'unwire fx.audio', 'del fx'];
    expect(leftToDo(patch, back)).toEqual(back);
});

describe('a cable between two sorts of signal', () => {
    const PATCH = docFromLines(['node bass audio.voice', 'node keys keys.in', 'node lfo ctl.lfo', 'node dot picture.shape size=0.3', 'node full picture.shape size=1', 'node change picture.pick', 'wire keys.notes -> bass.notes']);
    const loud = connect(PATCH, 'bass.audio', 'dot.size');

    it('a sound pushes a number from where it is set, with no card between', () => {
        expect(seen(loud)).toEqual(['bass -> dot.size', 'keys -> bass.notes']);
        expect(cards(loud)).toEqual(cards(PATCH));
        const on = (patch: CoreDoc) => [...jointsOf(patch).keys()].map((id) => patch.nodes.get(id)!).map(({ kind, sets }) => [kind, Object.fromEntries(sets)]);
        expect(on(loud)).toEqual([['audio.level', {}], ['ctl.sway', { rest: '0', depth: '0.5' }]]);
        // It keeps what it is set to, for a hand to turn.
        expect(loud.nodes.get('dot')!.sets.get('size')).toBe('0.3');
        // One at its most already is pushed down.
        expect(on(connect(PATCH, 'bass.audio', 'full.size'))[1]).toEqual(['ctl.sway', { rest: '0', depth: '-0.5' }]);
        // Put in again, nothing changes.
        expect(connectLines(model(loud), 'bass.audio', 'dot.size')).toEqual([]);
    });

    it('a wave swings a dial to both sides of where it is set, unless it is told where to go', () => {
        const patch = patchAfter(PATCH, ['node beat ctl.cycle', 'node told ctl.cycle low=0.2 high=0.4', 'node cabled ctl.cycle', 'node wide ctl.scale', 'node lp audio.filter', 'wire wide.value -> cabled.high']);
        const lines = (from: string, to: string) => connectLines(model(patch), from, to);
        expect(lines('lfo.value', 'lp.cutoff')).toEqual(['node lfo-sway ctl.sway rest=0.5 depth=0.3', 'wire lfo.value -> lfo-sway.by', 'wire lfo-sway.move -> lp.cutoff']);
        expect(lines('beat.value', 'dot.size')[0]).toContain('ctl.sway rest=0.5');
        // Straight in: numbers of the dial's own, a range that a wave is stretched onto, and what chooses.
        for (const [from, to] of [['told.value', 'dot.size'], ['cabled.value', 'dot.size'], ['lfo.value', 'wide.value'], ['wide.value', 'dot.size'], ['lfo.value', 'lp.mode']] as const) expect(lines(from, to), to).toEqual([`wire ${from} -> ${to}`]);
    });

    it('notes give a colour for each chord', () => {
        const tinted = connect(PATCH, 'keys.notes', 'dot.colour');
        expect(seen(tinted)).toEqual(['keys -> bass.notes', 'keys -> dot.colour']);
        expect([...jointsOf(tinted).keys()].map((id) => tinted.nodes.get(id)!.kind)).toEqual(['note.colour']);
    });

    it('a key or a pedal presses a button', () => {
        const patch = patchAfter(PATCH, ['node loop audio.looper']);
        const pressed = connect(connect(patch, 'keys.notes', 'loop.record'), 'keys.sustain', 'loop.stop');
        expect(seen(pressed)).toEqual(['keys -> bass.notes', 'keys -> loop.record', 'keys -> loop.stop']);
        expect(cards(pressed)).toEqual(cards(patch));
        expect([...jointsOf(pressed).keys()].map((id) => pressed.nodes.get(id)!.kind)).toEqual(['note.trigger', 'ctl.trigger']);
    });

    it('notes set a number by how high the key is, and choose with the white keys where it chooses', () => {
        const set = (to: string) => {
            const made = connect(PATCH, 'keys.notes', to);
            expect(cards(made)).toEqual(cards(PATCH));
            const { kind, sets } = made.nodes.get([...jointsOf(made).keys()][0]!)!;
            return [kind, Object.fromEntries(sets)];
        };
        expect(set('dot.size')).toEqual(['note.number', { low: '0', high: '1', first: '0.3' }]);
        expect(set('change.pick')).toEqual(['note.number', { low: '1', high: '6', first: '1', whole: '1' }]);
    });

    it('leaves nothing behind when it is pulled out, replaced, or loses an end', () => {
        const pulled = edited(loud, [`unwire ${cables(loud).find((wire) => wire.sourceNodeId === 'bass')!.id}`]);
        expect(wires(pulled)).toEqual(wires(PATCH));
        expect(pulled.nodes.size).toBe(PATCH.nodes.size);
        const replaced = edited(loud, connectLines(model(loud), 'lfo.value', 'dot.size'));
        const waving = patchAfter(PATCH, ['node beat ctl.cycle', ...connectLines(model(PATCH), 'lfo.value', 'dot.size')]);
        expect(seen(replaced)).toEqual(['keys -> bass.notes', 'lfo -> dot.size']);
        expect([...jointsOf(replaced).keys()]).toEqual(['lfo-sway']);
        expect(replaced.nodes.size).toBe(PATCH.nodes.size + 1);
        for (const id of ['bass', 'dot']) expect(jointsOf(edited(loud, deleteLines(model(loud), [id]))).size).toBe(0);
        // Also in the middle of one edit, as the assistant writes it.
        const again = patchAfter(waving, connectLines(model(waving), 'beat.value', 'dot.size'));
        expect([...jointsOf(again).keys()]).toEqual(['beat-sway']);
        expect(again.nodes.has('lfo-sway')).toBe(false);
        // And the other way round: a sound in the place of a number.
        const waved = connect(PATCH, 'lfo.value', 'dot.size');
        expect(seen(edited(waved, connectLines(model(waved), 'bass.audio', 'dot.size')))).toEqual(['bass -> dot.size', 'keys -> bass.notes']);
    });

    it('what turns a dial and what moves it are both there, whichever came first', () => {
        const patch = patchAfter(PATCH, ['node hand ctl.scale', 'node other ctl.scale', 'node beat ctl.cycle']);
        const wave = connect(connect(patch, 'hand.value', 'dot.size'), 'lfo.value', 'dot.size');
        const hand = connect(connect(patch, 'lfo.value', 'dot.size'), 'hand.value', 'dot.size');
        for (const both of [wave, hand]) {
            expect(seen(both)).toEqual(['hand -> dot.size', 'keys -> bass.notes', 'lfo -> dot.size']);
            expect(both.wires.get('lfo-sway.at')).toBe('hand.value');
            expect(both.nodes.size).toBe(patch.nodes.size + 1);
            for (const from of ['hand.value', 'lfo.value']) expect(connectLines(model(both), from, 'dot.size')).toEqual([]);
            // Each gives its place to one of its own sort.
            expect(seen(edited(both, connectLines(model(both), 'other.value', 'dot.size')))).toEqual(['keys -> bass.notes', 'lfo -> dot.size', 'other -> dot.size']);
            expect(seen(edited(both, connectLines(model(both), 'beat.value', 'dot.size')))).toEqual(['beat -> dot.size', 'hand -> dot.size', 'keys -> bass.notes']);
            // Pulled out or gone, it leaves the other as if it had been alone.
            const id = (from: string) => cables(both).find((wire) => wire.sourceNodeId === from)!.id;
            for (const without of [edited(both, [`unwire ${id('lfo')}`]), edited(both, deleteLines(model(both), ['lfo']))]) {
                expect(without.wires.get('dot.size')).toBe('hand.value');
                expect(jointsOf(without).size).toBe(0);
            }
            for (const without of [edited(both, [`unwire ${id('hand')}`]), edited(both, deleteLines(model(both), ['hand']))]) {
                expect(wires(without)).toEqual(wires(connect(patch, 'lfo.value', 'dot.size')));
            }
            expect(edited(both, deleteLines(model(both), ['dot'])).nodes.has('lfo-sway')).toBe(false);
            // In a group with all of it; else it stays at the dial.
            expect(withJoints(both, ['lfo', 'hand', 'dot'])).toContain('lfo-sway');
            expect(withJoints(both, ['lfo', 'dot'])).toEqual(['lfo', 'dot']);
        }
    });

    it('notes and a sound share a dial too', () => {
        const both = connect(connect(PATCH, 'keys.notes', 'dot.size'), 'bass.audio', 'dot.size');
        expect(seen(both)).toEqual(['bass -> dot.size', 'keys -> bass.notes', 'keys -> dot.size']);
        expect(cards(both)).toEqual(cards(PATCH));
        const other = connect(connect(PATCH, 'bass.audio', 'dot.size'), 'keys.notes', 'dot.size');
        expect(seen(other)).toEqual(seen(both));
        expect(cards(other)).toEqual(cards(PATCH));
    });

    it('goes into a group and into a copy with what it joins', () => {
        const [level] = jointsOf(loud).keys();
        expect(withJoints(loud, ['bass', 'dot'])).toContain(level);
        const copy = takeCopy(model(loud), emptyOverlay(), ['bass', 'dot'])!;
        expect(copy.nodes.map((node) => node.kind)).toContain('audio.level');
        // Movement stays at its dial, where how far it goes is seen.
        const waved = connect(PATCH, 'lfo.value', 'dot.size');
        expect(withJoints(waved, ['lfo'])).toEqual(['lfo']);
        expect(withJoints(waved, ['dot'])).toEqual(['dot']);
        expect(withJoints(waved, ['lfo', 'dot'])).toEqual(['lfo', 'dot', 'lfo-sway']);
    });
});

describe('movement on a dial, when what is around it changes', () => {
    const moved = docFromLines(['node v audio.voice', 'node lfo ctl.lfo', 'node s ctl.sway rest=0.5 depth=-0.7', 'wire lfo.value -> s.by', 'wire s.move -> v.decay']);
    const become = (kind: string) => {
        const lines = [`kind v ${kind}`];
        return patchAfter(moved, [...lines, ...tidyLines(moved, lines, [], undefined, KINDS)], KINDS);
    };

    it('goes with the dial that a new kind does not have, and stays on one it has', () => {
        expect(cards(become('audio.sine'))).toEqual(['v', 'lfo']);
        expect(wires(become('audio.sine'))).toEqual([]);
        expect(wires(become('audio.sampler'))).toEqual(wires(moved));
    });

    it('goes when the wave becomes what gives no number', () => {
        const lines = ['kind lfo audio.sine'];
        expect([...patchAfter(moved, [...lines, ...tidyLines(moved, lines, [], undefined, KINDS)], KINDS).nodes.keys()]).toEqual(['v', 'lfo']);
    });

    it('swings another dial as far, once its cable is moved there', () => {
        expect(swingsOn(moved, 's.by', ['node s2 ctl.sway rest=0.5 depth=0.3', 'wire lfo.value -> s2.by'])).toEqual(['set s2.depth -0.7']);
        expect(swingsOn(moved, 's.by', ['wire lfo.value -> v.family'])).toEqual([]);
        expect(swingsOn(START, 'out.audio', ['node s2 ctl.sway rest=0.5 depth=0.3'])).toEqual([]);
    });

    it('stays on the speaker when a track takes its fader off that', () => {
        const patch = docFromLines(['node t timeline.track', 'node a audio.sine', 'node lfo ctl.lfo', 'node s ctl.sway', 'node out audio.out', 'wire a.audio -> out.audio', 'wire lfo.value -> s.by', 'wire t.gain -> s.at', 'wire s.move -> out.volume']);
        const after = patchAfter(patch, ownMixLines(patch, 'out.audio', (base) => base));
        expect(wires(after)).toEqual(['a.audio -> t-gain.audio', 'lfo.value -> s.by', 's.move -> out.volume', 't-gain.audio -> out.audio', 't.level -> t-gain.gain']);
    });
});
