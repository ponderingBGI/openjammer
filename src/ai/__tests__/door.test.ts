import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DOOR_PORTS, greetingText } from '../doorWire';

const runAskTool = vi.hoisted(() => vi.fn());
vi.mock('../ask/runTool', () => ({ runAskTool }));

type Sign = (greeting: Parameters<typeof greetingText>[0]) => Promise<{ key: string; signature: string }>;

/** A key as a door holds one, and how it signs a greeting. */
async function holdKey(): Promise<Sign> {
    const algorithm = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' };
    const { privateKey, publicKey } = await crypto.subtle.generateKey(algorithm, true, ['sign', 'verify']);
    const base64 = (bytes: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(bytes)));
    const key = base64(await crypto.subtle.exportKey('spki', publicKey));
    return async (greeting) => ({ key, signature: base64(await crypto.subtle.sign(algorithm, privateKey, new TextEncoder().encode(greetingText(greeting)))) });
}

/** The program of an agent, as far as a page can tell. */
class FakeSocket {
    static OPEN = 1;
    static all: FakeSocket[] = [];
    readyState = 0;
    sent: Record<string, unknown>[] = [];
    closedWith: number | undefined;
    onopen?: () => void;
    onmessage?: (event: { data: string }) => void;
    onclose?: () => void;
    readonly port: number;
    constructor(url: string) {
        expect(new URL(url).hostname).toBe('127.0.0.1');
        this.port = Number(new URL(url).port);
        FakeSocket.all.push(this);
    }
    send(text: string) {
        this.sent.push(JSON.parse(text) as Record<string, unknown>);
    }
    close(code?: number) {
        this.closedWith = code;
        this.readyState = 3;
        this.onclose?.();
    }
    /** Nobody listens at this port. */
    fail() {
        this.readyState = 3;
        this.onclose?.();
    }
    async greet(name = 'Claude', run = 'run-1', proof?: Sign) {
        this.readyState = 1;
        this.onopen?.();
        await settle();
        this.hear({ door: 1, run, agent: { name }, proof: await proof?.({ port: this.port, nonce: this.sent[0]!.nonce as string, run, name }) });
        await settle();
    }
    hear(frame: object) {
        this.onmessage?.({ data: JSON.stringify(frame) });
    }
}

/** Until nothing waits any more, the asks' own chunk included. */
async function settle() {
    await vi.advanceTimersByTimeAsync(0);
    await vi.dynamicImportSettled();
    await vi.advanceTimersByTimeAsync(0);
}
const at = (port: number) => FakeSocket.all.filter((socket) => socket.port === port).at(-1)!;

