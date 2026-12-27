/** An edit taken apart into the levels it is about: the patch and what is inside its groups. */

import { describe, expect, it } from 'vitest';
import shipped from '../../../core/__tests__/fixtures/kinds';
import { patchAfter, wiresInto } from '../../../core/joins';
import type { CoreModel } from '../../../core/projection';
import { docFromLines, type Kind } from '../../../core/protocol';
import { planAll, printLevels } from '../levels';

const KINDS = new Map((shipped as Kind[]).map((kind) => [kind.id, kind]));
const port = (kind: string, side: 'in' | 'out', name: string) => KINDS.get(kind)![side].find((one) => one.name === name)!;
/** `synth`: a sine through a filter, its `dark` leading to the cutoff. */
const GROUP = {
    ...KINDS.get('audio.gain')!, id: 'group.1', patch: true,
    in: [{ ...port('audio.lowpass', 'in', 'cutoff'), name: 'dark', inside: ['lp.cutoff'] }],
    out: [{ ...port('audio.lowpass', 'out', 'audio'), inside: ['lp.audio'] }],
} as unknown as Kind;
const root: CoreModel = {
    kinds: new Map([...KINDS, ['group.1', GROUP]]),
    patch: docFromLines(['node synth group.1', 'node twin group.1', 'node wob ctl.lfo', 'node echo audio.delay', 'node song timeline.track', 'node out audio.out', 'wire wob.value -> synth.dark', 'wire synth.audio -> echo.audio', 'wire echo.audio -> out.audio']),
    layout: docFromLines([]),
};
const insides = new Map([['group.1', { patch: docFromLines(['node osc audio.sine', 'node lp audio.lowpass', 'wire osc.audio -> lp.audio']), layout: docFromLines([]) }]]);
const plan = (...lines: string[]) => planAll(root, insides, new Set(), lines.join('\n'), () => ({ placeOf: () => ({ x: 0, y: 0 }) }));
const ops = (...lines: string[]) => {
    const made = plan(...lines);
    if ('refused' in made) throw new Error(made.refused);
    return made.lines.filter((line) => !/(^| )layout node /.test(line));
};

describe('the patch with its groups', () => {
    it('is told level by level, and two of one kind once', () => {
        const text = printLevels(root, insides);
        expect(text).toContain('# inside synth\nnode synth/osc audio.sine\nnode synth/lp audio.lowpass\nwire synth/osc.audio -> synth/lp.audio\nwire synth/:inputs.dark -> synth/lp.cutoff\nwire synth/lp.audio -> synth/:outputs.audio');
        expect(text).toContain('# inside twin is the same as inside synth');
    });
});

describe('an edit of a group', () => {
    it('goes to the kind of the group, before what the edit asks at the top', () => {
        expect(ops('set echo.time 0.4', 'set synth/osc.freq 110')).toEqual(['inside group.1 set osc.freq 110', 'set echo.time 0.4']);
    });

    it('gives a port the name it is asked under, and takes one away with what holds it', () => {
        expect(ops('wire synth/:inputs.tune -> synth/osc.freq')[0]).toMatch(/^inside group\.1 in tune value number .*-> osc\.freq$/);
        expect(ops('unwire synth/:inputs.dark')).toEqual(['unwire synth.dark', 'inside group.1 remove in dark']);
    });

    it('passes over what is said behind a line', () => {
        expect(ops('set synth/osc.freq 110 # low', 'unwire synth/osc.audio -> synth/lp.audio # apart')).toEqual(ops('set synth/osc.freq 110', 'unwire synth/osc.audio -> synth/lp.audio'));
        expect(ops('group both wob echo # one card')).toEqual(ops('group both wob echo'));
    });

    it('lets go of a port whose node goes', () => {
        expect(ops('del synth/lp')).toEqual(expect.arrayContaining(['unwire synth.dark', 'inside group.1 remove in dark', 'unwire echo.audio', 'inside group.1 remove out audio', 'inside group.1 del lp']));
    });

    it('puts nodes inside a group together in there, with the name that is asked for', () => {
        const made = ops('group synth/tone synth/lp', 'name synth/tone Warm Tone');
        expect(made[0]).toMatch(/^group group\.\d+ group$/);
        expect(made).toContain('inside group.1 del lp');
        expect(made).toContain('inside group.1 layout set tone.text "Warm Tone"');
        expect(made.at(-2)).toBe('del group');
        expect(plan('group synth/tone synth/lp', 'group synth/tone2 osc')).toEqual({ refused: expect.stringContaining('a group is made where its nodes are') });
        expect(plan('group lost/tone lost/lp')).toEqual({ refused: expect.stringContaining('there is no group lost') });
    });

    it('is refused where a value or a wire would do nothing, with the line that would', () => {
        expect(plan('set synth/lp.cutoff 300')).toEqual({ refused: expect.stringContaining('set synth.dark') });
        expect(plan('wire synth/osc.audio -> echo.audio')).toEqual({ refused: expect.stringContaining('wire synth/osc.audio -> synth/:outputs.<port>') });
        expect(plan('wire wob.value -> synth/osc.freq')).toEqual({ refused: expect.stringContaining('wire synth/:inputs.<port> -> synth/osc.freq') });
    });
});

