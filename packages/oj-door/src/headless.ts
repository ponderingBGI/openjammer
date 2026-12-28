/**
 * First-class headless / cloud mode for `openjammer-agent --patch <song.oj>`:
 * drives the real OpenJammer Rust engine (`oj serve <song.oj> --ws 127.0.0.1:0`)
 * directly via `CoreSession` with zero browser, GUI, or sound card required.
 *
 * Implements the same `Pages` tool-call interface (`call`, `letIn`, `isIn`,
 * `close`) used by both CLI one-shot commands (`cli.ts`) and the MCP server
 * (`server.ts`), sharing the exact same musical DSL (`music.ts`, `levels.ts`,
 * `patchText.ts`, `coreSong.ts`, `coreRender.ts`, `measure.ts`).
 */

import './storageShim';
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import { basename, dirname, extname, join, resolve } from 'node:path';
import type { CoreSession } from '../../../src/core/CoreSession';
import { renderName, renderSong, type RenderAsk, type RenderOutcome } from '../../../src/core/coreRender';
import {
    arrangementFromSong,
    instrumentLines,
    songFromArrangement,
    songHeader,
    songOps,
    trackPatchLines,
    whyNoTrack,
} from '../../../src/core/coreSong';
import { setSongNames, songId, songNames, type SongNames } from '../../../src/core/coreSongNotes';
import { coreTrackParams, laneTrouble } from '../../../src/core/coreAutomation';
import { isGroupKind } from '../../../src/core/coreGroups';
import { patchAfter } from '../../../src/core/joins';
import { effectOf } from '../../../src/core/passes';
import { emptyDoc, formatNumber, quoteText, songOpGroups, splitRef, unquoteText, type CoreDoc, type Kind, type KindPort } from '../../../src/core/protocol';
import { recordedOf } from '../../../src/core/recorded';
import { sendLines, sendsOf } from '../../../src/core/sends';
import type { CoreModel } from '../../../src/core/projection';
import { describeArrangement } from '../../../src/song/describe';
import { sectionNamed } from '../../../src/song/goTo';
import { heardOf, roundsOf } from '../../../src/song/rounds';
import { sectionSpans } from '../../../src/song/sections';
import { mapText, readMap, tidyMeters, tidyTempos } from '../../../src/song/tempoMap';
import {
    arrangementLengthTicks,
    barStart,
    barToTick,
    formatBarBeat,
    meterAt,
    tickToBarBeat,
    tickToSeconds,
    timebase,
} from '../../../src/song/time';
import type { Arrangement, ArrangementTrack } from '../../../src/song/types';
import { applyVerbs, type Verb } from '../../../src/song/verbs';
import { lineHelp } from '../../../src/ai/ask/lineHelp';
import { planAll, printLevels } from '../../../src/ai/ask/levels';
import { course, measured, mono, SILENT } from '../../../src/ai/ask/measure';
import {
    byWhen,
    isCalled,
    planMusic,
    printMusic,
    splitMusic,
    type MusicOp,
    type Players,
} from '../../../src/ai/ask/music';
import { firstNoOp, KINDS_LEGEND, printKinds, type PlannedEdit } from '../../../src/ai/ask/patchText';
import { barsAsked, barsOfSections } from '../../../src/ai/ask/sectionBars';
import { ASK_TOOLS, type AskTool } from '../../../src/ai/ask/toolbox';
import { runHeadlessFind, SampleIndex } from './headlessFind';
import { openHeadlessEngine, type HeadlessEngine } from './ojProcess';
import type { Answer } from './pages';
import { decodeWav } from './wav';

const MOST_TEXT = 24_000;
const KINDS_ROOM = 16_000;
const LONGEST_LISTEN_S = 300;
const EACH_S = 8;
const GAP_S = 0.5;
const MOST_EACH = 24;
const MOST_MARKS = 16;
const TAIL_S = 1.5;

