/**
 * What a page of Openjammer and the door for outside agents
 * (`packages/oj-door`) say to each other: JSON text frames over a WebSocket
 * on this computer. The door listens and the page connects, because a page
 * cannot listen. Plain data and types, read by both sides.
 *
 * The page says hello, and the door answers with the agent's name. The agent
 * is let in when the page says `in`; until then the door sends no call, and
 * the page would refuse one.
 */

import type { AskTool } from './ask/toolbox';

/** Each agent session starts a door of its own, on the first of these that is free. */
export const DOOR_PORTS: readonly number[] = [47800, 47801, 47802, 47803, 47804, 47805, 47806, 47807];

export const DOOR_VERSION = 1;

/** The code a page closes with when the person said no, or stopped the agent. */
export const TURNED_AWAY = 4001;

export type FromPage =
    /** First. `tools` is what this page can do, which may be newer than the door the person once installed. `nonce` is new for each connection. */
    | { hello: 'openjammer'; version: number; nonce: string; page: { title: string; desktop: boolean }; tools: readonly AskTool[] }
    /** The person let the agent in. */
    | { in: true }
    /** The person came to this page: of several, it is the one the agent works on. */
    | { focus: true }
    | { id: number; ok: boolean; text: string };

export type FromDoor =
    /** The answer to hello. `run` is new each time a door starts, so a page knows it again after a reload. `proof` signs `greetingText`. */
    | { door: number; run: string; agent: { name: string }; proof: { key: string; signature: string } }
    /** The agent wants to do something and is not let in yet: ask the person. */
    | { knock: true }
    | { id: number; tool: string; args: Record<string, unknown> }
    /** The agent no longer waits for this call: do not start it. */
    | { drop: number };

export interface Greeting {
    port: number;
    nonce: string;
    run: string;
    name: string;
}

/** What a door signs: only the one that holds the key, at this port, for this connection, can. */
export function greetingText({ port, nonce, run, name }: Greeting): string {
    return JSON.stringify(['openjammer agent', port, nonce, run, name]);
}

/** One frame as an object, or null for anything else. */
export function readFrame(data: unknown): Record<string, unknown> | null {
    if (typeof data !== 'string') return null;
    try {
        const frame: unknown = JSON.parse(data);
        return frame && typeof frame === 'object' && !Array.isArray(frame) ? (frame as Record<string, unknown>) : null;
    } catch {
        return null;
    }
}
