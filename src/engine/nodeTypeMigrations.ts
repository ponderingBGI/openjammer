/**
 * Load-time node-TYPE migrations (W6-P11).
 *
 * The registry once carried five fixed-voice instrument types — `piano`,
 * `cello`, `electricCello`, `violin`, `saxophone` — that were byte-for-byte
 * aliases of the generic `instrument` node: the same `PrimitiveKind`
 * (`Sampler`), the same internal structure, the same predicates in
 * `portSync` / `noteRouting` / `defaultInstrument`, the same faceplate. They
 * differed only by a `defaultData.offsets` integer and by which keyword
 * `resolveVoiceFamily` happened to hit on the TYPE STRING — both of which the
 * generic node already expresses better through `data.instrumentId`
 * (`defaultInstrument.familyForNode` keys on `instrumentId` and ignores the type
 * whenever one is present). Covenant #7/#8: the aliases are gone; nothing is
 * left behind but this migration.
 *
 * A saved session must never go silent, so every seam that reads a persisted
 * document rewrites those types to `instrument` on the way in and seeds the
 * catalogue id that reproduces the SAME voice family:
 *
 *   piano         -> gm-acoustic-grand-piano  (family `piano`)
 *   cello         -> gm-cello                 (family `strings`)
 *   electricCello -> gm-cello                 (family `strings`)
 *   violin        -> gm-violin                (family `strings`)
 *   saxophone     -> gm-alto-sax              (family `reed`)
 *
 * This map lives HERE, once, and there is no second copy to drift. Every caller of
 * `migrateLegacyInstrumentNode` is a door old documents come in by: the importer
 * (`core/importOld.ts` for the canvas, `song/project.ts` `readArrangement` for a
 * song's own graph) is the one players use; `graphStore.loadGraph` and
 * `serialization.importWorkflow` belong to the old node model.
 */

/**
 * Legacy fixed-voice node type -> the catalogue `instrumentId` that reproduces
 * its timbre on the generic `instrument` node.
 *
 * The ids are the ones in `audio/instrumentCatalog.ts`; each was chosen so
 * `resolveVoiceFamily` lands on the family the old TYPE STRING used
 * to resolve to, so a migrated node sounds like it always did.
 */
export const LEGACY_INSTRUMENT_ALIASES: Readonly<Record<string, string>> = {
    piano: 'gm-acoustic-grand-piano',
    cello: 'gm-cello',
    electricCello: 'gm-cello',
    violin: 'gm-violin',
    saxophone: 'gm-alto-sax',
};

/**
 * The semitones a type was moved by when its node said nothing of it. The old
 * store wrote them into every node of the canvas; a song's graph holds only what
 * differs from the type, so there they are known from the type alone. `piano`
 * and `saxophone` were not moved, as `instrument` is not.
 */
const LEGACY_OFFSETS: Readonly<Record<string, number>> = { cello: -12, electricCello: -12, violin: 12 };

/** The one type every legacy alias becomes. */
const INSTRUMENT_TYPE = 'instrument';

/** The minimum shape a migrated node has to expose — matches both the live
 *  `GraphNode` and the on-disk `SerializedNode`. */
interface MigratableNode {
    type: string;
    data?: Record<string, unknown>;
}

/**
 * Migrate ONE loaded node off a legacy fixed-voice type.
 *
 * PURE and idempotent: a node that is not a legacy alias is returned by
 * reference (so a healthy document allocates nothing and reloads byte-identical).
 * A legacy node comes back as a copy with `type: 'instrument'` and, when it does
 * not already carry a picker selection, `data.instrumentId` seeded from
 * {@link LEGACY_INSTRUMENT_ALIASES}, and the type's own pitch where it says none. Everything else — `data.offsets`,
 * `activeInputs`, the node's PERSISTED PORTS and therefore its cables — is
 * carried through untouched.
 */
export function migrateLegacyInstrumentNode<T extends MigratableNode>(node: T): T {
    const instrumentId = LEGACY_INSTRUMENT_ALIASES[node.type];
    if (instrumentId === undefined) return node;

    const data = node.data ?? {};
    const offset = LEGACY_OFFSETS[node.type];
    const hasSelection = typeof data.instrumentId === 'string' && data.instrumentId.length > 0;

    // The spread widens `type` to `string`, which is exactly the rewrite this
    // function exists to perform; the value is a real NodeType.
    return {
        ...node,
        type: INSTRUMENT_TYPE,
        data: {
            ...(offset === undefined ? {} : { offsets: { 'input-1': offset } }),
            ...data,
            ...(hasSelection ? {} : { instrumentId }),
        },
    } as T;
}
