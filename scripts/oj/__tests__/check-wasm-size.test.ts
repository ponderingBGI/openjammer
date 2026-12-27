import { describe, expect, test } from 'bun:test';
import {
    analyzeWasmBytes,
    formatWasmSizeMarkdown,
    parsePositiveInt,
    parseRequiredPath,
    parseWasmSections,
} from '../../perf/check-wasm-size';

/** Build a tiny valid WASM binary with a Type, Code, and custom "name" section. */
function makeMinimalWasm(codePayloadSize: number): Uint8Array {
    const header = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00];
    const typeSection = [0x01, 0x04, 0x01, 0x60, 0x00, 0x00];
    // Encode codePayloadSize as LEB128
    const sizeBytes: number[] = [];
    let v = codePayloadSize;
    do {
        let byte = v & 0x7f;
        v >>>= 7;
        if (v !== 0) byte |= 0x80;
        sizeBytes.push(byte);
    } while (v !== 0);
    const codePayload = new Array<number>(codePayloadSize).fill(0x0b);
    const codeSection = [0x0a, ...sizeBytes, ...codePayload];
    const customName = [0x04, 0x6e, 0x61, 0x6d, 0x65, 0x00, 0x01]; // "name" + 2 bytes
    const customSection = [0x00, customName.length, ...customName];
    return new Uint8Array([...header, ...typeSection, ...codeSection, ...customSection]);
}

describe('check-wasm-size', () => {
    test('parses standard and custom WASM sections accurately', () => {
        const wasm = makeMinimalWasm(256);
        const sections = parseWasmSections(wasm);
        expect(sections).toEqual([
            { id: 1, name: 'type', bytes: 4 },
            { id: 10, name: 'code', bytes: 256 },
            { id: 0, name: 'custom:name', bytes: 7 },
        ]);
    });

    test('rejects non-WASM binaries and truncated sections', () => {
        expect(() => parseWasmSections(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]))).toThrow();
        expect(() => parseWasmSections(new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, 0x0a, 0x50, 0x00]))).toThrow();
    });

    test('evaluates raw and gzip size budgets and renders Markdown report', () => {
        const wasm = makeMinimalWasm(512);
        const pass = analyzeWasmBytes(wasm, '/tmp/oj_web.wasm', 10_000, 5_000);
        expect(pass.schema).toBe('openjammer.perf.wasm-size.v1');
        expect(pass.ok).toBe(true);
        expect(pass.raw_bytes).toBe(wasm.byteLength);
        expect(pass.raw_headroom_bytes).toBe(10_000 - wasm.byteLength);
        expect(pass.sections[0]!.name).toBe('code');
        expect(formatWasmSizeMarkdown(pass)).toContain('PASS');

        const fail = analyzeWasmBytes(wasm, '/tmp/oj_web.wasm', 200, 5_000);
        expect(fail.ok).toBe(false);
        expect(fail.raw_headroom_bytes).toBeLessThan(0);
        expect(formatWasmSizeMarkdown(fail)).toContain('OVER BUDGET');
    });

    test('validates CLI flags strictly', () => {
        expect(parsePositiveInt('1800000', '--max-raw')).toBe(1_800_000);
        expect(() => parsePositiveInt('0', '--max-raw')).toThrow();
        expect(() => parsePositiveInt('abc', '--max-raw')).toThrow();
        expect(parseRequiredPath('/tmp/out.json', '--json')).toBe('/tmp/out.json');
        expect(() => parseRequiredPath(undefined, '--json')).toThrow();
        expect(() => parseRequiredPath('--build', '--json')).toThrow();
    });
});
