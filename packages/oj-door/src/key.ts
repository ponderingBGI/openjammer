/**
 * The key by which a page knows this computer's door again. A name proves
 * nothing, and any program here can listen at a free port, so a page that
 * was told "always" wants its greeting signed. The port is signed too, so
 * another program cannot pass on a signature it was given.
 */

import { createPrivateKey, createPublicKey, generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { greetingText, type Greeting } from '../../../src/ai/doorWire';

/** One key for every agent of this person: only their own account can read it. */
export const KEY_FILE = join(homedir(), '.openjammer', 'door-key.pem');

/** The key in `file`, made on first use. Where it cannot be kept it is new each time, and the person is asked each time. */
export function doorKey(file = KEY_FILE): KeyObject {
    const kept = readKey(file);
    if (kept) return kept;
    const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    try {
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, privateKey.export({ type: 'pkcs8', format: 'pem' }), { flag: 'wx', mode: 0o600 });
        return privateKey;
    } catch (error) {
        // Another agent, started at the same moment, may have made it first.
        const theirs = readKey(file);
        if (!theirs) console.error('[openjammer] the key could not be kept:', error);
        return theirs ?? privateKey;
    }
}

function readKey(file: string): KeyObject | null {
    try {
        return createPrivateKey(readFileSync(file));
    } catch {
        return null;
    }
}

/** What a page checks: the public key, and the greeting signed with the private one. */
export function prove(key: KeyObject, greeting: Greeting): { key: string; signature: string } {
    return {
        key: createPublicKey(key).export({ type: 'spki', format: 'der' }).toString('base64'),
        signature: sign('sha256', Buffer.from(greetingText(greeting)), { key, dsaEncoding: 'ieee-p1363' }).toString('base64'),
    };
}