describe('an edit of groups, line after line', () => {
    const kindOf = (id: string, ports: { in?: object[]; out?: object[] }) => ({ ...KINDS.get('audio.gain')!, id, patch: true, in: [], out: [], ...ports }) as unknown as Kind;
    /** `outer` holds `sub`, a group too: `p` leads through `sub.dark` to the cutoff. */
    const cutoff = port('audio.lowpass', 'in', 'cutoff');
    const deep: CoreModel = {
        kinds: new Map([...KINDS, ['group.1', GROUP], ['group.2', kindOf('group.2', { in: [{ ...cutoff, name: 'p', inside: ['sub.dark'] }] })]]),
        patch: docFromLines(['node outer group.2']),
        layout: docFromLines([]),
    };
    const inner = new Map([...insides, ['group.2', { patch: docFromLines(['node sub group.1', 'node osc audio.sine freq=220']), layout: docFromLines([]) }]]);
    const deepOps = (...lines: string[]) => {
        const made = planAll(deep, inner, new Set(), lines.join('\n'), () => ({ placeOf: () => ({ x: 0, y: 0 }) }));
        if ('refused' in made) throw new Error(made.refused);
        return made.lines.filter((line) => /^inside \S+ (in|out|remove) /.test(line));
    };

    it('goes by the ports as the inner group left them', () => {
        const made = deepOps('del outer/sub/lp', 'wire outer/:inputs.p -> outer/osc.freq');
        expect(made.at(-1)).toMatch(/^inside group\.2 in p .*-> osc\.freq$/);
        expect(made.join('\n')).not.toMatch(/in p .*sub\.dark/);
    });

    it('starts a new port from the value its input is given in the same edit, through every group around it', () => {
        const set = new Map([...inner, ['group.1', { patch: docFromLines(['node osc audio.sine freq=220', 'node lp audio.lowpass']), layout: docFromLines([]) }]]);
        const made = planAll(deep, set, new Set(), 'set outer/sub/osc.freq 110\nwire outer/sub/:inputs.tune -> outer/sub/osc.freq\nwire outer/:inputs.tune -> outer/sub.tune', () => ({ placeOf: () => ({ x: 0, y: 0 }) }));
        const ports = 'refused' in made ? [made.refused] : made.lines.filter((line) => / in tune /.test(line));
        expect(ports).toEqual([expect.stringMatching(/^inside group\.1 in tune .*default=110 .*-> osc\.freq$/), expect.stringMatching(/^inside group\.2 in tune .*default=110 .*-> sub\.tune$/)]);
    });

    it('takes a port by any name, and words of a text for no port', () => {
        expect(ops('wire synth/:inputs.empty-in -> synth/osc.freq')[0]).toMatch(/^inside group\.1 in empty-in /);
        expect(ops('wire synth/osc.audio -> synth/:outputs.empty-out')[0]).toMatch(/^inside group\.1 out empty-out /);
        expect(ops('name synth/lp from :inputs.dark')).toEqual([expect.stringContaining('layout')]);
    });

    it('knows what ungroup puts back, by the names the engine gives', () => {
        const made = planAll({ ...root, patch: docFromLines(['node synth group.1', 'node osc audio.saw', 'node wob ctl.lfo', 'node out audio.out', 'wire wob.value -> synth.dark', 'wire synth.audio -> out.audio']) }, insides, new Set(), 'ungroup synth\ngroup both lp out', () => ({ placeOf: () => ({ x: 0, y: 0 }) }));
        if ('refused' in made) throw new Error(made.refused);
        expect(made.lines.filter((line) => !line.startsWith('layout '))).toEqual(['ungroup synth', 'group group.2 both lp out']);
        expect([...made.after.nodes.keys()].sort()).toEqual(['both', 'osc', 'synth_osc', 'wob']);
        expect(made.after.wires.get('both.audio')).toBe('synth_osc.audio');
        expect(made.after.wires.get('both.cutoff')).toBe('wob.value');
    });
});

describe('what the words of an id say', () => {
    it('is the name of a card, unless it is given another', () => {
        const names = (...lines: string[]) => plan(...lines) as { lines: string[] };
        const said = (...lines: string[]) => names(...lines).lines.flatMap((line) => /\.text (".*")$/.exec(line)?.[1] ?? []);
        expect(said('node lead_volume audio.gain', 'node bass_volume2 audio.gain', 'node eq audio.gain', 'node a_b audio.gain')).toEqual(['"Lead volume"', '"Bass volume 2"']);
        expect(said('node lead_volume audio.gain', 'name lead_volume Solo')).toEqual(['"Solo"']);
        expect(said('group both_of_them wob echo')).toEqual(['"Both of them"']);
        expect(said('group both_of_them wob echo', 'name both_of_them Two')).toEqual(['"Two"']);
    });
});