const UNDO_RE = /^\s*undo[ \t]*(?:#.*)?(?:\n|$)/;

const EMPTY_SONG: Arrangement = {
    name: 'Untitled song',
    tempoBpm: 120,
    ppq: 960,
    timeSignature: [4, 4],
    graph: { nodes: [], connections: [] },
    tracks: [],
};

interface UndoStep {
    patchUndo: string[];
    songUndo: string[];
}

export interface HeadlessOptions {
    ojBin?: string;
    kindsDirs?: readonly string[];
    sampleDirs?: readonly string[];
    timeoutMs?: number;
    /** Optional pre-connected engine (used in tests). */
    engine?: HeadlessEngine;
}

/** Headless drop-in counterpart to `Pages`, backed directly by `oj serve` over WebSocket. */
export class HeadlessPages {
    readonly port = 0;
    onTools: (tools: AskTool[]) => void = () => {};

    readonly #patchPath: string;
    readonly #opts: HeadlessOptions;
    readonly #samples = new SampleIndex();
    #engine: HeadlessEngine | null = null;
    #ready: Promise<HeadlessEngine> | null = null;
    #names: SongNames = new Map();
    #arrangement: Arrangement | null = null;
    #loopEnabled = false;
    #undoStack: UndoStep[] = [];
    #mintSeq = 0;
    readonly #usedIds = new Set<string>();
    #songDirty = false;
    #needSongReload = false;
    #subscribedSession: CoreSession | null = null;
    #queue: Promise<void> = Promise.resolve();

    constructor(patchPath: string, opts: HeadlessOptions = {}) {
        this.#patchPath = resolve(patchPath);
        this.#opts = opts;
        if (opts.engine) {
            this.#engine = opts.engine;
        }
    }

    /** Record all IDs present in an arrangement (and raw song doc) so reopened sessions never collide with existing IDs. */
    #recordIds(arr: Arrangement | null, songDoc?: CoreDoc): void {
        const note = (id: string | undefined) => {
            if (!id) return;
            this.#usedIds.add(id);
            const m = /-(\d+)$/.exec(id);
            if (m) {
                const num = Number(m[1]);
                if (Number.isFinite(num) && num > this.#mintSeq) this.#mintSeq = num;
            }
        };
        if (songDoc) {
            for (const id of songDoc.nodes.keys()) note(id);
        }
        if (!arr) return;
        for (const id of Object.keys(arr.sources ?? {})) {
            note(id);
            const src = arr.sources?.[id];
            if (src?.kind === 'midi') {
                for (const n of src.notes) note(n.id);
            }
        }
        for (const t of arr.tracks) {
            note(t.id);
            for (const c of t.clips) note(c.id);
            for (const l of t.automation ?? []) note(l.id);
        }
        for (const loc of arr.locations ?? []) note(loc.id);
    }

    #mint(prefix: string): string {
        let candidate: string;
        do {
            candidate = `${prefix}-${++this.#mintSeq}`;
        } while (this.#usedIds.has(candidate));
        this.#usedIds.add(candidate);
        return candidate;
    }

    get patchPath(): string {
        return this.#patchPath;
    }

    get isIn(): boolean {
        return true;
    }

    get isThere(): boolean {
        return true;
    }

    async letIn(): Promise<Answer | null> {
        try {
            await this.#ensureConnected();
            return null;
        } catch (error) {
            return { ok: false, text: error instanceof Error ? error.message : String(error) };
        }
    }

    async close(): Promise<void> {
        const engine = this.#engine;
        this.#engine = null;
        this.#ready = null;
        if (engine) await engine.close();
    }

    async #ensureConnected(): Promise<HeadlessEngine> {
        if (this.#engine && this.#engine.session.status === 'live') return this.#engine;
        // If a previously live engine died/disconnected mid-session, drop stale handles so we respawn cleanly.
        if (this.#engine && this.#engine.session.status !== 'idle' && this.#engine.session.status !== 'connecting') {
            const dead = this.#engine;
            this.#engine = null;
            this.#ready = null;
            this.#subscribedSession = null;
            if (!this.#opts.engine) {
                await dead.close().catch(() => {});
            }
        }
        if (this.#ready) return this.#ready;
        this.#ready = (async () => {
            const engine = this.#engine ?? (await openHeadlessEngine(this.#patchPath, this.#opts));
            this.#engine = engine;
            const { session } = engine;
            if (session.status !== 'live') await session.connect();
            if (this.#subscribedSession !== session) {
                this.#subscribedSession = session;
                session.on('song', (_op, _line, echoOfEdit) => {
                    if (!echoOfEdit) this.#songDirty = true;
                });
                session.on('op', (_op, _line, echoOfEdit) => {
                    if (!echoOfEdit) this.#songDirty = true;
                });
                session.on('status', (s) => {
                    if (s === 'live') {
                        this.#songDirty = true;
                        this.#needSongReload = true;
                    }
                });
            }
            await session.loadSong();
            for (const node of session.patch.nodes.values()) {
                if (isGroupKind(session.kinds.get(node.kind)) && !session.insides.has(node.kind)) {
                    await session.readInside(node.kind);
                }
            }
            this.#syncArrangement(session);
            this.#songDirty = false;
            this.#needSongReload = false;
            return engine;
        })();
        try {
            return await this.#ready;
        } catch (err) {
            this.#ready = null;
            throw err;
        }
    }

    #model(session: CoreSession): CoreModel {
        return {
            kinds: session.kinds,
            patch: session.patch,
            layout: session.layout,
            song: session.song,
        } as unknown as CoreModel;
    }

    #transportTiming(session: CoreSession, ppq: number): {
        tempoBpm: number;
        timeSignature: [number, number];
        tempos?: Arrangement['tempos'];
        meters?: Arrangement['meters'];
    } {
        const tempoNode = [...session.patch.nodes.values()].find((n) => n.kind === 'ctl.transport');
        const bpm = Number(tempoNode?.sets.get('bpm') ?? 120);
        const perBar = Number(tempoNode?.sets.get('per_bar') ?? 4);
        const unit = Number(tempoNode?.sets.get('unit') ?? 4);
        const rawMap = tempoNode?.sets.get('map');
        const parsedMap = rawMap ? readMap(unquoteText(rawMap), ppq) : null;
        const firstMeter = parsedMap?.meters[0];
        const timeSignature: [number, number] = firstMeter
            ? [firstMeter.beats, firstMeter.unit]
            : [
                  Number.isFinite(perBar) && perBar > 0 ? Math.round(perBar) : 4,
                  Number.isFinite(unit) && unit > 0 ? Math.round(unit) : 4,
              ];
        const tempos = parsedMap ? tidyTempos(parsedMap.tempos) : undefined;
        const meters = parsedMap ? tidyMeters(parsedMap.meters, ppq) : undefined;
        return {
            tempoBpm: parsedMap?.tempos[0]?.bpm ?? (Number.isFinite(bpm) && bpm > 0 ? bpm : 120),
            timeSignature,
            ...(tempos ? { tempos } : {}),
            ...(meters ? { meters } : {}),
        };
    }

    #syncTransportFromPatch(session: CoreSession): void {
        if (session.song.nodes.size > 0) {
            this.#syncArrangement(session);
            return;
        }
        if (!this.#arrangement) return;
        const ppq = this.#arrangement.ppq || 960;
        const { tempoBpm, timeSignature, tempos, meters } = this.#transportTiming(session, ppq);
        const { tempos: _t, meters: _m, ...rest } = this.#arrangement;
        this.#arrangement = {
            ...rest,
            tempoBpm,
            timeSignature,
            ...(tempos ? { tempos } : {}),
            ...(meters ? { meters } : {}),
        };
    }

    #syncArrangement(session: CoreSession): Arrangement | null {
        const songDoc = session.song;
        if (!songDoc.nodes.size) {
            this.#arrangement = null;
            return null;
        }
        const songHeaderNode = [...songDoc.nodes.values()].find((n) => n.kind === 'song');
        const ppqRaw = Number(songHeaderNode?.sets.get('ppq') ?? 960);
        const ppq = Number.isFinite(ppqRaw) && ppqRaw > 0 ? ppqRaw : 960;
        const timing = this.#transportTiming(session, ppq);
        const names = songNames(songDoc.nodes.keys(), this.#names);
        const arr = arrangementFromSong(
            songDoc,
            {
                ...timing,
                patch: session.patch,
            },
            names,
        );
        this.#names = names;
        setSongNames(names);
        this.#recordIds(arr, songDoc);
        this.#arrangement = arr;
        return arr;
    }

    async call(tool: string, args: Record<string, unknown>): Promise<Answer> {
        if (tool === 'open') {
            try {
                await this.#ensureConnected();
                return { ok: true, text: `Headless Openjammer is open on ${this.#patchPath}.` };
            } catch (error) {
                return { ok: false, text: error instanceof Error ? error.message : String(error) };
            }
        }
        if (!ASK_TOOLS.some((t) => t.name === tool)) {
            return { ok: false, text: `There is no tool ${tool}.` };
        }
        const exec = async (): Promise<Answer> => {
            let engine: HeadlessEngine;
            try {
                engine = await this.#ensureConnected();
            } catch (error) {
                return { ok: false, text: error instanceof Error ? error.message : String(error) };
            }
            try {
                const answer = await this.#run(engine.session, tool, args);
                return answer.text.length > MOST_TEXT
                    ? { ...answer, text: `${answer.text.slice(0, MOST_TEXT)}\n(the rest is left out: ask for less)` }
                    : answer;
            } catch (error) {
                return { ok: false, text: `${tool}: ${error instanceof Error ? error.message : String(error)}` };
            }
        };
        const run = this.#queue.then(exec, exec);
        this.#queue = run.then(() => undefined, () => undefined);
        return run;
    }

    async #run(session: CoreSession, tool: string, args: Record<string, unknown>): Promise<Answer> {
        if (this.#needSongReload) {
            await session.loadSong();
            this.#needSongReload = false;
        }
        if (this.#songDirty) {
            this.#syncArrangement(session);
            this.#songDirty = false;
        }
        switch (tool) {
            case 'look':
                return this.#look(session, String(args.what ?? ''), typeof args.of === 'string' ? args.of.trim() : '');
            case 'edit':
                return this.#edit(session, typeof args.lines === 'string' ? args.lines : '');
            case 'listen':
                return this.#listen(session, args);
            case 'export_song':
                return this.#exportSong(session, args);
            case 'read_song':
                return this.#readSong(args);
            case 'edit_song':
                return this.#editSong(session, args);
            case 'transport':
                return this.#transport(session, args);
            case 'addons':
                return this.#addons(session, args);
            case 'find':
                return this.#find(session, args);
            case 'devices':
                return { ok: true, text: 'Running headless on the offline clock (no audio/MIDI devices).' };
            case 'settings':
            case 'write_node':
                return { ok: false, text: `${tool} requires the desktop/browser Openjammer UI and is not available in headless --patch mode.` };
            default:
                return { ok: false, text: `There is no tool ${tool}.` };
        }
    }

    // ---- look ----------------------------------------------------------------

    #look(session: CoreSession, what: string, of: string): Answer {
        const model = this.#model(session);
        const kindOf = (id: string) => session.patch.nodes.get(id)?.kind;
        switch (what) {
            case 'patch': {
                const pageMatch = /^summary(?:\s+(?:page\s+)?(\d+))?$/i.exec(of);
                if (pageMatch || (!of && session.patch.nodes.size > 60)) {
                    const page = pageMatch?.[1] ? Math.max(1, Number(pageMatch[1])) : 1;
                    return { ok: true, text: summarizeHeadlessPatch(session, this.#arrangement, page) };
                }
                const levels = printLevels(model, session.insides);
                const music = this.#arrangement?.tracks.length
                    ? printMusic(this.#arrangement, this.#loopEnabled, kindOf, sendsOf(session.patch))
                    : '';
                const text = [levels, music].filter(Boolean).join('\n') || 'The canvas is empty.';
                if (of) return { ok: true, text: filterLines(text, of) };
                return { ok: true, text };
            }
            case 'song': {
                const arr = this.#arrangement;
                if (!arr?.tracks.length) return { ok: true, text: 'There is no music on the timeline yet.' };
                const pageMatch = /^summary(?:\s+(?:page\s+)?(\d+))?$/i.exec(of);
                if (pageMatch || (!of && arr.tracks.length > 32)) {
                    const page = pageMatch?.[1] ? Math.max(1, Number(pageMatch[1])) : 1;
                    return { ok: true, text: summarizeHeadlessSong(arr, session, page) };
                }
                if (of) {
                    const byTrack = filterArrangementByTrackQuery(arr, of);
                    if (byTrack) {
                        const bars = byTrack.rest ? barsAsked(byTrack.rest, barsOfSections(arr)) : undefined;
                        if (typeof bars === 'string') return { ok: false, text: `look: ${bars}` };
                        return { ok: true, text: printMusic(byTrack.filtered, this.#loopEnabled, kindOf, sendsOf(session.patch), bars) };
                    }
                }
                const bars = of ? barsAsked(of, barsOfSections(arr)) : undefined;
                if (typeof bars === 'string') return { ok: false, text: `look: ${bars}` };
                return { ok: true, text: printMusic(arr, this.#loopEnabled, kindOf, sendsOf(session.patch), bars) };
            }
            case 'lines': {
                const help = lineHelp(of);
                return 'refused' in help ? { ok: false, text: `look: ${help.refused}` } : { ok: true, text: help.text };
            }
            case 'kinds': {
                const words = of.toLowerCase().split(/\s+/).filter(Boolean);
                if (!words.length) return { ok: true, text: `${KINDS_LEGEND}\n\n${printKinds(session.kinds)}` };
                const all = printKinds(session.kinds, true).split('\n');
                const exact = all.filter((line) => words.includes(line.slice(0, line.indexOf(' ')).toLowerCase()));
                const found = exact.length ? exact : all.filter((line) => words.some((word) => line.toLowerCase().includes(word)));
                if (!found.length) return { ok: true, text: `No kind has ${of} in it.` };
                let room = KINDS_ROOM;
                const fits = found.filter((line, i) => (room -= line.length) >= 0 || i === 0);
                const rest = found.filter((line) => !fits.includes(line)).map((line) => line.slice(0, line.indexOf(' ')));
                return {
                    ok: true,
                    text: [
                        KINDS_LEGEND,
                        '',
                        ...fits,
                        ...(rest.length ? [`And, too many to print here, \`look\` at one by its whole name: ${rest.join(', ')}`] : []),
                    ].join('\n'),
                };
            }
            case 'node': {
                const node = session.patch.nodes.get(of);
                if (!node) return { ok: false, text: `There is no node ${of || '(pass of="<node id>")'}.` };
                const kind = session.kinds.get(node.kind);
                const inWires = [...session.patch.wires].filter(([to]) => splitRef(to)[0] === of).map(([to, from]) => `wire ${from} -> ${to}`);
                const outWires = [...session.patch.wires].filter(([, from]) => splitRef(from)[0] === of).map(([to, from]) => `wire ${from} -> ${to}`);
                const sets = [...node.sets].map(([k, v]) => `${k}=${v}`).join(' ');
                return {
                    ok: true,
                    text: [
                        `node ${of} ${node.kind}${sets ? ` ${sets}` : ''}`,
                        kind ? `inputs: ${kind.in.map((p) => p.name).join(', ') || 'none'}; outputs: ${kind.out.map((p) => p.name).join(', ') || 'none'}` : '',
                        ...inWires,
                        ...outWires,
                    ]
                        .filter(Boolean)
                        .join('\n'),
                };
            }
            case 'sound': {
                const tracks = this.#arrangement?.tracks.length ?? 0;
                const endTicks = this.#arrangement ? arrangementLengthTicks(this.#arrangement) : 0;
                const dur = this.#arrangement && endTicks ? tickToSeconds(this.#arrangement, endTicks).toFixed(1) : '0.0';
                return {
                    ok: true,
                    text: `Headless engine live on ${this.#patchPath}: ${session.patch.nodes.size} nodes, ${session.patch.wires.size} wires, ${tracks} tracks (${dur} s), ${session.kinds.size} kinds loaded, ${this.#undoStack.length} undo step(s).`,
                };
            }
            case 'mix':
                return { ok: false, text: 'look mix needs live playback; in headless mode use `listen` (with `each=true` or `only=<track>`) to measure levels offline.' };
            default:
                return { ok: false, text: 'look: what is patch, song, lines, kinds, node, mix or sound.' };
        }
    }

    // ---- edit ----------------------------------------------------------------

    async #edit(session: CoreSession, lines: string): Promise<Answer> {
        if (UNDO_RE.test(lines)) {
            const back = await this.#undo(session);
            if (!back.ok) return back;
            const rest = lines.replace(UNDO_RE, '');
            if (!rest.trim()) return back;
            const next = await this.#applyCombinedEdit(session, rest);
            return next.ok ? next : { ok: false, text: `Your last change is taken back, so leave out that line. The rest: ${next.text}` };
        }
        if (/^\s*undo\s*(#.*)?$/m.test(lines)) {
            return { ok: false, text: 'Nothing was changed: `undo` is the first line of an edit, and what comes after it is written anew.' };
        }
        return this.#applyCombinedEdit(session, lines);
    }

    async #undo(session: CoreSession): Promise<Answer> {
        const step = this.#undoStack.pop();
        if (!step) return { ok: false, text: 'Nothing to undo in this session.' };
        if (step.songUndo.length) {
            const rawOps = step.songUndo.map((line) => line.replace(/^song\s+/, ''));
            const res = await session.songAtOnce(songOpGroups(rawOps), () => {});
            if (!res.ok) return { ok: false, text: `Undo song failed: ${res.reasons.join('; ')}` };
        }
        if (step.patchUndo.length) {
            const res = await session.edit(step.patchUndo, undefined, { together: true });
            if (!res.ok) return { ok: false, text: `Undo patch failed: ${res.reasons.join('; ')}` };
        }
        this.#syncArrangement(session);
        return { ok: true, text: 'Undone.' };
    }

    async #applyCombinedEdit(session: CoreSession, lines: string): Promise<Answer> {
        const music = splitMusic(lines, this.#arrangement, () => undefined, session.kinds);
        if ('refused' in music) return { ok: false, text: `Nothing was changed: ${music.refused}` };

        const { now, late, wired: taken, made } = afterTracks(music.rest, music.ops, session.patch);
        const wrong = firstNoOp(late);
        if (wrong !== undefined) return { ok: false, text: `Nothing was changed: this is not an op: ${wrong}` };
        const twice = music.ops.find((op) => op.op === 'automate' && op.points.length && taken.has(`${op.node}.${op.port}`));
        if (twice?.op === 'automate') {
            return { ok: false, text: `Nothing was changed: ${twice.node}.${twice.port} has a wire in this edit, which wins over the timeline: leave out one of the two` };
        }

        const stepUndo: UndoStep = { patchUndo: [], songUndo: [] };
        let renamed = new Map<string, string>();
        const notes: string[] = [];

        // 1. Plan & validate patch lines first (and validate music against planned `after` patch before mutating!).
        let plannedPatch: PlannedEdit | null = null;
        if (now.trim() || !music.ops.length) {
            const model = this.#model(session);
            const plan = planAll(model, session.insides, new Set(session.patch.nodes.keys()), now, () => ({ placeOf: () => undefined }));
            if ('refused' in plan) return { ok: false, text: `Nothing was changed: ${plan.refused}` };
            plannedPatch = plan;
            renamed = plan.renamed;

            if (music.ops.length) {
                const checkOps = renameNodes(music.ops, renamed);
                const kinds = new Map([...model.kinds, ...[...(plan.groups ?? [])].map(([id, { kind }]) => [id, kind] as const)]);
                const why = this.#validateMusic(checkOps, plan.after, kinds);
                if (why) return { ok: false, text: `Nothing was changed: ${why}` };
            }

            if (plan.lines.length) {
                const res = await session.edit(plan.lines, undefined, { together: true });
                if (!res.ok) return { ok: false, text: `Nothing was changed: ${res.reasons.join('; ') || 'the engine refused it'}` };
                stepUndo.patchUndo.unshift(...res.undo);
                this.#syncTransportFromPatch(session);
            }
            if (renamed.size) {
                notes.push(`Names that were taken: ${[...renamed].map(([a, g]) => `${a} -> ${g}`).join(', ')}.`);
            }
            for (const { from, to } of plan.gaveWay) {
                notes.push(`${from} no longer goes straight to ${to}, only through what you put there. To hear it as it is too: wire ${from} -> ${to}.`);
            }
            const silent = unheardWarning(session, plan);
            if (silent) notes.push(silent.trim());
        }

        const rollback = async () => {
            const remaining: UndoStep = { patchUndo: [], songUndo: [] };
            if (stepUndo.songUndo.length) {
                const rawSongUndo = stepUndo.songUndo.map((l) => (l.startsWith('song ') ? l.slice(5) : l));
                const sRes = await session.songAtOnce(songOpGroups(rawSongUndo), () => {});
                if (!sRes.ok) remaining.songUndo.push(...stepUndo.songUndo);
            }
            if (stepUndo.patchUndo.length) {
                const pRes = await session.edit(stepUndo.patchUndo, undefined, { together: true });
                if (!pRes.ok) remaining.patchUndo.push(...stepUndo.patchUndo);
            }
            if (remaining.songUndo.length || remaining.patchUndo.length) {
                this.#undoStack.push(remaining);
            }
            this.#syncArrangement(session);
        };

        // 2. Apply music ops on the updated patch.
        const trackMap = new Map<string, string>();
        if (music.ops.length) {
            const flatOps = byWhen(renameNodes(music.ops, renamed)).flatMap(({ ops }) => ops);
            const written = await this.#writeMusic(session, flatOps, stepUndo);
            if (!written.ok) {
                await rollback();
                return { ok: false, text: written.text };
            }
            if (written.text) notes.push(written.text);
            for (const [k, v] of written.tracks) trackMap.set(k, v);
        }

        // 3. Apply late wires referencing tracks created in step 2.
        if (late.trim()) {
            const allRenamed = new Map([...renamed, ...[...trackMap].filter(([asked]) => made.has(asked))]);
            const lateText = renameLineIds(late, allRenamed);
            const latePlan = planAll(this.#model(session), session.insides, new Set(session.patch.nodes.keys()), lateText, () => ({ placeOf: () => undefined }));
            if ('refused' in latePlan) {
                if (stepUndo.patchUndo.length || stepUndo.songUndo.length) this.#undoStack.push(stepUndo);
                return { ok: false, text: `All but the wires from the new track is in. ${latePlan.refused}` };
            }
            if (latePlan.lines.length) {
                const res = await session.edit(latePlan.lines, undefined, { together: true });
                if (!res.ok) {
                    if (stepUndo.patchUndo.length || stepUndo.songUndo.length) this.#undoStack.push(stepUndo);
                    return { ok: false, text: `All but the wires from the new track is in. ${res.reasons.join('; ')}` };
                }
                stepUndo.patchUndo.unshift(...res.undo);
            }
        }

        if (stepUndo.patchUndo.length || stepUndo.songUndo.length) {
            this.#undoStack.push(stepUndo);
        } else if (plannedPatch && !plannedPatch.lines.length && !music.ops.length) {
            return { ok: true, text: 'It is so already.' };
        }

        return { ok: true, text: ['Done.', ...notes].filter(Boolean).join(' ') };
    }

    #playersFor(patch: CoreDoc, kinds: ReadonlyMap<string, Kind>): Players {
        return {
            kindOf: (node) => patch.nodes.get(node)?.kind,
            reach: (node) => {
                const at = patch.nodes.get(node);
                const known = recordedOf(at?.kind);
                if (!at || !known || patch.wires.has(`${node}.transpose`)) return undefined;
                const by = Number(at.sets.get('transpose') ?? 0);
                return { name: known.name.toLowerCase(), low: Math.max(0, known.keys[0] - by), high: Math.min(127, known.keys[1] - by) };
            },
            whyNot: (node) => whyNoTrack(patch, node, kinds),
            instruments: () => [...patch.nodes.keys()].filter((node) => !whyNoTrack(patch, node, kinds)),
            taken: (id) => patch.nodes.has(id),
            whyNoLane: (node, port, values) => whyNoLane(patch, kinds, node, port, values),
            shared: (kind, sets) => sharedVoice(kinds, kind, sets),
            reaches: (track, node) => track.ref === node || coreTrackParams(patch, kinds, track).some(({ ref }) => ref.startsWith(`${node}.`)),
        };
    }

    #validateMusic(ops: readonly MusicOp[], after: CoreDoc, kinds: ReadonlyMap<string, Kind>): string | null {
        let n = this.#mintSeq;
        const base = this.#arrangement ?? EMPTY_SONG;
        const flat = byWhen(ops).flatMap(({ ops: some }) => some);
        const plan = planMusic(base, flat, this.#playersFor(after, kinds), (prefix) => {
            let candidate: string;
            do {
                candidate = `${prefix}-check-${++n}`;
            } while (this.#usedIds.has(candidate));
            return candidate;
        });
        return 'refused' in plan ? plan.refused : null;
    }

    async #provisionTracks(
        session: CoreSession,
        after: Arrangement,
        names: SongNames,
        stepUndo: UndoStep,
    ): Promise<string | null> {
        const { lines: trackLines, tracks: madeTracks } = trackPatchLines(after, session.patch, new Set(), names, session.kinds);
        const voiced = after.tracks.flatMap((track) => {
            const node = songId(track.id ?? track.ref, names);
            if (!track.voice || !madeTracks.includes(node)) return [];
            return [{
                node,
                name: track.name ?? '',
                voice: track.voice,
                ...(track.shared ? { hears: (track.hears ?? []).map((id) => songId(id, names)) } : {}),
            }];
        });
        const allTrackLines = voiced.length
            ? [...trackLines, ...instrumentLines(patchAfter(session.patch, trackLines), session.layout, voiced, session.kinds)]
            : trackLines;
        if (!allTrackLines.length) return null;
        const res = await session.edit(allTrackLines, undefined, { together: true });
        if (!res.ok) return `Engine refused track setup: ${res.reasons.join('; ')}`;
        stepUndo.patchUndo.unshift(...res.undo);
        return null;
    }

    async #syncTransportToPatch(
        session: CoreSession,
        base: Arrangement,
        after: Arrangement,
        stepUndo: UndoStep,
    ): Promise<void> {
        const transportEntry = [...session.patch.nodes].find(([, n]) => n.kind === 'ctl.transport');
        if (!transportEntry) return;
        const [transport, tNode] = transportEntry;
        const tLines: string[] = [];
        const [perBar, unit] = after.timeSignature ?? [4, 4];
        const [basePerBar, baseUnit] = base.timeSignature ?? [4, 4];
        if (after.tempoBpm !== base.tempoBpm || tNode.sets.get('bpm') !== formatNumber(after.tempoBpm)) {
            tLines.push(`set ${transport}.bpm ${formatNumber(after.tempoBpm)}`);
        }
        if (perBar !== basePerBar || (tNode.sets.has('per_bar') && Number(tNode.sets.get('per_bar')) !== perBar) || perBar !== 4) {
            tLines.push(`set ${transport}.per_bar ${Math.round(perBar)}`);
        }
        if (unit !== baseUnit || (tNode.sets.has('unit') && Number(tNode.sets.get('unit')) !== unit) || unit !== 4) {
            tLines.push(`set ${transport}.unit ${Math.round(unit)}`);
        }
        const nextMap = after.tempos?.length || after.meters?.length ? mapText(after) : '';
        const curMap = tNode.sets.has('map') ? unquoteText(tNode.sets.get('map')!) : '';
        if (nextMap !== curMap) {
            tLines.push(nextMap ? `set ${transport}.map ${quoteText(nextMap)}` : `unset ${transport}.map`);
        }
        if (tLines.length) {
            const res = await session.edit(tLines, undefined, { together: true });
            if (res.ok) stepUndo.patchUndo.unshift(...res.undo);
        }
    }

    async #writeMusic(
        session: CoreSession,
        ops: readonly MusicOp[],
        stepUndo: UndoStep,
    ): Promise<{ ok: boolean; text: string; tracks: Map<string, string> }> {
        const base = this.#arrangement ?? {
            ...EMPTY_SONG,
            name: basename(this.#patchPath, extname(this.#patchPath)),
        };
        const plan = planMusic(base, ops, this.#playersFor(session.patch, session.kinds), (prefix) => this.#mint(prefix));
        if ('refused' in plan) return { ok: false, text: `Nothing was changed: ${plan.refused}`, tracks: new Map() };

        const after = plan.after;
        const names = session.song.nodes.size ? songNames(session.song.nodes.keys(), this.#names) : this.#names;

        // 1. Add timeline.track nodes, audio strips, and voiced instruments/shared effects for any new tracks.
        const trackErr = await this.#provisionTracks(session, after, names, stepUndo);
        if (trackErr) return { ok: false, text: trackErr, tracks: new Map() };

        // 2. Wire any shared-effect sends (`share room audio.reverb <- lead=0.25 pad=0.3`), plus sends needed for `plan.moves`.
        const allSends = [
            ...plan.sends,
            ...plan.moves.flatMap(({ from, to, line }) =>
                line.points.length
                    ? [{ from, to, amount: Math.max(...line.points.map(({ value }) => value), 0.01), first: true }]
                    : [],
            ),
        ];
        if (allSends.length) {
            const taken = new Set(session.patch.nodes.keys());
            const free = (baseId: string, p: CoreDoc) => {
                let id = baseId;
                for (let n = 2; taken.has(id) || p.nodes.has(id); n++) id = `${baseId}${n}`;
                taken.add(id);
                return id;
            };
            const sLines: string[] = [];
            let currentPatch = session.patch;
            for (const item of allSends) {
                if ('first' in item && sendsOf(currentPatch).get(item.to)?.has(item.from)) continue;
                const one = sendLines({ patch: currentPatch, kinds: session.kinds }, item.from, item.to, item.amount, free);
                if (one.length) {
                    sLines.push(...one);
                    currentPatch = patchAfter(currentPatch, one, session.kinds);
                }
            }
            if (sLines.length) {
                const res = await session.edit(sLines, undefined, { together: true });
                if (!res.ok) return { ok: false, text: `Engine refused sends: ${res.reasons.join('; ')}`, tracks: new Map() };
                stepUndo.patchUndo.unshift(...res.undo);
            }
        }

        // 3. Diff song document and send song ops atomically to `oj serve`.
        const header = songHeader(session.song);
        const nextDoc = songFromArrangement(after, names, header);
        const diff = songOps(session.song, nextDoc);
        if (diff.length) {
            const res = await session.songAtOnce(songOpGroups(diff), () => {});
            if (!res.ok) return { ok: false, text: `Engine refused song ops: ${res.reasons.join('; ')}`, tracks: new Map() };
            stepUndo.songUndo.unshift(...res.undo);
        }

        // 4. Sync tempo, meter (per_bar/unit), and multi-point tempo/meter map onto ctl.transport.
        await this.#syncTransportToPatch(session, base, after, stepUndo);

        if (plan.loop !== undefined) this.#loopEnabled = plan.loop;
        this.#names = names;
        setSongNames(names);
        this.#recordIds(after, session.song);
        this.#arrangement = after;

        // 5. Apply shared-send automation lanes (`automate room.lead 1=0.1 2=0.6`) onto the resolved send nodes.
        if (plan.moves.length) {
            const there = sendsOf(session.patch);
            const moveOps = plan.moves.flatMap(({ from, to, line }) =>
                (there.get(to)?.get(from) ?? []).map(({ node }) => ({ ...line, node, port: 'amount' })),
            );
            if (moveOps.length) {
                const moved = await this.#writeMusic(session, moveOps, stepUndo);
                if (!moved.ok) return moved;
                const combined = [plan.said.join(' '), moved.text].filter(Boolean).join(' ');
                return { ok: true, text: combined, tracks: plan.tracks };
            }
        }

        return { ok: true, text: plan.said.join(' '), tracks: plan.tracks };
    }

    // ---- listen (offline render + WAV decode + audio diagnostics) ------------

    async #listen(session: CoreSession, args: Record<string, unknown>): Promise<Answer> {
        const song = this.#arrangement;
        const end = song ? arrangementLengthTicks(song) : 0;
        if (!song || !end) {
            return { ok: false, text: 'listen: there is no music on the timeline yet.' };
        }
        const word = (key: string) => (args[key] === undefined || args[key] === '' ? undefined : String(args[key]));
        const [first, last] = [word('from'), word('to')];
        const start = first === undefined && last === undefined ? { from: 0, to: end } : placeInSong(song, (first ?? last)!);
        const stop = last === undefined ? start : placeInSong(song, last);
        if (!start || !stop) {
            return { ok: false, text: `listen: there is no ${String(!start ? (first ?? last) : last)}: a place is a bar (5), a beat (5.3) or a section name.` };
        }
        const from = start.from;
        const to = Math.min(end, stop.to > from ? stop.to : end);
        const tb = timebase(song);
        if (from >= end) return { ok: false, text: `listen: the song is over at ${formatBarBeat(tb, end)}.` };

        const names = (Array.isArray(args.only) ? args.only.map(String) : (word('only') ?? '').split(',')).map((n) => n.trim()).filter(Boolean);
        const there = song.tracks.filter(({ aside }) => !aside);
        const only: ArrangementTrack[] = [];
        for (const name of names) {
            const track = song.tracks.find((one) => isCalled(one, name))
                ?? there.find((one) => (one.name ?? one.ref).toLowerCase() === name.toLowerCase())
                ?? there.find(({ ref }) => ref === name);
            if (!track) {
                const shown = there.slice(0, 12).map((t) => t.name ?? t.ref);
                const more = there.length > shown.length ? `, and ${there.length - shown.length} more` : '';
                return { ok: false, text: `listen: there is no track ${name}: they are ${shown.join(', ')}${more}.` };
            }
            only.push(track);
        }

        if (args.each === true) {
            return this.#listenEach(session, song, only.length ? only : there, { from, to }, first !== undefined || last !== undefined);
        }

        const takes = (tick: number) => tickToSeconds(song, tick) - tickToSeconds(song, from);
        let until = to;
        while (takes(until) > LONGEST_LISTEN_S && barStart(tb, until - 1) > from) until = barStart(tb, until - 1);

        const rendered = await this.#renderWav(session, song, from, until, until === end ? TAIL_S : 0, only.length ? only : undefined);
        if ('error' in rendered) return { ok: false, text: `listen: ${rendered.error}` };

        const { sides, rate, notes, savedTo } = rendered;
        const how = measured(sides, rate);
        const what = only.length ? `Only ${only.map((t) => t.name ?? t.ref).join(' and ')}, without the master` : until - from === end ? 'The whole song' : 'The song';
        const { said, starts, every } = songClock(song, from, until);
        const plays = (only.length ? only : there).filter((track) => trackPlaysIn(song, track, from, until) > 0);
        const listed = plays.slice(0, 24).map((t) => t.name ?? t.ref);
        const more = plays.length > listed.length ? `, and ${plays.length - listed.length} more` : '';
        const told = notes.filter((note) => !note.startsWith('audio.in hears silence'));
        const summary = [
            `${what} from ${formatBarBeat(tb, from)} to ${formatBarBeat(tb, until)}, ${takes(until).toFixed(1)} s: ${how}.`,
            ...(how === SILENT ? [] : [said, ...(starts.length > 1 ? [`How loud ${every > 1 ? `each ${every} bars are` : 'each bar is'}, in dB: ${course(sides, rate, starts)}.`] : [])]),
            ...(only.length ? [] : [`In it: ${listed.join(', ') || 'no track'}${more}.`]),
            ...(savedTo ? [`Saved audio: ${savedTo}`] : []),
            ...(until < to ? [`There is more, up to ${formatBarBeat(tb, to)}: listen to that by its bars.`] : []),
            ...(told.length ? [`The engine said: ${told.join(' ')}`] : []),
        ].join('\n');
        return { ok: true, text: summary };
    }

    async #listenEach(
        session: CoreSession,
        song: Arrangement,
        tracks: readonly ArrangementTrack[],
        part: { from: number; to: number },
        given: boolean,
    ): Promise<Answer> {
        const tb = timebase(song);
        const playing = tracks.filter((track) => trackPlaysIn(song, track, part.from, part.to) > 0);
        if (!playing.length) return { ok: false, text: 'listen: none of these plays there.' };
        const some = playing.slice(0, MOST_EACH);
        const lines: string[] = [];
        for (const track of some) {
            const span = given && tickToSeconds(song, part.to) - tickToSeconds(song, part.from) <= 2 * EACH_S
                ? part
                : busiestWindow(song, track, part.from, part.to);
            const got = await this.#renderWav(session, song, span.from, span.to, GAP_S, [track]);
            if ('error' in got) return { ok: false, text: `listen: ${got.error}` };
            const how = measured(got.sides, got.rate);
            const bars = `${formatBarBeat(tb, span.from)} to ${formatBarBeat(tb, span.to)}`;
            const voice = session.patch.nodes.get(track.ref)?.kind;
            lines.push(
                `${track.name ?? track.ref}${voice && voice !== 'timeline.track' ? ` (${voice})` : ''}, ${bars}: ${how === SILENT ? 'silent, though it has notes there: its sound reaches no audio.out, or is turned off' : how}`,
            );
        }
        const quiet = tracks.length - playing.length;
        const rest = [
            ...(playing.length > some.length ? [`${playing.length - some.length} more are left out: name them in \`only\`.`] : []),
            ...(quiet ? [`${quiet} play nothing there.`] : []),
        ];
        return {
            ok: true,
            text: ['Each by itself, as loud as it is in the song and without the master:', ...lines, ...rest].join('\n'),
        };
    }

    async #renderWav(
        session: CoreSession,
        song: Arrangement,
        from: number,
        to: number,
        tail: number,
        only?: readonly ArrangementTrack[],
    ): Promise<{ sides: Float32Array[]; rate: number; notes: string[]; savedTo?: string } | { error: string }> {
        const begins = tickToSeconds(song, from);
        const ask: RenderAsk = {
            length: 'song',
            from: begins,
            until: to / timebase(song).ppq,
            tail,
            rate: 48_000,
            bits: '16',
            format: 'wav',
            name: 'listen',
            ...(only ? { only: only.map((t) => t.id ?? t.ref) } : {}),
        };
        const outcome: RenderOutcome = await renderSong(session, ask);
        if (outcome.status !== 'rendered') {
            const why = ('why' in outcome && outcome.why) || ('reasons' in outcome && outcome.reasons?.join('; ')) || 'render stopped.';
            return { error: why };
        }
        const rawPath = outcome.rendered.path;
        const bytes = readFileSync(rawPath);
        const decoded = decodeWav(bytes);
        let savedTo: string | undefined;
        if (process.env.OPENJAMMER_LISTEN_OUT) {
            mkdirSync(process.env.OPENJAMMER_LISTEN_OUT, { recursive: true });
            const dest = join(process.env.OPENJAMMER_LISTEN_OUT, `listen-${Date.now()}.wav`);
            copyFileSync(rawPath, dest);
            savedTo = dest;
        }
        return { sides: decoded.channels.slice(0, 2), rate: decoded.rate, notes: outcome.notes, savedTo };
    }

    // ---- export_song ---------------------------------------------------------

    async #exportSong(session: CoreSession, args: Record<string, unknown>): Promise<Answer> {
        const song = this.#arrangement;
        const end = song ? arrangementLengthTicks(song) : 0;
        if (!song || !end) return { ok: false, text: 'export_song: there is no music on the timeline yet.' };
        const format = args.format === 'flac' ? 'flac' : 'wav';
        const rawBits = args.bitDepth ?? args.bits;
        const bitsStr = rawBits !== undefined ? String(rawBits) : '';
        const bits = bitsStr === '16' || bitsStr === '24' || bitsStr === '32f' ? bitsStr : '24';
        const rawRate = Number(args.sampleRate ?? args.rate);
        const rate = Number.isFinite(rawRate) && rawRate >= 44_100 && rawRate <= 96_000 ? Math.round(rawRate) : 48_000;
        const stem = renderName(typeof args.name === 'string' && args.name.trim() ? args.name : basename(this.#patchPath, extname(this.#patchPath)));
        const outcome = await renderSong(session, { length: 'song', tail: 'auto', rate, bits, format, name: stem });
        if (outcome.status !== 'rendered') {
            const why = ('why' in outcome && outcome.why) || ('reasons' in outcome && outcome.reasons?.join('; ')) || 'export failed.';
            return { ok: false, text: `export_song: ${why}` };
        }
        const dest = join(dirname(this.#patchPath), `${stem}.${format}`);
        if (resolve(outcome.rendered.path) !== resolve(dest)) {
            copyFileSync(outcome.rendered.path, dest);
        }
        let analysis = '';
        if (format === 'wav') {
            try {
                const decoded = decodeWav(readFileSync(dest));
                analysis = ` (${measured(decoded.channels.slice(0, 2), decoded.rate)})`;
            } catch {
                // Optional analysis summary.
            }
        }
        return {
            ok: true,
            text: `Exported ${dest} (${outcome.rendered.seconds.toFixed(1)} s, ${rate} Hz, ${bits}-bit ${format.toUpperCase()})${analysis}.`,
        };
    }

    // ---- read_song / edit_song / transport / addons --------------------------

    #readSong(args: Record<string, unknown> = {}): Answer {
        const arr = this.#arrangement;
        if (!arr) return { ok: true, text: 'No song is open on the timeline yet.' };
        const tracks = Array.isArray(args.tracks)
            ? args.tracks.map(String).map((s) => s.trim()).filter(Boolean)
            : typeof args.tracks === 'string'
                ? args.tracks.split(',').map((s) => s.trim()).filter(Boolean)
                : undefined;
        const fromBar = typeof args.from === 'number' && Number.isFinite(args.from) ? Math.max(1, Math.floor(args.from)) : undefined;
        const toBar = typeof args.to === 'number' && Number.isFinite(args.to) ? Math.max(1, Math.floor(args.to)) : undefined;
        const page = typeof args.page === 'number' && Number.isFinite(args.page) ? Math.max(1, Math.floor(args.page)) : undefined;
        const totalClips = arr.tracks.reduce((sum, t) => sum + t.clips.length, 0);
        const hasFilter = Boolean(tracks?.length || fromBar !== undefined || toBar !== undefined);
        const summary = typeof args.summary === 'boolean' ? args.summary : !hasFilter && (arr.tracks.length > 32 || totalClips > 128);

        if (!summary && !hasFilter && page === undefined) {
            return { ok: true, text: describeArrangement(arr) };
        }
        return { ok: true, text: describeHeadlessSong(arr, { tracks, fromBar, toBar, summary, page }) };
    }

    async #editSong(session: CoreSession, args: Record<string, unknown>): Promise<Answer> {
        if (Array.isArray(args.ops) && args.ops.length > 0) {
            return {
                ok: false,
                text: 'edit_song: piano-note `ops` are not supported in headless mode; use `edit` with `notes`/`chords`/`drums` lines instead.',
            };
        }
        const verbs = Array.isArray(args.verbs) ? (args.verbs as Verb[]) : [];
        if (!verbs.length) return { ok: false, text: 'edit_song: pass non-empty `verbs` in headless mode.' };
        const base = this.#arrangement ?? { ...EMPTY_SONG, name: basename(this.#patchPath, extname(this.#patchPath)) };
        const applied = applyVerbs(base, verbs);
        const after = applied.next;
        const names = session.song.nodes.size ? songNames(session.song.nodes.keys(), this.#names) : this.#names;
        const stepUndo: UndoStep = { patchUndo: [], songUndo: [] };

        // Provision timeline.track / voice nodes for any newly added tracks.
        const trackErr = await this.#provisionTracks(session, after, names, stepUndo);
        if (trackErr) return { ok: false, text: `edit_song: ${trackErr}` };

        const diff = songOps(session.song, songFromArrangement(after, names, songHeader(session.song)));
        if (diff.length) {
            const res = await session.songAtOnce(songOpGroups(diff), () => {});
            if (!res.ok) {
                if (stepUndo.patchUndo.length) await session.edit(stepUndo.patchUndo, undefined, { together: true });
                return { ok: false, text: `edit_song: ${res.reasons.join('; ')}` };
            }
            stepUndo.songUndo.unshift(...res.undo);
        }

        // Sync tempo, meter, and tempo/meter map verbs onto ctl.transport.
        await this.#syncTransportToPatch(session, base, after, stepUndo);

        if (stepUndo.patchUndo.length || stepUndo.songUndo.length) {
            this.#undoStack.push(stepUndo);
        }
        this.#names = names;
        setSongNames(names);
        this.#recordIds(after, session.song);
        this.#arrangement = after;
        return { ok: true, text: `Applied ${verbs.length} verb(s).` };
    }

    async #transport(session: CoreSession, args: Record<string, unknown>): Promise<Answer> {
        if (args.do === 'tempo') {
            const bpm = Number(args.bpm);
            if (!(bpm > 0)) return { ok: false, text: 'tempo: bpm is a number over 0.' };
            return this.#edit(session, `tempo ${bpm}`);
        }
        return { ok: false, text: `transport ${String(args.do ?? '')}: headless mode runs offline; use \`transport tempo\` or \`listen\` / \`export_song\`.` };
    }

    async #addons(session: CoreSession, args: Record<string, unknown>): Promise<Answer> {
        const add = typeof args.add === 'string' ? args.add.trim() : '';
        const remove = typeof args.remove === 'string' ? args.remove.trim() : '';
        if (add) {
            const res = await session.request(`addon add ${add}`);
            return res.ok ? { ok: true, text: `${add} is in.` } : { ok: false, text: res.reasons.join('; ') || `Could not add ${add}.` };
        }
        if (remove) {
            const res = await session.request(`addon remove ${remove}`);
            return res.ok ? { ok: true, text: `${remove} removed.` } : { ok: false, text: res.reasons.join('; ') || `Could not remove ${remove}.` };
        }
        const { addons } = await session.addons();
        return {
            ok: true,
            text: addons.map((a) => `${a.id} (${a.on ? 'there' : 'not there'}): ${a.says || a.title}`).join('\n') || 'No add-ons listed.',
        };
    }

    async #find(session: CoreSession, args: Record<string, unknown>): Promise<Answer> {
        const query = String(args.what ?? args.for ?? '').trim();
        if (!query) {
            return { ok: false, text: 'find: pass words to search for, e.g. `warm pad`, `echo`, `drums`, `effects`, or `sounds 120-128 Am`.' };
        }
        const { addons } = await session.addons().catch(() => ({ addons: [] }));
        const sampleDirs = this.#opts.sampleDirs ?? [];
        const samples = sampleDirs.length ? this.#samples.entries(sampleDirs) : [];
        return {
            ok: true,
            text: runHeadlessFind({
                query,
                kinds: session.kinds,
                addons,
                samples,
            }),
        };
    }
}

