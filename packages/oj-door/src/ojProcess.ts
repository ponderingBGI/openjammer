/**
 * Headless `oj serve` process discovery and lifecycle management:
 * finds the `oj` engine binary, ensures a `.oj` patch file exists, attaches
 * to an already-served `<patch>.ws` door when present, or spawns a pure-headless
 * `oj serve <patch> --ws 127.0.0.1:0` (no GUI, no sound card required) with
 * deterministic cleanup on close.
 */

import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { WebSocket } from 'ws';
import { CoreSession, type SocketLike } from '../../../src/core/CoreSession';

const STARTER_PATCH = [
    'node clock ctl.transport bpm=120 autoplay=0',
    'node out audio.out',
    '',
].join('\n');

/** Wrap `ws` client as a `SocketLike` for `CoreSession` in Node/Bun. */
export function wsSocket(url: string): SocketLike {
    const ws = new WebSocket(url);
    const adapter: SocketLike = {
        get readyState() {
            return ws.readyState;
        },
        onopen: null,
        onmessage: null,
        onclose: null,
        onerror: null,
        send: (data: string) => ws.send(data),
        close: () => ws.close(),
    };
    ws.on('open', () => adapter.onopen?.({}));
    ws.on('message', (data) => adapter.onmessage?.({ data: typeof data === 'string' ? data : data.toString('utf8') }));
    ws.on('close', () => adapter.onclose?.({}));
    ws.on('error', (err) => adapter.onerror?.(err));
    return adapter;
}

/** Locate the `oj` engine binary across explicit arg, env var, repo targets, home dir, and PATH. */
export function findOjBinary(explicit?: string): string | null {
    const ext = process.platform === 'win32' ? '.exe' : '';
    const candidates = [
        explicit,
        process.env.OJ_BIN,
        process.env.OJ_BINARY,
        join(process.cwd(), 'core', 'target', 'release', `oj${ext}`),
        join(process.cwd(), 'core', 'target', 'debug', `oj${ext}`),
        join(homedir(), '.openjammer', `oj${ext}`),
    ].filter((one): one is string => Boolean(one));

    for (const candidate of candidates) {
        if (existsSync(candidate)) return resolve(candidate);
    }

    const which = spawnSync(process.platform === 'win32' ? 'where' : 'which', [`oj${ext}`], { encoding: 'utf8' });
    if (which.status === 0) {
        const first = which.stdout.split(/\r?\n/).find((line) => line.trim().length > 0)?.trim();
        if (first && existsSync(first)) return first;
    }
    return null;
}

/** Ensure `<patchPath>` exists on disk, initializing a minimal starter patch if new. */
export function ensurePatchFile(patchPath: string): string {
    const abs = resolve(patchPath);
    if (!existsSync(abs)) {
        mkdirSync(dirname(abs), { recursive: true });
        writeFileSync(abs, STARTER_PATCH, 'utf8');
    }
    return abs;
}

function readDoorFile(patchPath: string): [url: string, word: string] | null {
    const wsFile = `${patchPath}.ws`;
    if (!existsSync(wsFile)) return null;
    try {
        const text = readFileSync(wsFile, 'utf8').trim();
        const parts = text.split(/\s+/);
        if (parts.length >= 2 && parts[0]!.startsWith('ws://')) return [parts[0]!, parts[1]!];
    } catch {
        // File may be mid-write.
    }
    return null;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export interface HeadlessEngine {
    patchPath: string;
    session: CoreSession;
    /** Whether we spawned `oj serve` ourselves (and must stop it on close). */
    owned: boolean;
    close: () => Promise<void>;
}

/**
 * Connect to an already-running `oj serve` door for `patchPath`, or spawn a
 * fresh pure-headless `oj serve <patchPath> --ws 127.0.0.1:0` (no audio device).
 */
export async function openHeadlessEngine(
    patchPath: string,
    opts: { ojBin?: string; kindsDirs?: readonly string[]; timeoutMs?: number } = {},
): Promise<HeadlessEngine> {
    const absPatch = ensurePatchFile(patchPath);
    const timeoutMs = opts.timeoutMs ?? 25_000;

    // 1. Try attaching to an existing `<patch>.ws` daemon first for instant warm turnaround.
    const existing = readDoorFile(absPatch);
    if (existing) {
        const [url, word] = existing;
        const session = new CoreSession({ url, word, socket: wsSocket, reconnect: false });
        try {
            await session.connect();
            return {
                patchPath: absPatch,
                session,
                owned: false,
                close: async () => {
                    session.close();
                },
            };
        } catch {
            session.close();
            // Stale `.ws` file; fall through and spawn a fresh engine.
        }
    }

    // 2. Spawn pure-headless `oj serve` (no `--play`, no `--device` => zero sound card dependency).
    const oj = findOjBinary(opts.ojBin);
    if (!oj) {
        throw new Error(
            'Could not find the `oj` engine binary. Pass `--oj /path/to/oj`, set `OJ_BIN`, put `oj` on PATH, or build it with `cd core && cargo build -p oj --release`.',
        );
    }

    const args = ['serve', absPatch, '--ws', '127.0.0.1:0', '--device', 'null', '--latency', '40', '--muted'];
    for (const dir of opts.kindsDirs ?? []) args.push('--kinds', resolve(dir));

    const prebuilt =
        process.env.OJ_PREBUILT
        ?? [
            join(dirname(oj), 'prebuilt'),
            join(homedir(), '.openjammer', 'prebuilt'),
            join(process.cwd(), 'core', 'prebuilt'),
        ].find((dir) => existsSync(join(dir, 'index')));

    const stderrChunks: string[] = [];
    const exitState: { done: boolean; code: number | null; signal: NodeJS.Signals | null } = { done: false, code: null, signal: null };
    const child: ChildProcess = spawn(oj, args, {
        cwd: dirname(absPatch),
        stdio: ['ignore', 'ignore', 'pipe'],
        env: {
            ...process.env,
            OJ_FOREGROUND: process.env.OJ_FOREGROUND ?? '1',
            ...(prebuilt ? { OJ_PREBUILT: prebuilt } : {}),
        },
    });
    child.stderr?.on('data', (chunk: Buffer) => {
        if (stderrChunks.length < 32) stderrChunks.push(chunk.toString('utf8'));
    });
    child.once('exit', (code, signal) => {
        exitState.done = true;
        exitState.code = code;
        exitState.signal = signal;
    });

    const deadline = Date.now() + timeoutMs;
    let door: [string, string] | null = null;
    while (Date.now() < deadline) {
        if (exitState.done) {
            const detail = stderrChunks.join('').trim();
            throw new Error(`oj serve exited before opening (${exitState.code ?? exitState.signal})${detail ? `: ${detail}` : ''}`);
        }
        door = readDoorFile(absPatch);
        if (door) {
            const session = new CoreSession({ url: door[0], word: door[1], socket: wsSocket, reconnect: false });
            try {
                await session.connect();
                return {
                    patchPath: absPatch,
                    session,
                    owned: true,
                    close: async () => {
                        try {
                            if (session.status === 'live') await session.request('stop');
                        } catch {
                            // Ignore teardown race.
                        }
                        session.close();
                        if (!exitState.done) {
                            child.kill('SIGTERM');
                            await sleep(150);
                            if (!exitState.done) child.kill('SIGKILL');
                        }
                    },
                };
            } catch {
                session.close();
            }
        }
        await sleep(30);
    }

    child.kill('SIGTERM');
    const detail = stderrChunks.join('').trim();
    throw new Error(`Timed out waiting for headless oj serve on ${absPatch}${detail ? `: ${detail}` : ''}`);
}