describe('nodes put together', () => {
    it('become one after the rest of the edit is done, named as asked, and a track stays outside', () => {
        const made = ops('group space echo song room', 'name space Big space', 'node room audio.gain', 'wire echo.audio -> room.audio', 'wire room.audio -> out.audio');
        expect(made.filter((line) => !/^layout set \S+\.[xy] /.test(line)).slice(-2)).toEqual(['group group.2 space echo room', 'layout set space.text "Big space"']);
    });

    it('can be gone into and wired by the same edit, in lines of any order, by the names they got', () => {
        const made = plan(
            'wire wob.value -> box/:inputs.time', 'wire box.wet -> out.audio', 'set box/echo.feedback 0.5', 'wire box/tone.audio -> box/:outputs.wet',
            'node tone audio.lowpass', 'node box/room audio.gain', 'wire echo.audio -> tone.audio', 'group box echo tone',
        );
        // A wire from outside straight to a side of the group is no wire.
        expect(made).toHaveProperty('refused');
        const good = plan(
            'wire wob.value -> box.time', 'wire box.wet -> out.audio', 'wire box/:inputs.time -> box/echo.time', 'wire box/room.audio -> box/:outputs.wet', 'wire box/tone.audio -> box/room.audio',
            'node tone audio.lowpass', 'node box/room audio.gain', 'wire echo.audio -> tone.audio', 'group box echo tone', 'name box Space',
        );
        if ('refused' in good) throw new Error(good.refused);
        const lines = good.lines.filter((line) => !/layout (?:node|set \S+\.[xy])/.test(line));
        const at = (part: string | RegExp) => lines.findIndex((line) => (typeof part === 'string' ? line === part : part.test(line)));
        expect(at('group group.2 box echo tone')).toBeGreaterThan(at('wire echo.audio -> tone.audio'));
        expect(at('inside group.2 node room audio.gain')).toBeGreaterThan(at('group group.2 box echo tone'));
        expect(at(/^wire wob-sway\.move -> box\.time$/)).toBeGreaterThan(at(/^inside group\.2 in time .*-> echo\.time$/));
        expect(at(/^wire box\.wet -> /)).toBeGreaterThan(at(/^inside group\.2 out wet .*<- room\.audio$/));
        // The echo was heard before it went in, and still is.
        expect(wiresInto(good.after, 'out.audio').map(({ from }) => from).sort()).toEqual(['box.audio', 'box.wet']);
        expect(good.after.wires.get('box.audio')).toBe('synth.audio');
        expect(good.touched).toEqual(expect.arrayContaining(['box', 'box/room']));
        // What is new in there lies on nothing that was put in.
        expect(good.lines.find((line) => line.startsWith('inside group.2 layout node room'))).not.toMatch(/x=0 y=0$/);
    });

    it('stand as one card where one card has room, and what made way for all that is in it comes back', () => {
        const spots = new Map(Object.entries({ synth: 0, echo: 300, out: 1200 }).map(([id, x]) => [id, { x, y: 0 }]));
        const at = (...lines: string[]) => {
            const made = planAll(root, insides, new Set(), lines.join('\n'), () => ({ placeOf: (id) => spots.get(id) ?? { x: 0, y: 900 } }));
            if ('refused' in made) throw new Error(made.refused);
            // The place of a group is the engine's before the edit sets it.
            const layout = patchAfter(docFromLines(['node rack place']), made.lines.flatMap((line) => (line.startsWith('layout ') ? [line.slice('layout '.length)] : [])));
            return (id: string) => ({ x: Number(layout.nodes.get(id)?.sets.get('x')), y: Number(layout.nodes.get(id)?.sets.get('y')) });
        };
        const chain = ['a', 'b', 'c', 'd', 'e', 'f'];
        const fresh = at(...chain.map((id) => `node ${id} audio.gain`), 'unwire out.audio', ...['echo', ...chain].map((id, i) => `wire ${id}.audio -> ${chain[i] ?? 'out'}.audio`), `group rack ${chain.join(' ')}`);
        expect(fresh('rack').x).toBeGreaterThan(300);
        expect(fresh('rack')).toMatchObject({ y: 0 });
        expect(fresh('out')).toEqual({ x: 1200, y: 0 });
        expect(at('group rack echo out')('rack')).toEqual({ x: 300, y: 0 });
    });

    it('are refused when there is nothing to put together', () => {
        for (const line of ['group space', 'group space song', 'group space nobody', 'ungroup echo', 'group a synth/osc']) expect(plan(line), line).toHaveProperty('refused');
    });
});