// ---- pure helpers mirroring runTool.ts / hear.ts -----------------------------

function afterTracks(lines: string, ops: readonly MusicOp[], patch: CoreDoc): { now: string; late: string; wired: ReadonlySet<string>; made: ReadonlySet<string> } {
    const nodes = new Set([...patch.nodes.keys(), ...[...lines.matchAll(/^\s*(?:node|group) (\S+) /gm)].map(([, id]) => id!)]);
    const made = new Set(ops.flatMap((op) => (op.op === 'track' && !nodes.has(op.id) ? [op.id] : [])));
    const now: string[] = [];
    const late: string[] = [];
    const inputs = new Set<string>();
    const wired = new Set<string>();
    for (const line of lines.split('\n')) {
        const [, op, first, to = first] = /^\s*(wire|unwire|set|unset) (\S+)(?: -> (\S+))?/.exec(line) ?? [];
        const waits = (op === 'wire' && made.has(first!.split('.', 1)[0]!)) || inputs.has(to ?? '');
        (waits ? late : now).push(line);
        if (!waits) continue;
        inputs.add(to!);
        if (op === 'wire') wired.add(to!);
        else if (op === 'unwire') wired.delete(to!);
    }
    return { now: now.join('\n'), late: late.join('\n'), wired, made };
}

