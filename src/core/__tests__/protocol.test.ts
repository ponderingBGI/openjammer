import { describe, expect, it } from 'vitest';
import {
    SONG_OPS_BYTES,
    SONG_OPS_MOST,
    applyOp,
    docFromLines,
    formatNumber,
    isOpLine,
    parseConst,
    parseKind,
    parseOp,
    parseServerLine,
    editRequests,
    PATCH_OPS_MOST,
    songOpGroups,
    songOpsRequest,
    splitOps,
    parseValueLine,
    printConst,
    printOp,
    quoteText,
    splitRef,
    unquoteText,
    words,
} from '../protocol';

// The example the core's README opens with (core/examples/wobble.oj).
const WOBBLE = `# A saw through a filter whose cutoff is swept by a slow LFO.
node lfo    ctl.lfo        rate=0.5
node sweep  ctl.scale      low=200 high=2400
node osc    audio.saw      freq=110 level=0.4
node lp     audio.lowpass
node out    audio.out

wire lfo.value   -> sweep.value
wire sweep.value -> lp.cutoff
wire osc.audio   -> lp.audio
wire lp.audio    -> out.audio
`;

describe('the words of a line', () => {
    it('keeps a quoted text as one word, escapes and spaces included', () => {
        expect(words('node p picture.comfyui prompt="a red \\"fox\\"" seed=3')).toEqual([
            'node', 'p', 'picture.comfyui', 'prompt="a red \\"fox\\""', 'seed=3',
        ]);
        expect(words('  set  a.b   1  ')).toEqual(['set', 'a.b', '1']);
    });

    it('quotes and unquotes a text the way a patch does', () => {
        const text = 'line one\nsays "hi" \\ there';
        expect(quoteText(text)).toBe('"line one\\nsays \\"hi\\" \\\\ there"');
        expect(unquoteText(quoteText(text))).toBe(text);
    });

    it('splits node.port at the last dot, since a node id may hold dots', () => {
        expect(splitRef('wah/lfo.value')).toEqual(['wah/lfo', 'value']);
        expect(splitRef('x-1.y.rate')).toEqual(['x-1.y', 'rate']);
        expect(() => splitRef('nodot')).toThrow(/node>\.<port/);
    });
});

describe('ops', () => {
    it('parses and prints all six, round trip', () => {
        const lines = [
            'node osc audio.saw freq=110 level=0.4',
            'node note draw.text x=40 y=-60 text="the bass"',
            'del lp',
            'wire osc.audio -> lp.audio',
            'unwire lp.audio',
            'set lp.cutoff 800',
            'set label.a "good evening"',
            'unset lp.cutoff',
            'kind lp audio.filter',
        ];
        for (const line of lines) expect(printOp(parseOp(line)!)).toBe(line);
        expect(parseOp('node note draw.text text="a b"')).toEqual({ op: 'node', id: 'note', kind: 'draw.text', sets: [['text', '"a b"']] });
    });

    it('skips blank lines and comments, and refuses what is not an op', () => {
        expect(parseOp('')).toBeNull();
        expect(parseOp('   # a comment')).toBeNull();
        expect(() => parseOp('wire a.b c.d')).toThrow(/not an op/);
        expect(() => parseOp('watch lfo.value')).toThrow(/not an op/);
        expect(isOpLine('set a.b 1')).toBe(true);
        expect(isOpLine('watch a.b')).toBe(false);
    });

    it('applies ops as the engine does: one wire per input, del takes its wires', () => {
        const doc = docFromLines(WOBBLE.split('\n'));
        expect([...doc.nodes.keys()]).toEqual(['lfo', 'sweep', 'osc', 'lp', 'out']);
        expect(doc.nodes.get('sweep')!.sets.get('high')).toBe('2400');
        expect(doc.wires.get('lp.cutoff')).toBe('sweep.value');

        applyOp(doc, parseOp('wire lfo.value -> lp.cutoff')!);
        expect(doc.wires.get('lp.cutoff')).toBe('lfo.value');
        expect(doc.wires.size).toBe(4);

        applyOp(doc, parseOp('del lp')!);
        expect(doc.nodes.has('lp')).toBe(false);
        expect([...doc.wires]).toEqual([['sweep.value', 'lfo.value']]);

        applyOp(doc, parseOp('set osc.freq 220')!);
        applyOp(doc, parseOp('unset osc.level')!);
        expect([...doc.nodes.get('osc')!.sets]).toEqual([['freq', '220']]);
        // An op on a node that is not there changes nothing.
        applyOp(doc, parseOp('set gone.freq 1')!);
        expect(doc.nodes.has('gone')).toBe(false);
    });

    it('gives a node another kind in its place, as the engine tells it: the kind, then what it dropped', () => {
        const doc = docFromLines(WOBBLE.split('\n'));
        applyOp(doc, parseOp('set lp.cutoff 800')!);
        // `op kind lp audio.reverb`, then `op unset lp.cutoff` and `op unwire lp.cutoff` for what a reverb has no room for.
        for (const line of ['kind lp audio.reverb', 'unwire lp.cutoff', 'unset lp.cutoff']) applyOp(doc, parseOp(line)!);
        expect(doc.nodes.get('lp')!.kind).toBe('audio.reverb');
        expect(doc.nodes.get('lp')!.sets.size).toBe(0);
        expect(doc.wires.get('lp.audio')).toBe('osc.audio');
        expect(doc.wires.get('out.audio')).toBe('lp.audio');
        expect(doc.wires.has('lp.cutoff')).toBe(false);
        expect(isOpLine('kind lp audio.reverb')).toBe(true);
        expect(() => parseOp('kind lp')).toThrow(/not an op/);
    });
});

