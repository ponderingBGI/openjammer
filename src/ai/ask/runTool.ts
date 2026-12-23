/**
 * Carries out one call of the toolbox (`toolbox.ts`) on the patch that is
 * open, for the assistant in the page and for an agent outside it alike.
 * Everything it changes is one step of the person's own undo, asked of the
 * engine as their edits are; what cannot be done is answered in words, never
 * thrown.
 */

import type { Position } from '../../engine/types';
import type { CoreGraphBinding } from '../../core/coreGraph';
import { barBeat, seekPlace, setCoreTempo, toggleCoreTransport, transportRolling, useCoreTransport } from '../../core/coreTransport';
import { useGraphStore } from '../../store/graphStore';
import { applyCoreToolCall, coreBinding } from '../coreTools';
import type { AgentToolCall } from '../types';
import { planEdit, printKinds, printPatch, type PlannedEdit } from './patchText';
import { isAskToolName } from './toolbox';

export interface ToolAnswer {
    ok: boolean;
    /** What the agent reads. */
    text: string;
    /** The nodes it touched, for the canvas to show where work happens. */
    touched?: string[];
    /** It changed something the person can take back. */
    changed?: true;
}

export interface ToolPlace {
    /** Where the person pointed when they asked, in canvas units. */
    at?: Position;
    /** The name in the undo history. */
    label?: string;
}

/** The longest answer an agent is given: past it, the end is left out and said so. */
const MOST_TEXT = 24_000;

const no = (text: string): ToolAnswer => ({ ok: false, text });

/** Carry out one call. Never throws. */
export async function runAskTool(name: string, args: unknown, place: ToolPlace = {}): Promise<ToolAnswer> {
    const binding = coreBinding();
    if (!binding) return no('Openjammer is still starting; try again in a moment.');
    if (!isAskToolName(name)) return no(`There is no tool ${name}.`);
    const given = args && typeof args === 'object' && !Array.isArray(args) ? (args as Record<string, unknown>) : null;
    if (!given) return no(`${name}: the arguments are not an object.`);
    try {
        const answer = await run(binding, name, given, place);
        return answer.text.length > MOST_TEXT ? { ...answer, text: `${answer.text.slice(0, MOST_TEXT)}\n(the rest is left out: ask for less)` } : answer;
    } catch (error) {
        return no(`${name}: ${error instanceof Error ? error.message : String(error)}`);
    }
}

async function run(binding: CoreGraphBinding, name: Parameters<typeof isAskToolName>[0], args: Record<string, unknown>, place: ToolPlace): Promise<ToolAnswer> {
    switch (name) {
        case 'edit':
            return edit(binding, typeof args.lines === 'string' ? args.lines : '', place);
        case 'look':
            return look(binding, String(args.what ?? ''), typeof args.of === 'string' ? args.of.trim() : '');
        case 'transport':
            return transport(binding, args);
        case 'read_song':
            return passOn(binding, { name: 'describe_arrangement', args: {} });
        case 'edit_song': {
            const answer = await passOn(binding, { name: 'edit_timeline', args } as AgentToolCall);
            return answer.ok ? { ...answer, changed: true } : answer;
        }
        case 'export_song':
            return passOn(binding, { name: 'export_song', args } as unknown as AgentToolCall);
        case 'settings':
            return args.patch === undefined
                ? passOn(binding, { name: 'get_settings', args: {} })
                : passOn(binding, { name: 'update_settings', args: { patch: args.patch } } as AgentToolCall);
        case 'write_node': {
            const answer = await applyCoreToolCall({ name: 'write_node', args } as unknown as AgentToolCall, binding);
            return { ok: answer.ok, text: answer.summary, ...(answer.nodeId ? { touched: [answer.nodeId], changed: true } : {}) };
        }
        default:
            return no(`There is no tool ${name}.`);
    }
}

async function edit(binding: CoreGraphBinding, lines: string, place: ToolPlace): Promise<ToolAnswer> {
    let planned: PlannedEdit | { refused: string } | undefined;
    const answer = await binding.applyEdit((model, claimed) => {
        const nodes = useGraphStore.getState().nodes;
        planned = planEdit(model, claimed, lines, { at: place.at, placeOf: (id) => nodes.get(id)?.position });
        return 'refused' in planned || !planned.lines.length ? null : planned.lines;
    }, place.label ?? 'Ask');
    if (!planned) return no(answer.reasons.join('; ') || 'the engine is not connected');
    if ('refused' in planned) return no(`Nothing was changed: ${planned.refused}`);
    if (!planned.lines.length) return { ok: true, text: 'It is so already.', touched: planned.touched };
    if (!answer.ok) {
        const why = answer.reasons.join('; ') || 'the engine refused it';
        return no(answer.unknown ? `The connection to the engine went away, so some of it may be in: look at the patch. ${why}` : `Nothing was changed: ${why}`);
    }
    const renamed = planned.renamed.length ? ` Names that were taken: ${planned.renamed.join(', ')}.` : '';
    return { ok: true, text: `Done.${renamed}${unheard(binding, planned.added)}`, touched: planned.touched, changed: true };
}