const renameNodes = (music: readonly MusicOp[], renamed: ReadonlyMap<string, string>) =>
    music.map((op) => (op.op === 'track' ? { ...op, to: renamed.get(op.to) ?? op.to } : op.op === 'automate' ? { ...op, node: renamed.get(op.node) ?? op.node } : op));

const renameLineIds = (lines: string, names: ReadonlyMap<string, string>) =>
    lines.replace(/^(\s*\S+ )([^\s.]+)|(-> )([^\s.]+)/gm, (whole, op?: string, one?: string, arrow?: string, other?: string) => (op ?? arrow ?? '') + (names.get(one ?? other ?? '') ?? one ?? other ?? whole));

function sharedVoice(kinds: ReadonlyMap<string, Kind>, name: string, sets: readonly [string, string][]): { voice: string } | { refused: string } {
    const kind = kinds.get(name);
    if (!kind || !effectOf(kind)) {
        return { refused: `${name} is ${kind ? 'no effect' : 'no kind there is'}: what tracks share takes a sound and gives one, like audio.reverb or audio.delay` };
    }
    for (const [input, value] of sets) {
        const port = kind.in.find((one) => one.name === input && one.flow === 'value');
        if (!port) return { refused: `${name} has no input ${input}` };
        if (port.type === 'number' && !(Number(value) >= (port.min ?? -Infinity) && Number(value) <= (port.max ?? Infinity))) {
            return { refused: `${name}.${input} goes from ${port.min} to ${port.max}` };
        }
    }
    const wet = kind.in.some((input) => input.name === 'mix') && !sets.some(([input]) => input === 'mix') ? [['mix', '1'] as const] : [];
    return { voice: [name, ...[...wet, ...sets].map((pair) => pair.join('='))].join(' ') };
}