describe('the page and an outside agent', () => {
    let door: typeof import('../door');

    beforeEach(async () => {
        vi.useFakeTimers();
        vi.resetModules();
        FakeSocket.all = [];
        vi.stubGlobal('WebSocket', FakeSocket);
        vi.stubGlobal('BroadcastChannel', undefined);
        localStorage.clear();
        sessionStorage.clear();
        window.history.replaceState(null, '', '/');
        runAskTool.mockReset().mockResolvedValue({ ok: true, text: 'Done.', touched: ['bass'] });
        door = await import('../door');
    });
    afterEach(() => {
        door.stop();
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });

    it('connects to nothing until the person asks for it', async () => {
        door.startDoor();
        await vi.advanceTimersByTimeAsync(120_000);
        expect(FakeSocket.all).toEqual([]);
        expect(door.useDoor.getState().state).toBe('off');
    });

    it('finds the agent the person asks for, and lets it do nothing before a yes', async () => {
        door.lookForAgents();
        await settle();
        expect(FakeSocket.all.map((socket) => socket.port)).toEqual(DOOR_PORTS);
        expect(door.useDoor.getState().state).toBe('looking');
        for (const socket of FakeSocket.all.slice(1)) socket.fail();
        const agent = at(47800);
        await agent.greet();
        expect(agent.sent[0]).toMatchObject({ hello: 'openjammer', version: 1 });
        // Writing a node works in the desktop app only.
        expect((agent.sent[0]!.tools as { name: string }[]).map(({ name }) => name)).not.toContain('write_node');
        expect(door.useDoor.getState()).toMatchObject({ state: 'asking', asking: { port: 47800, name: 'Claude' }, agents: [] });

        agent.hear({ id: 1, tool: 'edit', args: { lines: 'del lead' } });
        await settle();
        expect(runAskTool).not.toHaveBeenCalled();
        expect(agent.sent.at(-1)).toMatchObject({ id: 1, ok: false });

        door.letIn(false);
        expect(agent.sent.at(-1)).toEqual({ in: true });
        expect(door.useDoor.getState()).toMatchObject({ state: 'open', asking: null, agents: [{ port: 47800, name: 'Claude' }] });
        agent.hear({ id: 2, tool: 'edit', args: { lines: 'node bass osc.saw' } });
        await settle();
        expect(runAskTool).toHaveBeenCalledWith('edit', { lines: 'node bass osc.saw' }, { label: 'Claude' });
        expect(agent.sent.at(-1)).toEqual({ id: 2, ok: true, text: 'Done.' });
        expect(localStorage.length).toBe(0);
    });

    it('comes by an agent\'s link: that port only, and the address is clean again', async () => {
        window.history.replaceState(null, '', '/?core=web#agent=47803');
        door.startDoor();
        await settle();
        expect(FakeSocket.all.map((socket) => socket.port)).toEqual([47803]);
        expect(window.location.href).toMatch(/\/\?core=web$/);
        await at(47803).greet();
        expect(door.useDoor.getState().state).toBe('asking');
    });

    it('in the desktop app is there for any agent, and asks once it knocks', async () => {
        window.history.replaceState(null, '', '/?core=1&desktop=1');
        const seen = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
        door.startDoor();
        await settle();
        expect(FakeSocket.all.map((socket) => socket.port)).toEqual(DOOR_PORTS);
        for (const socket of FakeSocket.all) socket.fail();
        // Claude's window covers the app, and Claude Code starts minutes later: it is found in a moment.
        await vi.advanceTimersByTimeAsync(300_000);
        const before = FakeSocket.all.length;
        for (const socket of FakeSocket.all.filter((socket) => socket.readyState !== 3)) socket.fail();
        await vi.advanceTimersByTimeAsync(2_000);
        expect(FakeSocket.all.length).toBe(before + DOOR_PORTS.length);
        await at(47800).greet();
        expect(door.useDoor.getState()).toMatchObject({ state: 'off', asking: null });
        at(47800).hear({ knock: true });
        expect(door.useDoor.getState()).toMatchObject({ state: 'asking', asking: { name: 'Claude' } });
        seen.mockRestore();
    });

    it('goes to no other port, whatever a link says', async () => {
        window.history.replaceState(null, '', '/#agent=22');
        door.startDoor();
        await settle();
        expect(FakeSocket.all).toEqual([]);
        expect(window.location.hash).toBe('');
    });

    it('runs the calls of an agent one after the other, and none it no longer waits for', async () => {
        const agent = await letIn();
        const ends: (() => void)[] = [];
        runAskTool.mockImplementation(() => new Promise((resolve) => ends.push(() => resolve({ ok: true, text: 'Done.' }))));
        const work = vi.fn();
        door.onDoorWork(work);
        for (const id of [1, 2, 3]) agent.hear({ id, tool: 'look', args: { id } });
        await settle();
        expect(runAskTool).toHaveBeenCalledTimes(1);
        expect(work.mock.calls).toEqual([[{ agent: 'Claude', tool: 'look', running: true, touched: [], text: '' }]]);
        agent.hear({ drop: 2 });
        ends[0]!();
        await settle();
        expect(runAskTool).toHaveBeenCalledTimes(2);
        expect(runAskTool).toHaveBeenLastCalledWith('look', { id: 3 }, { label: 'Claude' });
    });

    it('stops at once: what waits its turn is not started', async () => {
        const agent = await letIn(true);
        let end = () => {};
        runAskTool.mockImplementationOnce(() => new Promise((resolve) => (end = () => resolve({ ok: true, text: 'Done.' }))));
        agent.hear({ id: 1, tool: 'edit', args: {} });
        agent.hear({ id: 2, tool: 'edit', args: {} });
        await settle();
        door.stop();
        end();
        await settle();
        expect(runAskTool).toHaveBeenCalledTimes(1);
        expect(agent.closedWith).toBe(4001);
        expect(door.useDoor.getState()).toMatchObject({ state: 'off', agents: [] });
        const before = FakeSocket.all.length;
        await vi.advanceTimersByTimeAsync(120_000);
        expect(FakeSocket.all.length).toBe(before);
        expect(localStorage.getItem('openjammer.agents.always')).toBe('[]');
    });

    it('lets an agent in by itself after "always", and asks about any other only when it knocks', async () => {
        const key = await holdKey();
        door.lookForAgents();
        await settle();
        await at(47800).greet('Claude', 'run-1', key);
        await vi.waitFor(() => expect(door.useDoor.getState().state).toBe('asking'));
        door.letIn(true);
        await openAgain();
        await at(47800).greet('Claude', 'run-9', key);
        await at(47801).greet('Codex', 'run-5', key);
        await vi.waitFor(() => expect(door.useDoor.getState()).toMatchObject({ state: 'open', asking: null, agents: [{ name: 'Claude' }] }));
        at(47801).hear({ knock: true });
        await vi.waitFor(() => expect(door.useDoor.getState()).toMatchObject({ state: 'asking', asking: { name: 'Codex' } }));
        door.turnAway();
        expect(at(47801).closedWith).toBe(4001);
        expect(door.useDoor.getState().state).toBe('open');
        const count = FakeSocket.all.filter((socket) => socket.port === 47801).length;
        await vi.advanceTimersByTimeAsync(120_000);
        expect(FakeSocket.all.filter((socket) => socket.port === 47801).length).toBe(count);
    });

    it('knows the door again after a reload, but not one that started anew', async () => {
        const key = await holdKey();
        door.lookForAgents();
        await settle();
        await at(47800).greet('Claude', 'run-1', key);
        await vi.waitFor(() => expect(door.useDoor.getState().state).toBe('asking'));
        door.letIn(false);
        await openAgain();
        await at(47801).greet('Claude', 'run-2', key);
        await at(47800).greet('Claude', 'run-1', key);
        await vi.waitFor(() => expect(door.useDoor.getState().state).toBe('open'));
        at(47801).hear({ knock: true });
        await vi.waitFor(() => expect(door.useDoor.getState()).toMatchObject({ state: 'asking', agents: [{ port: 47800, name: 'Claude' }] }));
    });

    it('asks about a program that only says it is an agent it knows', async () => {
        const key = await holdKey();
        const other = await holdKey();
        door.lookForAgents();
        await settle();
        await at(47800).greet('Claude', 'run-1', key);
        await vi.waitFor(() => expect(door.useDoor.getState().state).toBe('asking'));
        door.letIn(true);
        const impostors: [string, Sign | undefined][] = [
            ['no proof', undefined],
            ['a key of its own', other],
            ['the right key, signed with its own', async (greeting) => ({ ...(await other(greeting)), key: (await key(greeting)).key })],
            ['what the real one signed for its own port', (greeting) => key({ ...greeting, port: 47800 })],
            ['what the real one signed before', (greeting) => key({ ...greeting, nonce: 'an old one' })],
        ];
        for (const [what, proof] of impostors) {
            await openAgain();
            await at(47801).greet('Claude', 'run-1', proof);
            at(47801).hear({ knock: true });
            await vi.waitFor(() => expect(door.useDoor.getState(), what).toMatchObject({ state: 'asking', agents: [] }));
        }
    });

    it('remembers no agent that proves nothing', async () => {
        await letIn(true);
        expect(localStorage.length + sessionStorage.length).toBe(0);
    });

    it('is quiet while nobody looks at the page', async () => {
        door.lookForAgents();
        await settle();
        for (const socket of FakeSocket.all) socket.fail();
        await vi.advanceTimersByTimeAsync(2_000);
        expect(FakeSocket.all.length).toBe(16);
        for (const socket of FakeSocket.all.slice(8)) socket.fail();
        const seen = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
        await vi.advanceTimersByTimeAsync(300_000);
        expect(FakeSocket.all.length).toBe(16);
        seen.mockReturnValue('visible');
        document.dispatchEvent(new Event('visibilitychange'));
        await settle();
        expect(FakeSocket.all.length).toBe(24);
        seen.mockRestore();
    });

    it('says so when the browser was told to block it, and tries nothing', async () => {
        vi.stubGlobal('navigator', { permissions: { query: async () => ({ state: 'denied' }) } });
        door.lookForAgents();
        await settle();
        expect(door.useDoor.getState().blocked).toBe(true);
        expect(FakeSocket.all).toEqual([]);
    });

    /** The page, loaded anew: it has only what the browser kept. */
    async function openAgain(): Promise<void> {
        vi.clearAllTimers();
        vi.resetModules();
        FakeSocket.all = [];
        door = await import('../door');
        door.startDoor();
        await settle();
        expect(FakeSocket.all.map((socket) => socket.port)).toEqual(DOOR_PORTS);
    }

    async function letIn(always = false): Promise<FakeSocket> {
        door.lookForAgents();
        await settle();
        for (const socket of FakeSocket.all.slice(1)) socket.fail();
        await at(47800).greet();
        door.letIn(always);
        return at(47800);
    }
});

describe('an agent in the browser', () => {
    afterEach(() => {
        delete (document as { modelContext?: unknown }).modelContext;
    });

    it('is given the tools where the browser takes them', async () => {
        const { registerWebMcp } = await import('../webmcp');
        await expect(registerWebMcp()).resolves.toBeUndefined();
        const registerTool = vi.fn();
        (document as { modelContext?: unknown }).modelContext = { registerTool };
        runAskTool.mockReset().mockResolvedValue({ ok: true, text: 'The canvas is empty.' });
        await registerWebMcp();
        const tools = registerTool.mock.calls.map(([tool]) => tool as { name: string; execute: (args: unknown) => Promise<string> });
        expect(tools.map((tool) => tool.name)).toContain('edit');
        // The desktop app only writes nodes.
        expect(tools.map((tool) => tool.name)).not.toContain('write_node');
        expect(await tools.find((tool) => tool.name === 'look')!.execute({ what: 'patch' })).toBe('The canvas is empty.');
        expect(runAskTool).toHaveBeenCalledWith('look', { what: 'patch' }, { label: 'Browser' });
    });
});