/** Says when nothing of what an edit added is heard, the mistake no engine refuses. */
function unheard(binding: CoreGraphBinding, added: readonly string[]): string {
    const model = binding.model();
    const sounds = added.filter((id) => model.kinds.get(model.patch.nodes.get(id)?.kind ?? '')?.out.some((port) => port.flow === 'stream' && port.type === 'audio'));
    if (!sounds.length) return '';
    const heard = new Set([...model.patch.nodes].filter(([, node]) => node.kind === 'audio.out').map(([id]) => id));
    const wires = [...model.patch.wires].map(([to, from]) => [to.slice(0, to.indexOf('.')), from.slice(0, from.indexOf('.'))] as const);
    for (let grew = true; grew; ) {
        grew = false;
        for (const [to, from] of wires) {
            if (heard.has(to) && !heard.has(from)) {
                heard.add(from);
                grew = true;
            }
        }
    }
    const silent = sounds.filter((id) => !heard.has(id));
    return silent.length ? ` Not heard, since it reaches no audio.out: ${silent.join(', ')}.` : '';
}

async function look(binding: CoreGraphBinding, what: string, of: string): Promise<ToolAnswer> {
    const model = binding.model();
    switch (what) {
        case 'patch':
            return { ok: true, text: printPatch(model) || 'The canvas is empty.' };
        case 'kinds': {
            const all = printKinds(model.kinds).split('\n');
            const words = of.toLowerCase().split(/\s+/).filter(Boolean);
            const found = words.length ? all.filter((line) => words.some((word) => line.toLowerCase().includes(word))) : all;
            return { ok: true, text: found.join('\n') || `No kind has ${of} in it.` };
        }
        case 'node': {
            if (!model.patch.nodes.has(of)) return no(`There is no node ${of || '(say which with `of`)'}.`);
            const [about, level] = await Promise.all([
                applyCoreToolCall({ name: 'get_diagnostics', args: { nodeId: of } } as AgentToolCall, binding),
                applyCoreToolCall({ name: 'get_signal', args: { nodeId: of } } as AgentToolCall, binding),
            ]);
            return { ok: about.ok, text: `${level.summary}\n${JSON.stringify(about.data)}`, touched: [of] };
        }
        case 'sound':
            return passOn(binding, { name: 'get_diagnostics', args: {} });
        default:
            return no('look: what is patch, kinds, node or sound.');
    }
}

async function transport(binding: CoreGraphBinding, args: Record<string, unknown>): Promise<ToolAnswer> {
    const view = useCoreTransport.getState();
    const session = binding.session;
    switch (args.do) {
        case 'play':
        case 'pause':
            if (transportRolling(view) !== (args.do === 'play')) toggleCoreTransport(session);
            return { ok: true, text: args.do === 'play' ? 'Playing.' : 'Paused.' };
        case 'seek': {
            if (!view.node) return no('There is no song to move in: the patch has no ctl.transport.');
            const [bar, beat = '1'] = String(args.at ?? '').split('.');
            const at = seekPlace(barBeat(Number(bar), Number(beat)));
            if (!at) return no('seek: at is bar.beat, like 5.1.');
            const answer = await session.transport(`seek ${at}`, view.node);
            return answer.ok ? { ok: true, text: `At ${bar}.${beat}.` } : no(answer.reasons.join('; '));
        }
        case 'tempo': {
            const bpm = Number(args.bpm);
            if (!(bpm > 0)) return no('tempo: bpm is a number over 0.');
            return (await setCoreTempo(binding, bpm)) ? { ok: true, text: `${bpm} bpm.`, changed: true } : no('The tempo was not taken: the patch may have no ctl.transport.');
        }
        default:
            return no('transport: do is play, pause, seek or tempo.');
    }
}

/** A call the core's own tools answer: its summary, and what it read. */
async function passOn(binding: CoreGraphBinding, call: AgentToolCall): Promise<ToolAnswer> {
    const answer = await applyCoreToolCall(call, binding);
    const data = answer.data === undefined ? '' : typeof answer.data === 'string' ? answer.data : typeof (answer.data as { text?: unknown })?.text === 'string' ? String((answer.data as { text: string }).text) : JSON.stringify(answer.data);
    return { ok: answer.ok, text: data ? `${answer.summary}\n${data}` : answer.summary };
}