describe('constants', () => {
    it('reads numbers, colours and texts by how they are written', () => {
        expect(parseConst('0.5')).toEqual({ type: 'number', value: 0.5 });
        expect(parseConst('1,0.5,0')).toEqual({ type: 'colour', value: [1, 0.5, 0, 1] });
        expect(parseConst('1,0.5,0,0.8')).toEqual({ type: 'colour', value: [1, 0.5, 0, 0.8] });
        expect(parseConst('"a red fox"')).toEqual({ type: 'text', value: 'a red fox' });
        expect(() => parseConst('red')).toThrow();
        // As `oj-core/src/text.rs` writes it: an opaque colour has three parts.
        expect(printConst({ type: 'colour', value: [1, 0.5, 0, 1] })).toBe('1,0.5,0');
        expect(printConst({ type: 'colour', value: [1, 0.5, 0, 0.8] })).toBe('1,0.5,0,0.8');
        expect(parseConst('nothing')).toEqual({ type: 'nothing' });
        expect(printConst({ type: 'nothing' })).toBe('nothing');
        expect(printConst({ type: 'text', value: 'x "y"' })).toBe('"x \\"y\\""');
    });

    it('writes numbers plainly, without exponents or float noise', () => {
        expect(formatNumber(800)).toBe('800');
        expect(formatNumber(0.1 + 0.2)).toBe('0.3');
        expect(formatNumber(-0)).toBe('0');
        expect(formatNumber(0.0000001)).toBe('0.0000001');
        expect(formatNumber(123456789)).toBe('123456800');
        expect(() => formatNumber(Number.NaN)).toThrow();
    });
});

describe('what the engine says', () => {
    it('splits a line at its first space', () => {
        expect(parseServerLine('ok')).toEqual({ head: 'ok', rest: '' });
        expect(parseServerLine('why node \'osc\': freq=99999 is outside 20..20000')).toEqual({
            head: 'why', rest: 'node \'osc\': freq=99999 is outside 20..20000',
        });
        expect(parseValueLine('lfo.value 0.42')).toEqual({ ref: 'lfo.value', value: '0.42' });
        expect(parseValueLine('label.text "a b"')).toEqual({ ref: 'label.text', value: '"a b"' });
    });

    it('reads a kind line', () => {
        const line = '{"id":"ctl.lfo","dir":"/k/ctl.lfo","in":[{"name":"rate","flow":"value","type":"number","default":1,"min":0.001,"max":100,"unit":"Hz"}],"out":[{"name":"value","flow":"value","type":"number","default":0,"fail":"hold"}]}';
        const kind = parseKind(line)!;
        expect(kind.in[0]).toMatchObject({ name: 'rate', min: 0.001, max: 100, unit: 'Hz' });
        expect(parseKind('not json')).toBeNull();
        expect(parseKind('{"id":1}')).toBeNull();
    });
});

describe('song ops in requests of many', () => {
    it('groups ops in order within the ops and bytes a request holds', () => {
        const ops = Array.from({ length: SONG_OPS_MOST * 2 + 5 }, (_, i) => `set n${i}.key 60`);
        const groups = songOpGroups(ops);
        expect(groups.map((g) => g.length)).toEqual([SONG_OPS_MOST, SONG_OPS_MOST, 5]);
        expect(groups.flat()).toEqual(ops);
        // Long ops: as many as fit in the bytes, counted in UTF-8 (an é is two, a 🎵 four).
        const long = (i: number) => `node n${i} note name="${'é🎵'.repeat(10_000)}"`;
        const big = Array.from({ length: 12 }, (_, i) => long(i));
        const bytes = (text: string) => new TextEncoder().encode(text).length;
        const byBytes = songOpGroups(big);
        for (const [at, group] of byBytes.entries()) {
            expect(bytes(group.join('; '))).toBeLessThanOrEqual(SONG_OPS_BYTES);
            // Full: the next op would not have fitted.
            const next = byBytes[at + 1]?.[0];
            if (next) expect(bytes(group.join('; ')) + 2 + bytes(next)).toBeGreaterThan(SONG_OPS_BYTES);
        }
        expect(byBytes.flat()).toEqual(big);
        expect(byBytes.length).toBeGreaterThan(1);
        expect(songOpGroups([])).toEqual([]);
    });

    it('puts ops of the patch that follow each other in one request of an edit, and every other line in its own', () => {
        const sets = Array.from({ length: PATCH_OPS_MOST + 1 }, (_, i) => `set a.b ${i}`);
        expect(editRequests(['node x y', 'del z', 'layout node x place x=1', 'song set t.gain 2', 'group.x', 'inside k set a.b 1', ...sets])).toEqual([
            ['node x y', 'del z'], ['layout node x place x=1'], ['song set t.gain 2'], ['group.x'], ['inside k set a.b 1'], sets.slice(0, -1), sets.slice(-1),
        ]);
        expect(editRequests([])).toEqual([]);
    });

    it('asks for one op as it always did, and for more as song ops', () => {
        expect(songOpsRequest(['del a'])).toBe('song del a');
        expect(songOpsRequest(['del a', 'set b.x 1'])).toBe('song ops del a; set b.x 1');
    });

    it('splits the ops of a request where the engine does: at a ; outside quotes', () => {
        expect(splitOps('set c.name "a; b \\"c; d\\""; del c1 ;node x note at=3')).toEqual(['set c.name "a; b \\"c; d\\""', 'del c1', 'node x note at=3']);
        expect(splitOps('del a')).toEqual(['del a']);
        const ops = ['node t track name="x;y"', 'set t.name "\\\\"', 'del q'];
        expect(splitOps(songOpsRequest(ops).slice('song ops '.length))).toEqual(ops);
    });
});