function whyNoLane(patch: CoreDoc, kinds: ReadonlyMap<string, Kind>, node: string, port: string, values: readonly number[]): string | null {
    const ref = `${node}.${port}`;
    const kind = kinds.get(patch.nodes.get(node)?.kind ?? '');
    if (node.includes('/')) return `${ref} is inside a group, and the song moves what is outside`;
    if (!kind) return `there is no node ${node} to move over time`;
    const input = kind.in.find(({ name }) => name === port);
    const numbers = kind.in.filter(({ flow, type }) => flow === 'value' && type === 'number').map(({ name }) => name);
    if (!input || !numbers.includes(port)) return `${ref} is no number the song can move; of ${node} it moves ${numbers.join(', ') || 'none'}`;
    const [least, most] = [input.min ?? -Infinity, input.max ?? Infinity];
    if (values.some((value) => value < least || value > most)) return `${ref} goes from ${least} to ${most}`;
    const why = laneTrouble(patch, kinds, ref);
    return why && (patch.wires.has(ref) ? `${ref} has a wire, which wins over the timeline: unwire it first` : `${ref}: ${why}`);
}

const isAudioStream = (port: KindPort) => port.flow === 'stream' && port.type === 'audio';

function unheardWarning(session: CoreSession, plan: PlannedEdit): string {
    const patch = session.patch;
    const sounds = plan.added.filter((id) => !id.includes('/') && session.kinds.get(patch.nodes.get(id)?.kind ?? '')?.out.some(isAudioStream));
    if (!sounds.length) return '';
    const sinks = [...patch.nodes].flatMap(([id, node]) => {
        const kind = session.kinds.get(node.kind);
        return kind?.in.some(isAudioStream) && !kind.out.some(isAudioStream) ? [id] : [];
    });
    const rev = new Map<string, string[]>();
    for (const [to, from] of patch.wires) {
        const toNode = splitRef(to)[0];
        const fromNode = splitRef(from)[0];
        const list = rev.get(toNode);
        if (list) list.push(fromNode);
        else rev.set(toNode, [fromNode]);
    }
    const heard = new Set<string>(sinks);
    const queue = [...heard];
    for (let head = 0; head < queue.length; head++) {
        for (const fromNode of rev.get(queue[head]!) ?? []) {
            if (!heard.has(fromNode)) {
                heard.add(fromNode);
                queue.push(fromNode);
            }
        }
    }
    const silent = sounds.filter((id) => !heard.has(id));
    return silent.length ? `Not heard, since it reaches no audio.out: ${silent.join(', ')}.` : '';
}

