// scripts/oj/__tests__/node-registry.test.ts — the node-registry coupling gate's
// core logic. Drives the PURE `evaluate(model)` with synthetic models (a correct
// one passes; one that disagrees is flagged) and exercises the parsers on
// minimal source snippets. Also asserts that the real tree passes.

import { test, expect } from 'bun:test';
import {
  evaluate,
  parseNodeTypes,
  parseRegistryTypes,
  parseReactTypes,
  parseBespokeRendered,
  run,
  type CouplingModel,
} from '../checks/node-registry';

/** A fully-coherent model — every assertion is satisfied. */
function correctModel(): CouplingModel {
  return {
    nodeTypes: ['looper', 'amplifier', 'add'],
    registryTypes: new Map([
      ['looper', 10],
      ['amplifier', 20],
      ['add', 30],
    ]),
    // Single source: the nodeDefinitions whose `ui` field is 'react'.
    reactTypes: new Set(['looper', 'amplifier']),
    bespokeRendered: new Set(['looper', 'amplifier']),
  };
}

test('evaluate PASSES a fully-coherent model (no findings)', () => {
  expect(evaluate(correctModel())).toEqual([]);
});

test('evaluate FLAGS a NodeType with no nodeDefinitions entry', () => {
  const m = correctModel();
  m.registryTypes = new Map([['amplifier', 20]]); // drop `looper` + `add`
  const findings = evaluate(m);
  expect(findings.some((f) => f.message.includes("'looper' has NO nodeDefinitions entry"))).toBe(true);
});

test('evaluate FLAGS ui:react-vs-NodeWrapper disagreement (rendered but ui not react)', () => {
  const m = correctModel();
  m.reactTypes = new Set(['looper']); // amplifier's def.ui is NOT 'react'
  m.bespokeRendered = new Set(['looper', 'amplifier', 'add']); // but add IS rendered
  const findings = evaluate(m);
  // amplifier: rendered but def.ui not react
  expect(findings.some((f) => f.message.includes("renders 'amplifier'") && f.message.includes("ui is NOT 'react'"))).toBe(true);
  // add: rendered but def.ui not react
  expect(findings.some((f) => f.message.includes("renders 'add'"))).toBe(true);
});

test("evaluate FLAGS a def.ui:'react' that NodeWrapper does not render (the old 'instrument' mis-declaration)", () => {
  const m = correctModel();
  m.nodeTypes = ['looper', 'amplifier', 'add', 'instrument'];
  m.registryTypes.set('instrument', 40);
  m.reactTypes = new Set(['looper', 'amplifier', 'instrument']);
  m.bespokeRendered = new Set(['looper', 'amplifier']);
  const findings = evaluate(m);
  expect(
    findings.some(
      (f) => f.message.includes("nodeDefinitions['instrument'].ui is 'react'") && f.message.includes('NO bespoke'),
    ),
  ).toBe(true);
});

test('evaluate FLAGS a definition or a branch for a type that is no card', () => {
  const m = correctModel();
  m.registryTypes.set('sampler', 50);
  m.bespokeRendered.add('recorder');
  expect(evaluate(m).map((f) => f.where)).toEqual(['src/engine/registry.ts:50', 'src/components/Nodes/NodeWrapper.tsx']);
});

// ---------------------------------------------------------------------------
// Parsers
// ---------------------------------------------------------------------------

test('parseNodeTypes reads the NodeType union literals', () => {
  const src = `export type NodeType =\n  | 'keyboard'\n  | 'looper' // a player's own, looped\n  | 'add';\n`;
  expect(new Set(parseNodeTypes(src))).toEqual(new Set(['keyboard', 'looper', 'add']));
});

test('parseRegistryTypes reads each entry self-declared type with its line', () => {
  const src = [
    'export const nodeDefinitions = {',
    '  looper: {',
    "    type: 'looper',",
    '  },',
    '};',
  ].join('\n');
  const m = parseRegistryTypes(src);
  expect(m.get('looper')).toBe(3);
});

test("parseReactTypes reads each entry's ui:'react' from nodeDefinitions (the single source)", () => {
  const src = [
    'export const nodeDefinitions = {',
    '  looper: {',
    "    type: 'looper',",
    "    ui: 'react',",
    '  },',
    "  'midi-visual': {",
    "    type: 'midi-visual',",
    "    ui: 'auto',",
    '  },',
    '};',
  ].join('\n');
  expect(parseReactTypes(src)).toEqual(new Set(['looper']));
});

test('parseReactTypes pairs ui to its entry regardless of field order', () => {
  const src = [
    'export const nodeDefinitions = {',
    '  effect: {',
    "    ui: 'react',",
    "    type: 'effect',",
    '  },',
    '};',
  ].join('\n');
  expect(parseReactTypes(src)).toEqual(new Set(['effect']));
});

test('parseBespokeRendered reads switch case literals', () => {
  const src = `switch (node.type) { case 'looper': return x; case 'effect': return y; }`;
  expect(parseBespokeRendered(src)).toEqual(new Set(['looper', 'effect']));
});

test('run() on the real tree passes', async () => {
  const res = await run();
  expect(res.status).toBe('pass');
  expect(res.id).toBe('node-registry');
});
