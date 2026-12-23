// scripts/oj/checks/node-registry.ts — the cards of the canvas agree with each
// other: the `NodeType` union (types.ts), the `nodeDefinitions` table
// (registry.ts) and what NodeWrapper really draws.
//
//   1. every NodeType has a definition, and every definition is a NodeType;
//   2. a definition says `ui: 'react'` if and only if NodeWrapper has a branch
//      for the type. With 'auto' and a branch, or 'react' and none, a card
//      would be drawn by the wrong thing;
//   3. NodeWrapper has no branch for a type that is not a card: the old app's
//      other types are data for the importer (`src/engine/oldNodeTypes.ts`).
//
// It reads the source text, with line numbers: the declarations are plain
// literals, and ts-morph is not a dependency.

import { resolve } from 'node:path';
import type { CheckResult } from '../lib/report';

export const id = 'node-registry';
export const name = 'Node registry coupling (types <-> registry <-> NodeWrapper)';

// ----------------------------------------------------------------------------
// Source paths (relative to repo root)
// ----------------------------------------------------------------------------
const P = {
  types: 'src/engine/types.ts',
  registry: 'src/engine/registry.ts',
  wrapper: 'src/components/Nodes/NodeWrapper.tsx',
} as const;

// ----------------------------------------------------------------------------
// Parsed model (line-tracked, pure — the unit test drives `evaluate` directly)
// ----------------------------------------------------------------------------

export interface CouplingModel {
  /** Every member of the NodeType union. */
  nodeTypes: string[];
  /** NodeType -> nodeDefinitions entry line (presence proof). */
  registryTypes: Map<string, number>;
  /**
   * The SINGLE-SOURCE set of NodeTypes whose `nodeDefinitions` entry declares
   * `ui: 'react'` (a bespoke component). Derived from registry.ts, NOT a separate
   * hand-maintained list — this is what makes the coupling drift-proof.
   */
  reactTypes: Set<string>;
  /** Types NodeWrapper ACTUALLY renders bespoke (schematic switch + content switch). */
  bespokeRendered: Set<string>;
}

export interface Finding {
  /** `file:line` (or `file`) anchor. */
  where: string;
  message: string;
}

// ----------------------------------------------------------------------------
// Pure parsers (text -> model). Kept simple + regex-driven.
// ----------------------------------------------------------------------------

/** The members of the `NodeType` union. */
export function parseNodeTypes(typesText: string): string[] {
  const out = new Set<string>();
  // The `export type NodeType = | 'a' | 'b' ...` union: collect quoted literals
  // that appear in `| 'x'` shape up to the terminating `;`.
  const union = typesText.match(/export type NodeType\s*=([\s\S]*?);/);
  if (union?.[1]) {
    for (const m of union[1].matchAll(/\|\s*'([^']+)'/g)) out.add(m[1] ?? '');
  }
  return [...out];
}

/**
 * NodeType -> line, derived from the `type: 'X'` field each `nodeDefinitions`
 * entry carries (the entry's own self-declared type — robust against key/value
 * skew). Falls back to nothing if the file shape changes.
 */
export function parseRegistryTypes(registryText: string): Map<string, number> {
  const out = new Map<string, number>();
  const lines = registryText.split('\n');
  // Only look inside the `nodeDefinitions` object body.
  let inDefs = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? '';
    if (!inDefs) {
      if (/export const nodeDefinitions/.test(line)) inDefs = true;
      continue;
    }
    const m = line.match(/^\s*type:\s*'([^']+)'/);
    if (m?.[1] && !out.has(m[1])) out.set(m[1], i + 1);
  }
  return out;
}

/**
 * The SINGLE-SOURCE bespoke-UI set: every `nodeDefinitions` entry whose `type`
 * carries a sibling `ui: 'react'` field. We pair each entry's self-declared
 * `type:` with the nearest `ui:` literal that follows it (within the same entry,
 * before the next `type:`), so it is robust against field ORDER.
 */
export function parseReactTypes(registryText: string): Set<string> {
  const out = new Set<string>();
  const lines = registryText.split('\n');
  let inDefs = false;
  // Track the current TOP-LEVEL entry: at brace depth 1 inside nodeDefinitions a
  // `type:`/`ui:` field belongs to the same entry, in ANY order. We buffer both
  // and pair them when the entry closes (depth drops back to 1).
  let depth = 0;
  let entryType: string | null = null;
  let entryUi: string | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? '';
    if (!inDefs) {
      if (/export const nodeDefinitions/.test(line)) {
        inDefs = true;
        depth += (line.match(/\{/g)?.length ?? 0) - (line.match(/\}/g)?.length ?? 0);
      }
      continue;
    }
    const before = depth;
    // An entry FIELD lives at depth 2 (inside `{ nodeDefinitions { entry { ... } } }`
    // -> the object literal is depth 1, the entry body is depth 2). Capture before
    // mutating depth so a same-line field is attributed to its current entry.
    const t = line.match(/^\s*type:\s*'([^']+)'/);
    if (t?.[1]) entryType = t[1];
    const u = line.match(/^\s*ui:\s*'([^']+)'/);
    if (u?.[1]) entryUi = u[1];

    depth += (line.match(/\{/g)?.length ?? 0) - (line.match(/\}/g)?.length ?? 0);

    // Entry closed: we dropped from an entry body (depth 2) back to the object
    // body (depth 1). Pair and reset.
    if (before >= 2 && depth <= 1 && entryType) {
      if (entryUi === 'react') out.add(entryType);
      entryType = null;
      entryUi = null;
    }
    // Left the nodeDefinitions object entirely.
    if (depth <= 0) break;
  }
  return out;
}