function placeInSong(song: Arrangement, said: string): { from: number; to: number } | null {
    const tb = timebase(song);
    const [, bar, beat] = /^(\d+)(?:\.(\d+(?:\.\d+)?))?$/.exec(said.trim()) ?? [];
    if (bar) {
        const start = barToTick(tb, Number(bar));
        const from = start + (beat ? (Number(beat) - 1) * meterAt(tb, start).ticksPerBeat : 0);
        return Number(bar) >= 1 ? { from, to: beat ? from : barToTick(tb, Number(bar) + 1) } : null;
    }
    const id = sectionNamed(said, song);
    const span = sectionSpans(song.locations ?? [], arrangementLengthTicks(song)).find(({ location }) => location.id === id);
    return id !== undefined && span ? { from: span.fromTick, to: span.toTick } : null;
}

function trackPlaysIn(song: Arrangement, track: ArrangementTrack, from: number, to: number): number {
    let count = 0;
    for (const clip of track.clips) {
        if (clip.mute || clip.startTick >= to || clip.startTick + clip.lengthTick <= from) continue;
        const source = song.sources?.[clip.sourceId];
        if (source?.kind !== 'midi') {
            count += 1;
            continue;
        }
        const rounds = roundsOf(clip);
        for (const note of source.notes) {
            for (const h of heardOf(note, clip, rounds)) {
                if (h.tick >= from && h.tick < to) count++;
            }
        }
    }
    return count;
}

