/**
 * A stand-in generator for tests on a real engine: a kind `test.picture`
 * whose worker is a few lines of Python, reaching nothing outside. It takes
 * `prompt`, `take` and `pause` (seconds in all; eight when the words say
 * "slowly", long enough to stop by hand), says the words a real
 * generator says (`starting`, `asking`, `making`, `fetching`) a quarter of
 * `pause` apart, and draws a 96 x 64 picture whose colour follows the words
 * and the take. It says `sends example` and `costs attempt`, as a paid kind
 * would, so the card's hover has something to say.
 *
 * `test.refs` says neither. In a served patch both wait for a press (`make
 * <node>` at them or above them): every worker's job does, `costs` or not.
 * Only a job that runs in the sandbox runs by itself.
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const STAND_IN_KIND = 'test.picture';

/** The same stand-in with reference pictures, `image` and `image2`, which tint what it draws; it says no `costs`, and waits for a press all the same. */
export const STAND_IN_REFS_KIND = 'test.refs';

const manifest = (kind: string, images: number, costs: boolean) => [
    `kind ${kind}`,
    'clock job',
    'worker python3 -B -E -s worker.py',
    ...(costs ? ['sends example', 'costs attempt'] : []),
    'in  prompt value text default=""',
    'in  take   value default=1 min=0 max=1000',
    'in  pause  value default=0.4 min=0 max=60 unit=s',
    ...Array.from({ length: images }, (_, i) => `in  image${i ? i + 1 : ''} value picture`),
    'out picture value picture',
    'out said    value text',
    '',
].join('\n');

const WORKER = String.raw`import struct, sys, time, zlib
def say(line):
    sys.stdout.buffer.write(line.encode() + b"\n"); sys.stdout.buffer.flush()
stdin = sys.stdin.buffer
while True:
    if not stdin.readline():
        break
    inputs = {}
    while True:
        words = stdin.readline().split()
        if words == [b"end"]:
            break
        _, port, kind, size = words
        inputs[port.decode()] = stdin.read(int(size) + 1)[:-1]
    prompt = inputs["prompt"].decode()
    pause, take = float(inputs["pause"]), float(inputs["take"])
    if "slowly" in prompt:
        pause = 8.0
    for amount, word in ((0.05, "starting"), (0.2, "asking"), (0.5, "making"), (0.9, "fetching")):
        say("progress %g %s" % (amount, word))
        time.sleep(pause / 4)
    hue = (zlib.crc32(prompt.encode()) + int(take) * 47) % 256
    given = []
    for port in ("image", "image2"):
        image = inputs.get(port, b"")
        if len(image) > 16:
            w0, h0 = struct.unpack("<II", image[:8])
            hue = (hue + image[16] + image[17]) % 256
            given.append("%dx%d" % (w0, h0))
    w, h = 96, 64
    rows = bytearray()
    for y in range(h):
        for x in range(w):
            rows += bytes([(hue + x) % 256, (128 + y * 2) % 256, (255 - hue + x // 2) % 256, 255])
    pic = struct.pack("<IIII", w, h, 1, 0) + bytes(rows)
    said = ("%s, take %g%s" % (prompt, take, (" from " + " and ".join(given)) if given else "")).encode()
    out = sys.stdout.buffer
    out.write(b"out picture picture %d\n" % len(pic) + pic + b"\n")
    out.write(b"out said text %d\n" % len(said) + said + b"\n")
    out.write(b"done\n"); out.flush()
`;

/**
 * Write the kind into `<dir>/kinds/test.picture`, the kinds folder beside a
 * patch in `dir`; with `refs`, `test.refs` instead, which takes two reference pictures.
 */
export function writeStandInKind(dir: string, refs = false): string {
    const kind = refs ? STAND_IN_REFS_KIND : STAND_IN_KIND;
    const folder = join(dir, 'kinds', kind);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'kind.oj'), manifest(kind, refs ? 2 : 0, !refs));
    writeFileSync(join(folder, 'worker.py'), WORKER);
    writeFileSync(join(folder, 'README.md'), 'A stand-in generator for the tests: it draws a gradient, slowly, and reaches nothing outside.\n');
    return folder;
}
