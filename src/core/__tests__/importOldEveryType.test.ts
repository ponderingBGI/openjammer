/**
 * What the importer makes of each of the 30 node types the old app had, whole:
 * every op and every word of the report, against `fixtures/old/every-type.frozen.txt`.
 *
 * It is the net under a change of the tables the importer reads the old types
 * from (`engine/registry.ts`, `engine/manifest.ts`). A song's graph holds only
 * types and port names: its nodes' ports, settings and parameter numbers come
 * from those tables, so one of them changed changes how old songs sound.
 *
 * `every-type.json` is what goes in: each type with the settings, the ports and
 * the parameters (by their number, from 0) it had when it was frozen. It does
 * not follow the tables, as an old file does not.
 *
 * A change of the frozen text is a change of what people's old projects become.
 * When it is meant (a kind got an input), write it anew and read its diff:
 * `OJ_FREEZE=1 bun test ./src/core/__tests__/importOldEveryType.test.ts`
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import kindsJson from './fixtures/kinds.json';
import everyType from './fixtures/old/every-type.json';
import { importOldProject, type CoreImport } from '../importOld';
import type { Kind } from '../protocol';

const KINDS = new Map((kindsJson as unknown as Kind[]).map((kind) => [kind.id, kind]));
const FROZEN = join(__dirname, 'fixtures/old/every-type.frozen.txt');

type OldPort = readonly [direction: string, type: string, id: string, name: string];
interface OldType { data: Record<string, unknown>; params: string[]; ports: OldPort[] }
const TYPES = everyType as unknown as Record<string, OldType>;

/** One type put through the importer: with what its universal ports carry, and, for an Effect, which effect it is. */
interface Case {
    title: string;
    type: string;
    /** On the canvas a node says its settings; in a song's graph only what differs from its type. */
    canvas: Record<string, unknown>;
    song?: Record<string, unknown>;
    params: number;
    signal: 'audio' | 'control';
    /** The port left unwired: a Multiplier's second input, which wins over its factor. */
    open?: string;
}

/** The old Effect node was one of four, each with parameters of its own. */
const EFFECTS: Record<string, Record<string, number>> = {
    distortion: { amount: 0.7, level: 0.9 },
    filter: { type: 1, frequency: 800, q: 2, gain_db: 3 },
    reverb: { mix: 0.6 },
    delay: { time: 0.4, feedback: 0.5, mix: 0.6 },
};

const CASES: Case[] = Object.entries(TYPES).flatMap(([type, old]): Case[] => {
    const plain: Case = { title: type, type, canvas: old.data, params: old.params.length, signal: 'audio' };
    if (type === 'effect') {
        return [
            { ...plain, params: 2 },
            ...Object.entries(EFFECTS).map(([effectType, params]) => ({ ...plain, title: `effect, a ${effectType}`, canvas: { effectType, params }, song: { effectType }, params: Object.keys(params).length })),
        ];
    }
    if (!old.ports.some(([, carries]) => carries === 'universal')) return [plain];
    const either: Case[] = [{ ...plain, title: `${type}, of sounds` }, { ...plain, title: `${type}, of numbers`, signal: 'control' }];
    return type === 'multiplier' ? [...either, ...either.map((both) => ({ ...both, title: `${both.title}, by its factor`, open: 'in-2' }))] : either;
});

/** A node beside the one tried, and the wire between them. */
interface Partner { id: string; type: string; port: string; carries: string; own: OldPort }

/** Every port wired to a node of its own that gives, or takes, what it carries. */
function partners({ type, signal, open }: Case): Partner[] {
    return TYPES[type]!.ports.filter((own) => own[2] !== open).map((own): Partner => {
        const [direction, declared, port] = own;
        const carries = declared === 'universal' ? signal : declared;
        const id = `${direction === 'input' ? 'from' : 'to'}-${port}`;
        const pedal = port === 'pedal' || declared === 'universal';
        if (direction === 'output') return carries === 'audio' ? { id, type: 'speaker', port: 'audio-in', carries, own } : { id, type: 'keys', port: pedal ? 'pedal' : 'bundle-in', carries, own };
        if (carries === 'audio') return { id, type: 'keys', port: 'audio-out', carries, own };
        if (declared === 'universal') return { id, type: 'midi', port: 'knobs', carries, own };
        return { id, type: 'keyboard-visual', port: pedal ? 'pedal' : 'row-1', carries, own };
    });
}

/** The type in a workflow file, as the old app's `exportWorkflow` wrote one. */
function onCanvas(tried: Case): unknown {
    const node = (id: string, type: string, x: number, data: Record<string, unknown>) => ({
        id, type, position: { x, y: 0 }, data,
        ports: TYPES[type]!.ports.map(([direction, carries, port, name]) => ({ id: port, name, type: carries, direction })),
    });
    const beside = partners(tried);
    return {
        version: '1.1.0', name: 'One type',
        nodes: [node('it', tried.type, 0, tried.canvas), ...beside.map((other, i) => node(other.id, other.type, 200 * (i + 1), TYPES[other.type]!.data))],
        connections: beside.map(({ id, port, carries, own: [direction, declared, ownPort] }) => (direction === 'output'
            ? { sourceNodeId: 'it', sourcePortId: ownPort, targetNodeId: id, targetPortId: port, type: declared }
            : { sourceNodeId: id, sourcePortId: port, targetNodeId: 'it', targetPortId: ownPort, type: carries })),
    };
}

