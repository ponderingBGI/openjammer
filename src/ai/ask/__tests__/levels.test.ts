/** An edit taken apart into the levels it is about: the patch and what is inside its groups. */

import { describe, expect, it } from 'vitest';
import shipped from '../../../core/__tests__/fixtures/kinds.json';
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

    it('lets go of a port whose node goes', () => {
        expect(ops('del synth/lp')).toEqual(expect.arrayContaining(['unwire synth.dark', 'inside group.1 remove in dark', 'unwire echo.audio', 'inside group.1 remove out audio', 'inside group.1 del lp']));
    });

    it('is refused where a value or a wire would do nothing, with the line that would', () => {
        expect(plan('set synth/lp.cutoff 300')).toEqual({ refused: expect.stringContaining('set synth.dark') });
        expect(plan('wire synth/osc.audio -> echo.audio')).toEqual({ refused: expect.stringContaining('wire synth/osc.audio -> synth/:outputs.<port>') });
        expect(plan('wire wob.value -> synth/osc.freq')).toEqual({ refused: expect.stringContaining('wire synth/:inputs.<port> -> synth/osc.freq') });
    });
});

describe('nodes put together', () => {
    it('become one after the rest of the edit is done, named as asked, and a track stays outside', () => {
        const made = ops('group space echo song room', 'name space Big space', 'node room audio.gain', 'wire echo.audio -> room.audio', 'wire room.audio -> out.audio');
        expect(made.slice(-2)).toEqual(['group group.2 space echo room', 'layout set space.text "Big space"']);
    });

    it('are refused when there is nothing to put together', () => {
        for (const line of ['group space', 'group space song', 'group space nobody', 'ungroup echo', 'group a synth/osc']) expect(plan(line), line).toHaveProperty('refused');
    });
});
