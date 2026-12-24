import { describe, expect, it } from 'vitest';
import { seenCables } from '../../core/backstage';
import type { Kind } from '../../core/protocol';
import { aboutOf, songWords } from '../about';
import { bring, standings } from '../bring';
import { differs, emptyInside, emptyState, take, type State } from '../state';

const KINDS: ReadonlyMap<string, Kind> = new Map();
const made = (...lines: string[]): State => {
    const state = emptyState();
    for (const line of lines) expect(take(state, line), line).toBe(true);
    return state;
};
const PATCH = ['node osc audio.saw freq=220', 'node lp audio.lowpass cutoff=800', 'node verb audio.reverb mix=0.3', 'node out audio.out', 'wire osc.audio -> lp.audio', 'wire lp.audio -> verb.audio', 'wire verb.audio -> out.audio', 'layout node verb place x=10 y=20'];
const SONG = [
    'song node t track name="Keys"', 'song node m midi len=3840', 'song node c clip track="t" source="m" at=0 len=3840',
    'song node n1 note of="m" at=0 len=480 key=60', 'song node n2 note of="m" at=480 len=480 key=62',
    'song node m2 midi len=3840', 'song node c2 clip track="t" source="m2" at=3840 len=3840',
];
const brought = (now: State, then: State, wanted: Parameters<typeof bring>[2]) => differs(now, bring(now, then, wanted, KINDS), true);

describe('taking something from another moment', () => {
    it('brings a deleted card back between those it stood between, and changes nothing else', () => {
        const then = made(...PATCH);
        const now = made(...PATCH, 'del verb', 'layout del verb', 'wire lp.audio -> out.audio', 'set osc.freq 330');
        expect([...standings(now, then).cards]).toEqual([['osc', 'other'], ['lp', 'same'], ['verb', 'gone'], ['out', 'same']]);
        expect(brought(now, then, { cards: ['verb'] })).toEqual([
            'unwire out.audio', 'node verb audio.reverb mix=0.3', 'wire verb.audio -> out.audio', 'wire lp.audio -> verb.audio', 'layout node verb place x=10 y=20',
        ]);
    });

    it('gives a card what it was set to, and leaves its cables', () => {
        const then = made(...PATCH);
        const now = made(...PATCH, 'set osc.freq 330', 'unwire lp.audio');
        expect(brought(now, then, { cards: ['osc'] })).toEqual(['set osc.freq 220']);
        expect(standings(now, then).cables.get('lp.audio')).toBe('gone');
        expect(brought(now, then, { cables: ['lp.audio'] })).toEqual(['wire osc.audio -> lp.audio']);
    });

    it('brings a cable back beside the sound that plays there by now, also when what added the two up is gone', () => {
        const kind = (id: string, into: string[], out: string) => [id, { id, dir: null, in: into.map((name) => ({ name, flow: 'stream', type: 'audio' })), out: [{ name: out, flow: 'stream', type: 'audio' }] } as unknown as Kind] as const;
        const kinds = new Map([kind('audio.saw', [], 'audio'), kind('audio.mix', ['a', 'b'], 'audio'), kind('audio.out', ['audio'], 'none')]);
        const cards = ['node one audio.saw', 'node two audio.saw', 'node out audio.out'];
        const both = ['node out-mix audio.mix', 'wire one.audio -> out-mix.a', 'wire two.audio -> out-mix.b', 'wire out-mix.audio -> out.audio'];
        const then = made(...cards, ...both);
        const now = made(...cards, 'wire one.audio -> out.audio');
        const with2 = bring(now, then, { cables: ['out-mix.b'] }, kinds);
        const heard = [...seenCables(with2.patch).values()].filter(({ to }) => to === 'out.audio').map(({ from }) => from);
        expect(heard).toEqual(expect.arrayContaining(['one.audio', 'two.audio']));
        expect(differs(now, bring(now, then, { cables: ['out-mix.a'] }, kinds), true)).toEqual([]);
    });

    it('sets one half of a clip that was cut back, and leaves the other half', () => {
        const cut = ['song node t track name="Voice"', 'song node s source sample="x" bpm=100', 'song node a clip track="t" source="s" at=0 len=960', 'song node b clip track="t" source="s" at=960 len=960'];
        const then = made(...cut);
        const now = made(...cut, 'song set a.at 4000', 'song set b.at 8000');
        expect(brought(now, then, { song: ['a'] })).toEqual(['song set a.at 0']);
        expect(brought(now, then, { song: ['t'] })).toEqual(['song set a.at 0', 'song set b.at 960']);
    });

    it('brings a card whose neighbours went too, with the cables that still have two ends', () => {
        const then = made(...PATCH);
        const now = made('node out audio.out');
        expect(brought(now, then, { cards: ['verb'] })).toEqual(['node verb audio.reverb mix=0.3', 'wire verb.audio -> out.audio', 'layout node verb place x=10 y=20']);
    });

    it('gives a group the inside it had', () => {
        const inside = (state: State, freq: number) => {
            state.insides.set('group.1', emptyInside());
            take(state, `inside group.1 node osc audio.saw freq=${freq}`);
            return state;
        };
        const then = inside(made('node box group.1'), 100);
        const now = inside(made('node box group.1'), 200);
        expect(standings(now, then).cards.get('box')).toBe('other');
        expect(brought(now, then, { cards: ['box'] })).toEqual(['inside group.1 set osc.freq 100']);
    });

    it('brings a clip with its notes, and its track if that went too, but not the other clips', () => {
        const then = made(...SONG);
        const without = made(...SONG, 'song del c', 'song del n1', 'song del n2', 'song del m');
        expect([...standings(without, then).song]).toEqual([['t', 'same'], ['c', 'gone'], ['c2', 'same']]);
        const lines = brought(without, then, { song: ['c'] });
        expect(lines.map((line) => line.split(' ')[2]).sort()).toEqual(['c', 'm', 'n1', 'n2']);
        expect(brought(emptyState(), then, { song: ['c'] }).map((line) => line.split(' ')[2]).sort()).toEqual(['c', 'm', 'n1', 'n2', 't']);
        expect(brought(emptyState(), then, { song: ['t'] })).toHaveLength(SONG.length);
    });

    it('sees a sound that plays at another tempo, and leaves a track its place in the list', () => {
        const then = made('song node t track name="Bass" order=1', 'song node a audio bpm=120', 'song node c clip track="t" source="a" at=0 len=960');
        const now = made('song node t track name="Low" order=4', 'song node a audio', 'song node c clip track="t" source="a" at=0 len=960');
        expect([...standings(now, then).song]).toEqual([['t', 'other'], ['c', 'other']]);
        expect(brought(now, then, { song: ['c'] })).toEqual(['song set a.bpm 120']);
        expect(brought(now, then, { song: ['t'] })).toContain('song set t.name "Bass"');
        expect(brought(now, then, { song: ['t'] }).join()).not.toContain('order');
    });

    it('gives a clip the notes it had, without those written since', () => {
        const then = made(...SONG);
        const now = made(...SONG, 'song set n1.key 72', 'song del n2', 'song node n3 note of="m" at=960 len=480 key=64');
        expect([...standings(now, then).song]).toEqual([['t', 'same'], ['c', 'other'], ['c2', 'same']]);
        expect(brought(now, then, { song: ['c'] }).sort()).toEqual(['song del n3', 'song node n2 note of="m" at=480 len=480 key=62', 'song set n1.key 60']);
    });

    it('brings a track with what it plays through', () => {
        const then = made(...SONG, 'node t timeline.track', 'node syn audio.synth', 'node out audio.out', 'wire t.notes -> syn.notes', 'wire syn.audio -> out.audio');
        const now = made('node out audio.out');
        const lines = brought(now, then, { song: ['t'] });
        expect(lines).toEqual(expect.arrayContaining(['node t timeline.track', 'node syn audio.synth', 'wire t.notes -> syn.notes', 'wire syn.audio -> out.audio', 'song node t track name="Keys"']));
    });
});