/** The names the last port vocabulary replaced (`engine/portVocabulary.ts`), by port id. */
const RETIRED: Record<string, string> = { 'audio-in': 'Audio In', 'audio-out': 'Audio Out', in: 'Input', out: 'Output' };

/**
 * The type in a song's graph: no ports and no settings of its own, wires by
 * port name, a track that plays it (or what plays through it), and a lane on
 * each of its parameters and on the number after the last.
 */
function inSong(tried: Case, retired = false): unknown {
    const beside = partners(tried);
    const nameOf = (type: string, port: string) => (retired && RETIRED[port]) || TYPES[type]!.ports.find((p) => p[2] === port)![3];
    const through = beside.find(({ own: [direction, carries] }) => direction === 'input' && carries !== 'control');
    return {
        version: '1.1.0', name: 'One type', nodes: [], connections: [],
        arrangement: {
            name: 'A song', schemaVersion: 2, tempoBpm: 120, ppq: 960, timeSignature: [4, 4],
            graph: {
                nodes: [{ ref: 'it', type: tried.type, ...(tried.song ? { data: tried.song } : {}) }, ...beside.map(({ id, type }) => ({ ref: id, type }))],
                connections: beside.map(({ id, type, port, own: [direction, , ownPort] }) => (direction === 'output'
                    ? { from: `it:${nameOf(tried.type, ownPort)}`, to: `${id}:${nameOf(type, port)}` }
                    : { from: `${id}:${nameOf(type, port)}`, to: `it:${nameOf(tried.type, ownPort)}` })),
            },
            sources: { riff: { id: 'riff', kind: 'midi', name: 'Riff', notes: [{ id: 'n', tick: 0, durTick: 480, pitch: 60, vel: 100 }], lengthTick: 3840 } },
            tracks: [{
                id: 't', name: 'Lead', ref: through?.id ?? 'it',
                clips: [{ id: 'c', sourceId: 'riff', startTick: 0, lengthTick: 3840 }],
                automation: Array.from({ length: tried.params + 1 }, (_, param) => ({ id: `lane${param}`, ref: 'it', param, points: [{ tick: 0, value: 0.25 }, { tick: 960, value: 1 }] })),
            }],
        },
    };
}

/** All of an import, a line for each thing. What a new field of either holds is not left out: it does not type-check here. */
function written({ patch, layout, song, groups, routes, blobs, report, ...none }: CoreImport): string {
    const { name, format, version, carried, groups: boxes, dropped, lost, added, folded, merged, song: tune, refused, beside, ...nothing } = report;
    ({ ...none, ...nothing }) satisfies Record<string, never>;
    const part = (title: string, lines: string[]) => (lines.length ? [`${title}:`, ...lines.map((line) => `  ${line}`)] : []);
    return [
        ...part('patch', patch),
        ...part('layout', layout),
        ...part('song', song),
        ...part('groups', groups),
        ...part('routes', routes),
        ...part('blobs', blobs.map((blob) => `${blob.hash} ${blob.name}`)),
        ...part('report', [
            `${name}, a ${format} of version ${version}: ${folded} folded, ${merged} merged${beside ? ', beside a patch' : ''}`,
            ...carried.map((c) => `carried ${c.old} (${c.type}) as ${c.id} (${c.kind})${c.group ? ` in ${c.group}` : ''}`),
            ...boxes.map((g) => `grouped ${g.old} as ${g.id} (${g.kind}) "${g.name}" of ${g.members}`),
            ...dropped.map((d) => `dropped ${d.old} (${d.type}) "${d.name}": ${d.why}`),
            ...lost.map((l) => `lost ${l.where}: ${l.what}`),
            ...added.map((a) => `added ${a.id} (${a.kind}): ${a.why}`),
            ...refused.map((r) => `refused ${r.line}: ${r.why}`),
            ...(tune ? [`song ${JSON.stringify(tune)}`] : []),
        ]),
    ].join('\n');
}

const HEAD = '===== ';
const SECTIONS = CASES.flatMap((tried) => [
    { title: `${tried.title}, on the canvas`, make: () => importOldProject(onCanvas(tried), KINDS) },
    { title: `${tried.title}, in a song`, make: () => importOldProject(inSong(tried), KINDS) },
]);

if (process.env.OJ_FREEZE === '1') {
    const parts: string[] = [];
    for (const { title, make } of SECTIONS) parts.push(`${HEAD}${title}\n${written(await make())}\n`);
    writeFileSync(FROZEN, parts.join('\n'));
}

const frozen = new Map(readFileSync(FROZEN, 'utf8').split(new RegExp(`^${HEAD}`, 'm')).slice(1).map((part) => {
    const end = part.indexOf('\n');
    return [part.slice(0, end), part.slice(end + 1).trimEnd()] as const;
}));

describe('every old type, imported', () => {
    it('is all 30, each frozen on the canvas and in a song', () => {
        expect(Object.keys(TYPES)).toHaveLength(30);
        expect([...frozen.keys()]).toEqual(SECTIONS.map((section) => section.title));
    });

    it.each(SECTIONS)('$title', async ({ title, make }) => {
        expect(written(await make())).toBe(frozen.get(title)!);
    });

    it.each(CASES)('$title, in a song that wires it by the names its ports had before', async (tried) => {
        expect(written(await importOldProject(inSong(tried, true), KINDS))).toBe(frozen.get(`${tried.title}, in a song`)!);
    });
});
