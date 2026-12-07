/**
 * An old project, imported into the patch the engine serves: the nodes, wires
 * and places `importOld.ts` makes of it, asked for as ONE edit (one `Ctrl+Z`
 * takes the whole import back), and then the stored bytes the new constants
 * name, sent to the engine.
 *
 * Nothing already in the patch is replaced: what is imported lands to the
 * right of it, under ids it does not use. An old container is made a group
 * (a kind made of a patch in the kinds folder beside the patch) in the same
 * edit.
 */

import { getItemFile } from '../store/libraryStore';
import type { CoreGraphBinding } from './coreGraph';
import { refreshMissing } from './coreLiveStore';
import { asWav } from './coreSamples';
import { importOldProject, type CoreImport, type ImportOptions, type ImportReport } from './importOld';
import { positionOf } from './projection';
import { useGraphStore } from '../store/graphStore';

/** How far to the right of what a patch shows an import lands. */
const GAP = 160;

/** The bytes of an old library sample on this computer, as a WAV the sampler reads, or null. */
export async function librarySample(sampleId: string): Promise<{ name: string; bytes: Uint8Array } | null> {
    const file = await getItemFile(sampleId);
    if (!file) return null;
    const made = await asWav(new Uint8Array(await file.arrayBuffer()), file.name);
    return typeof made === 'string' ? null : { name: made.name, bytes: made.bytes };
}

/** Make the import for the patch a binding holds: free ids, and a place beside what is there. */
export async function planImport(binding: CoreGraphBinding, json: unknown, sample: ImportOptions['sample'] = librarySample): Promise<CoreImport> {
    const model = binding.model();
    const taken = new Set([...model.patch.nodes.keys(), ...model.layout.nodes.keys()]);
    // Where the canvas draws them: a node with no saved place stands where the page laid it out.
    const drawn = useGraphStore.getState().nodes;
    const shown = [...model.patch.nodes.keys()].map((id) => drawn.get(id)?.position ?? positionOf(model, { positions: new Map(), sets: new Map(), ui: new Map(), auto: new Map() }, id));
    const at = shown.length ? { x: Math.max(...shown.map((p) => p.x)) + 260 + GAP, y: Math.min(...shown.map((p) => p.y)) } : undefined;
    const made = await importOldProject(json, model.kinds, { taken, ...(at ? { at } : {}), sample });
    return { ...made, report: { ...made.report, beside: at !== undefined } };
}

/**
 * Apply an import to the served patch: the ops as one step of undo, then the
 * bytes the engine lacks. Resolves to the report, with what the engine refused.
 */
export async function applyImport(binding: CoreGraphBinding, made: CoreImport): Promise<ImportReport> {
    // The groups after the nodes they are made of: each old container, innermost first.
    const lines = [...made.patch, ...made.layout.map((line) => `layout ${line}`), ...made.groups];
    const refused = await binding.applyEach(lines, `Import ${made.report.name}`);
    // What came over is what the engine took: a node it refused is under Refused, not Carried.
    const notMade = new Set(refused.map(({ line }) => /^node (\S+)/.exec(line)?.[1]).filter((id): id is string => id !== undefined));
    const report: ImportReport = { ...made.report, carried: made.report.carried.filter((node) => !notMade.has(node.id)), refused: refused.map(({ line, why }) => ({ line, why })) };
    if (made.blobs.length) {
        const session = binding.session;
        const missing = await session.missingBlobs();
        for (const blob of made.blobs) {
            if (missing && !missing.some((m) => m.hash === blob.hash)) continue;
            const answer = await session.sendBlob(blob.hash, blob.bytes);
            if (!answer.ok) report.refused.push({ line: `the bytes of ${blob.name}`, why: answer.reasons.join('; ') || 'the engine did not take them' });
        }
        await refreshMissing(session);
    }
    return report;
}

/** Read an old project and import it into the served patch. */
export async function importIntoCore(binding: CoreGraphBinding, json: unknown): Promise<ImportReport> {
    let made = await planImport(binding, json);
    // Planning waits for library samples while the canvas stays editable: a
    // node added meanwhile may have taken an id the plan names. Plan again
    // then; once it is clear, `applyImport` reserves its ids at once.
    for (let tries = 0; tries < 3 && idsTaken(binding, made); tries++) made = await planImport(binding, json);
    if (idsTaken(binding, made)) throw new Error('the patch kept changing while the import was planned; import it again');
    return applyImport(binding, made);
}

/** Whether a node or group the plan makes has an id the patch or its layout uses now, or a group a kind that is there now. */
function idsTaken(binding: CoreGraphBinding, made: CoreImport): boolean {
    const { patch, layout, kinds } = binding.model();
    return [...made.patch, ...made.groups].some((line) => {
        const group = /^group (\S+) (\S+)/.exec(line);
        const id = group?.[2] ?? /^node (\S+)/.exec(line)?.[1];
        return (id !== undefined && (patch.nodes.has(id) || layout.nodes.has(id))) || (group !== null && kinds.has(group[1]!));
    });
}