describe('what a step is about', () => {
    it('is read from its lines', () => {
        const kind = (...lines: string[]) => aboutOf(lines).kind;
        expect(kind('node verb audio.reverb', 'unwire out.audio', 'wire verb.audio -> out.audio', 'layout node verb place x=1 y=1')).toBe('add');
        expect(kind('del verb', 'wire lp.audio -> out.audio')).toBe('delete');
        expect(kind('kind osc audio.sine')).toBe('swap');
        expect(kind('unwire out.audio')).toBe('cable');
        expect(kind('inside group.1 set lp.cutoff 7')).toBe('turn');
        expect(kind('layout move verb.x 1 2')).toBe('move');
        expect(kind('song node n note of="m" key=60')).toBe('notes');
        expect(kind('song move c.at 0 960')).toBe('clip');
        expect(kind('song set t.name "Bass"')).toBe('song');
        expect([...aboutOf(['wire lp.audio -> out.audio', 'inside group.1 set lp.cutoff 7']).ids]).toEqual(['lp', 'out', 'kind:group.1']);
    });

    it('has words when only the song changed', () => {
        expect(songWords(['song node c clip track="t"', 'song node m midi', 'song node n note of="m"'])).toBe('Add clip');
        expect(songWords(['song node n note of="m"', 'song node o note of="m"'])).toBe('Add 2 notes');
        expect(songWords(['song del n', 'song del o'])).toBe('Delete from the song');
        expect(songWords(['song set t.name "B"', 'set lp.cutoff 1'])).toBeNull();
    });
});