/**
 * The set of types NodeWrapper ACTUALLY renders with a bespoke component. Two
 * sources, mirroring the component:
 *   • the SCHEMATIC_TYPES array's `switch (node.type)` cases, and
 *   • the renderNodeContent `switch (node.type)` cases (effect/multiplier/recorder).
 * Every `case '<type>':` literal inside either switch is a bespoke branch.
 */
export function parseBespokeRendered(wrapperText: string): Set<string> {
  const out = new Set<string>();
  for (const m of wrapperText.matchAll(/case\s+'([^']+)'\s*:/g)) out.add(m[1] ?? '');
  return out;
}

// ----------------------------------------------------------------------------
// The pure gate — model -> findings. This is what the unit test exercises.
// ----------------------------------------------------------------------------

export function evaluate(model: CouplingModel): Finding[] {
  const findings: Finding[] = [];
  const known = new Set(model.nodeTypes);

  for (const [type, line] of model.registryTypes) {
    if (!known.has(type)) findings.push({ where: `${P.registry}:${line}`, message: `nodeDefinitions has '${type}', which is not a NodeType (types.ts)` });
  }
  for (const type of model.bespokeRendered) {
    if (!known.has(type)) findings.push({ where: P.wrapper, message: `NodeWrapper has a branch for '${type}', which is not a NodeType: no node can be one` });
  }

  for (const type of model.nodeTypes) {
    if (!model.registryTypes.has(type)) {
      findings.push({
        where: P.registry,
        message: `NodeType '${type}' has NO nodeDefinitions entry (registry.ts)`,
      });
    }

    const isReact = model.reactTypes.has(type);
    const isRendered = model.bespokeRendered.has(type);
    if (isReact && !isRendered) {
      findings.push({
        where: `${P.registry}`,
        message:
          `nodeDefinitions['${type}'].ui is 'react' but NodeWrapper has NO bespoke ` +
          `branch for it (set ui:'auto', or add the bespoke branch)`,
      });
    } else if (!isReact && isRendered) {
      findings.push({
        where: `${P.wrapper}`,
        message:
          `NodeWrapper renders '${type}' with a bespoke branch but ` +
          `nodeDefinitions['${type}'].ui is NOT 'react' ` +
          `(set ui:'react' on the def to match)`,
      });
    }
  }

  return findings;
}

// ----------------------------------------------------------------------------
// run() — read the real tree, build the model, evaluate.
// ----------------------------------------------------------------------------

async function readText(rel: string): Promise<string | null> {
  try {
    return await Bun.file(resolve(rel)).text();
  } catch {
    return null;
  }
}

export async function run(): Promise<CheckResult> {
  const [typesText, registryText, wrapperText] = await Promise.all([
    readText(P.types),
    readText(P.registry),
    readText(P.wrapper),
  ]);

  if (!typesText || !registryText || !wrapperText) {
    return {
      id,
      name,
      status: 'fail',
      detail: `could not read one of: ${Object.values(P).join(', ')}`,
    };
  }

  const model: CouplingModel = {
    nodeTypes: parseNodeTypes(typesText),
    registryTypes: parseRegistryTypes(registryText),
    reactTypes: parseReactTypes(registryText),
    bespokeRendered: parseBespokeRendered(wrapperText),
  };

  // Guard against a parser that silently found nothing (a refactor changed the
  // shapes): that itself is drift the gate must surface, not pass over.
  const parseGaps: string[] = [];
  if (model.nodeTypes.length === 0) parseGaps.push(`no NodeType union parsed from ${P.types}`);
  if (model.registryTypes.size === 0) parseGaps.push(`no nodeDefinitions entries parsed from ${P.registry}`);
  if (model.reactTypes.size === 0) parseGaps.push(`no ui:'react' nodeDefinitions parsed from ${P.registry}`);
  if (model.bespokeRendered.size === 0) parseGaps.push(`no bespoke render branches parsed from ${P.wrapper}`);

  if (parseGaps.length > 0) {
    return {
      id,
      name,
      status: 'fail',
      detail: ['node-registry parser found nothing to check (source shape changed?):', ...parseGaps].join('\n'),
      fix: 'update scripts/oj/checks/node-registry.ts parsers to the new source shape',
    };
  }

  const findings = evaluate(model);

  if (findings.length === 0) {
    return {
      id,
      name,
      status: 'pass',
      detail: `${model.nodeTypes.length} NodeTypes agree across types.ts, registry.ts and NodeWrapper`,
    };
  }

  const detail = [
    `${findings.length} coupling finding(s) across ${model.nodeTypes.length} NodeTypes:`,
    ...findings.map((f) => `  ${f.where} — ${f.message}`),
  ].join('\n');

  return {
    id,
    name,
    status: 'fail',
    detail,
    fix: 'make the NodeType union, nodeDefinitions (with its ui) and the branches of NodeWrapper agree.',
  };
}
