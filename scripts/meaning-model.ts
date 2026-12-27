/**
 * Fetches the table the search by meaning reads (`src/ai/meaning`) and lays it
 * out for it: `public/meaning/`. It is bekko-static-embedding-v1 by Yuichi
 * Tateno (hotchpotch), MIT, in 40 languages, its rows cut to 128 numbers of a
 * byte each. One revision, checked by its hash. Too large for the repository:
 * without it the search finds by name alone.
 */

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const OUT = join(import.meta.dir, '../public/meaning');
const FROM = 'https://huggingface.co/hotchpotch/bekko-static-embedding-v1/resolve/c18167b8f244c1bc6de21ce9b710bac8a29c4615';
const FILES = { table: ['onnx/model_int8_dim128.onnx', 'b848886b593c3b00e99815482ac1e963f93f194ed087390c2ee769d14206e1ab'], words: ['tokenizer.json', '308823060352e35bf9fff6b42ef343f31cc68fa800e284568cc44e9cc0f70a73'] } as const;

const TRIES = 3;
async function fetched([file, hash]: readonly [string, string], tries = TRIES): Promise<Uint8Array> {
    const answer = await fetch(`${FROM}/${file}`).catch((error: unknown) => (tries > 1 ? undefined : Promise.reject(error)));
    if ((!answer || answer.status >= 500) && tries > 1) {
        await new Promise((resolve) => setTimeout(resolve, 5000));
        return fetched([file, hash], tries - 1);
    }
    if (!answer) throw new Error(`${file}: no answer`);
    if (!answer.ok) throw new Error(`${file}: ${answer.status}`);
    const bytes = new Uint8Array(await answer.arrayBuffer());
    const found = createHash('sha256').update(bytes).digest('hex');
    if (found !== hash) throw new Error(`${file} is another than it was: ${found}`);
    return bytes;
}

/** The fields of a protobuf message, each a number or bytes. */
function* fields(bytes: Uint8Array): Generator<[field: number, value: number | Uint8Array]> {
    let at = 0;
    const number = () => {
        let [n, times] = [0, 1];
        for (;;) {
            const byte = bytes[at++]!;
            n += (byte & 127) * times;
            if (byte < 128) return n;
            times *= 128;
        }
    };
    while (at < bytes.length) {
        const key = number();
        const [field, wire] = [key >>> 3, key & 7];
        if (wire === 0) yield [field, number()];
        else {
            const long = wire === 2 ? number() : wire === 5 ? 4 : 8;
            yield [field, bytes.subarray(at, at + long)];
            at += long;
        }
    }
}
const all = (bytes: Uint8Array, field: number) => [...fields(bytes)].flatMap(([one, value]) => (one === field && value instanceof Uint8Array ? [value] : []));

if (existsSync(join(OUT, 'rows.i8')) && !process.argv.includes('--again')) process.exit(0);
const [table, words] = await Promise.all([fetched(FILES.table), fetched(FILES.words)]);
// ModelProto.graph (7), GraphProto.initializer (5), TensorProto.name (8) and .raw_data (9).
const tensors = new Map(all(all(table, 7)[0]!, 5).map((tensor) => [new TextDecoder().decode(all(tensor, 8)[0]), all(tensor, 9)[0]!]));
const pieces: string[] = [];
for (const [piece, n] of Object.entries((JSON.parse(new TextDecoder().decode(words)) as { model: { vocab: Record<string, number> } }).model.vocab)) pieces[n] = piece;
const [rows, scales] = [tensors.get('embedding_int8')!, tensors.get('row_scales')!];
if (rows.length % pieces.length || scales.length !== pieces.length * 4 || pieces.some((piece) => piece.includes('\n'))) throw new Error('the table is laid out otherwise');
mkdirSync(OUT, { recursive: true });
writeFileSync(join(OUT, 'pieces.txt'), pieces.join('\n'));
writeFileSync(join(OUT, 'scales.f32'), scales);
writeFileSync(join(OUT, 'rows.i8'), rows);
console.log(`[meaning] ${pieces.length} pieces of ${rows.length / pieces.length} numbers`);