function songClock(song: Arrangement, from: number, to: number): { said: string; starts: number[]; every: number } {
    const at = (tick: number) => tickToSeconds(song, tick) - tickToSeconds(song, from);
    const tb = timebase(song);
    const bars: number[] = [];
    for (let bar = tickToBarBeat(tb, from).bar; ; bar++) {
        const tick = barToTick(tb, bar);
        if (tick >= to) break;
        if (tick >= from) bars.push(tick);
    }
    let every = 1;
    while (bars.length / every > MOST_MARKS) every *= 2;
    const marked = bars.filter((_, k) => k % every === 0);
    const sections = sectionSpans(song.locations ?? [], arrangementLengthTicks(song)).filter(({ fromTick, toTick }) => fromTick < to && toTick > from);
    const said = [
        `Bars by their second in it: ${marked.map((tick) => `${tickToBarBeat(tb, tick).bar}=${at(tick).toFixed(1)}`).join(' ')}.`,
        ...(sections.length ? [`Sections: ${sections.map(({ location, fromTick }) => `${location.name}=${Math.max(0, at(fromTick)).toFixed(1)}`).join(', ')}.`] : []),
    ].join(' ');
    return { said, starts: marked.map(at), every };
}

/** Single-pass busiest bar window (up to EACH_S seconds) for a track, so tracks entering mid-song are heard. */
function busiestWindow(song: Arrangement, track: ArrangementTrack, from: number, to: number): { from: number; to: number } {
    const tb = timebase(song);
    const bars: number[] = [];
    for (let bar = tickToBarBeat(tb, from).bar; ; bar++) {
        const tick = barToTick(tb, bar);
        if (tick >= to) break;
        if (tick >= from) bars.push(tick);
    }
    if (!bars.length) return { from, to };
    const n = bars.length;
    const perBar = new Int32Array(n);
    const barIndex = (tick: number): number => {
        let lo = 0;
        let hi = n - 1;
        while (lo <= hi) {
            const mid = (lo + hi) >> 1;
            if (bars[mid]! <= tick) lo = mid + 1;
            else hi = mid - 1;
        }
        return hi;
    };
    for (const clip of track.clips) {
        const clipEnd = clip.startTick + clip.lengthTick;
        if (clip.mute || clip.startTick >= to || clipEnd <= from) continue;
        const source = song.sources?.[clip.sourceId];
        if (source?.kind !== 'midi') {
            const firstIdx = Math.max(0, barIndex(Math.max(from, clip.startTick)));
            const lastIdx = Math.min(n - 1, barIndex(Math.min(to, clipEnd) - 1));
            for (let b = firstIdx; b <= lastIdx; b++) perBar[b]! += 1;
            continue;
        }
        const rounds = roundsOf(clip);
        for (const note of source.notes) {
            for (const h of heardOf(note, clip, rounds)) {
                if (h.tick < from || h.tick >= to) continue;
                const b = barIndex(h.tick);
                if (b >= 0 && b < n) perBar[b]! += 1;
            }
        }
    }
    const prefix = new Int32Array(n + 1);
    for (let i = 0; i < n; i++) prefix[i + 1] = prefix[i]! + perBar[i]!;
    const barSecs = bars.map((t) => tickToSeconds(song, t));
    const endSec = tickToSeconds(song, to);
    let best = { from, to: Math.min(to, bars[1] ?? to), count: -1 };
    let last = 1;
    for (let at = 0; at < n; at++) {
        if (last < at + 1) last = at + 1;
        const startSec = barSecs[at]!;
        while (last < n && (last + 1 < n ? barSecs[last + 1]! : endSec) - startSec <= EACH_S) last++;
        const end = bars[last] ?? to;
        const count = prefix[Math.min(last, n)]! - prefix[at]!;
        if (count > best.count) best = { from: bars[at]!, to: end, count };
    }
    return best;
}

function filterLines(text: string, query: string): string {
    const words = query.toLowerCase().split(/[\s,]+/).filter(Boolean);
    const matched = text.split('\n').filter((line) => words.some((w) => line.toLowerCase().includes(w)));
    return matched.length ? matched.join('\n') : `Nothing in the patch matches "${query}".`;
}

const HEADLESS_PAGE_SIZE = 40;

function summarizeHeadlessPatch(session: CoreSession, arr: Arrangement | null, page: number): string {
    const byKind = new Map<string, string[]>();
    for (const [id, node] of session.patch.nodes) {
        const list = byKind.get(node.kind);
        if (list) list.push(id);
        else byKind.set(node.kind, [id]);
    }
    const kindLines = [...byKind.entries()]
        .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))
        .map(([kind, ids]) => `  ${kind}: ${ids.length} (${ids.slice(0, 6).join(', ')}${ids.length > 6 ? `, +${ids.length - 6} more` : ''})`);
    const lines = [
        `Patch summary: ${session.patch.nodes.size} nodes, ${session.patch.wires.size} wires.`,
        'Nodes by kind:',
        ...kindLines.slice(0, 20),
        ...(kindLines.length > 20 ? [`  ...and ${kindLines.length - 20} more kinds`] : []),
    ];
    if (arr?.tracks.length) {
        lines.push('', summarizeHeadlessSong(arr, session, page));
    }
    lines.push('Use `look patch <node or kind>` to filter lines, `look node <id>` for one node, or `look song <track> [bars]` for musical detail.');
    return lines.join('\n');
}

function summarizeHeadlessSong(arr: Arrangement, session: CoreSession, page: number): string {
    const tb = timebase(arr);
    const totalBars = Math.max(0, tickToBarBeat(tb, arrangementLengthTicks(arr)).bar - 1);
    const totalPages = Math.max(1, Math.ceil(arr.tracks.length / HEADLESS_PAGE_SIZE));
    const curPage = Math.max(1, Math.min(page, totalPages));
    const start = (curPage - 1) * HEADLESS_PAGE_SIZE;
    const slice = arr.tracks.slice(start, start + HEADLESS_PAGE_SIZE);
    const sections = (arr.locations ?? []).filter((l) => l.kind === 'section');
    const lines = [
        `Song summary: tempo ${arr.tempoBpm}${arr.key ? `, key ${arr.key}` : ''}, ${totalBars} bars, ${arr.tracks.length} tracks (page ${curPage}/${totalPages}).`,
        ...(sections.length ? [`Sections: ${sections.map((s) => `${s.name} (${formatBarBeat(tb, s.startTick)})`).join(', ')}.`] : []),
        ...slice.map((t, i) => {
            const id = t.id ?? t.ref;
            const kind = session.patch.nodes.get(t.ref)?.kind;
            const label = t.name && t.name !== id ? `${id} "${t.name}"` : id;
            return `  ${start + i + 1}. ${label} -> ${t.ref}${kind ? ` (${kind})` : ''}: ${t.clips.length} clip(s), gain ${(t.gainDb ?? 0).toFixed(1)} dB${t.mute ? ' MUTED' : ''}${t.solo ? ' SOLO' : ''}`;
        }),
    ];
    const hints: string[] = [];
    if (curPage < totalPages) hints.push(`next page: look song "summary ${curPage + 1}"`);
    hints.push('inspect tracks: look song "<track> [from to]" or look song "<Section>"');
    lines.push(`(${hints.join('; ')})`);
    return lines.join('\n');
}

function filterArrangementByTrackQuery(arr: Arrangement, query: string): { filtered: Arrangement; rest: string } | null {
    const tokens = query.split(/[\s,]+/).filter(Boolean);
    if (!tokens.length) return null;
    const matched: ArrangementTrack[] = [];
    const matchedSet = new Set<ArrangementTrack>();
    let consumed = 0;
    for (const token of tokens) {
        const lower = token.toLowerCase();
        const found = arr.tracks.find(
            (t) =>
                isCalled(t, token)
                || t.id === token
                || t.ref === token
                || (t.name?.toLowerCase() === lower),
        );
        if (!found) break;
        if (!matchedSet.has(found)) {
            matchedSet.add(found);
            matched.push(found);
        }
        consumed++;
    }
    if (!matched.length) return null;
    return {
        filtered: { ...arr, tracks: matched },
        rest: tokens.slice(consumed).join(' '),
    };
}

function describeHeadlessSong(
    arr: Arrangement,
    opts: { tracks?: readonly string[]; fromBar?: number; toBar?: number; summary: boolean; page?: number },
): string {
    const tb = timebase(arr);
    const totalBars = Math.max(0, tickToBarBeat(tb, arrangementLengthTicks(arr)).bar - 1);
    const fromTick = opts.fromBar !== undefined ? barToTick(tb, opts.fromBar) : 0;
    const toTick = opts.toBar !== undefined ? barToTick(tb, opts.toBar + 1) : Infinity;

    let matching = arr.tracks.map((track, idx) => ({ track, idx }));
    if (opts.tracks?.length) {
        const exact = new Set(opts.tracks);
        const lower = new Set(opts.tracks.map((s) => s.toLowerCase()));
        matching = matching.filter(
            ({ track }) =>
                (track.id && (exact.has(track.id) || lower.has(track.id.toLowerCase())))
                || exact.has(track.ref)
                || lower.has(track.ref.toLowerCase())
                || (track.name && (exact.has(track.name) || lower.has(track.name.toLowerCase()))),
        );
    }

    if (!matching.length) {
        return `No tracks matched (${opts.tracks?.join(', ')}). Song has ${arr.tracks.length} tracks.`;
    }

    const boundedTracks = matching.map(({ track }) =>
        fromTick > 0 || toTick < Infinity
            ? { ...track, clips: track.clips.filter((c) => c.startTick < toTick && c.startTick + c.lengthTick > fromTick) }
            : track,
    );

    if (!opts.summary && opts.page === undefined) {
        return describeArrangement({ ...arr, tracks: boundedTracks });
    }

    const pageSize = opts.summary ? HEADLESS_PAGE_SIZE : 16;
    const totalPages = Math.max(1, Math.ceil(boundedTracks.length / pageSize));
    const curPage = Math.max(1, Math.min(opts.page ?? 1, totalPages));
    const start = (curPage - 1) * pageSize;
    const slice = boundedTracks.slice(start, start + pageSize);

    if (!opts.summary) {
        const detail = describeArrangement({ ...arr, tracks: slice });
        return `${detail}\n(page ${curPage}/${totalPages}, showing ${slice.length} of ${boundedTracks.length} tracks)`;
    }

    const [bpb, unit] = arr.timeSignature ?? [4, 4];
    const sections = (arr.locations ?? []).filter((l) => l.kind === 'section');
    const lines = [
        `"${arr.name}" — ${arr.tempoBpm} BPM, ${bpb}/${unit}, ${totalBars} bars (ppq ${tb.ppq}, ticksPerBar ${tb.ticksPerBar})`,
        ...(sections.length ? [`Sections: ${sections.map((s) => `${s.name} (${formatBarBeat(tb, s.startTick)})`).join(', ')}`] : []),
        `Tracks (${start + 1}–${start + slice.length} of ${boundedTracks.length}, page ${curPage}/${totalPages}, summary):`,
        ...slice.map((t, i) => {
            const notes = t.clips.reduce((n, c) => {
                const src = arr.sources?.[c.sourceId];
                return n + (src?.kind === 'midi' ? src.notes.length : 0);
            }, 0);
            return `  ${matching[start + i]!.idx + 1}. "${t.name ?? t.ref}" (id ${t.id ?? t.ref}, ref ${t.ref}, gain ${(t.gainDb ?? 0).toFixed(1)} dB, pan ${(t.pan ?? 0).toFixed(2)}): ${t.clips.length} clip(s), ${notes} notes`;
        }),
    ];
    const hints: string[] = [];
    if (curPage < totalPages) hints.push(`next page: read_song with page=${curPage + 1}, summary=true`);
    hints.push('for clip/note ids: read_song with tracks="<id or name>" (and optional from/to bars)');
    lines.push(`(${hints.join('; ')})`);
    return lines.join('\n');
}

// Re-export emptyDoc/mono so callers inspecting headless state have typed helpers.
export { emptyDoc, mono, songId };
