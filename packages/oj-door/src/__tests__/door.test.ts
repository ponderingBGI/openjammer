import { createPublicKey, generateKeyPairSync, verify } from 'node:crypto';
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { WebSocket } from 'ws';
import { ASK_TOOLS } from '../../../../src/ai/ask/toolbox';
import { greetingText, TURNED_AWAY } from '../../../../src/ai/doorWire';
import { doorKey, prove } from '../key';
import { pageUrl } from '../openPage';
import { isLoopbackHost, isOurs, Pages } from '../pages';
import { agentName, doorServer } from '../server';

describe('who may connect', () => {
    it('takes the site, the desktop app and pages of this computer', () => {
        for (const origin of ['https://openjammer.app', 'https://canari.openjammer.app', 'tauri://localhost', 'http://tauri.localhost', 'https://tauri.localhost', 'http://localhost:5173', 'http://127.0.0.1:4173']) {
            expect(isOurs(origin), origin).toBe(true);
        }
        expect(isOurs('https://preview.example', 'https://preview.example')).toBe(true);
    });

    it('refuses everything else, look-alikes included', () => {
        for (const origin of [undefined, '', 'null', 'https://evil.example', 'http://openjammer.app', 'https://openjammer.app.evil.example', 'https://evilopenjammer.app', 'https://openjammer.app:8443', 'https://localhost.evil.example', 'http://localhost.evil.example', 'http://127.0.0.1.evil.example', 'file://', 'tauri://evil']) {
            expect(isOurs(origin), String(origin)).toBe(false);
        }
    });

    it('knows this computer only by its own names', () => {
        for (const host of ['127.0.0.1:47800', 'localhost:47800', 'localhost']) expect(isLoopbackHost(host), host).toBe(true);
        for (const host of [undefined, '', 'evil.example:47800', '127.0.0.1.evil.example', '192.168.1.4:47800', '0.0.0.0:47800']) expect(isLoopbackHost(host), String(host)).toBe(false);
    });
});

interface FakePage {
    socket: WebSocket;
    heard: Record<string, unknown>[];
    say(frame: object): void;
}

const hello = { hello: 'openjammer', version: 1, nonce: 'n1', page: { title: 'Openjammer', desktop: false }, tools: ASK_TOOLS.filter((tool) => !tool.desktop) };

describe('the key', () => {
    let dir: string;
    beforeEach(() => (dir = mkdtempSync(join(tmpdir(), 'oj-key-'))));
    afterEach(() => rmSync(dir, { recursive: true, force: true }));

    const greeting = { port: 47800, nonce: 'n1', run: 'r1', name: 'Claude' };

    it('is made once, for this person\'s account only, and then kept', () => {
        const file = join(dir, 'new', 'door-key.pem');
        const { key } = prove(doorKey(file), greeting);
        if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);
        expect(prove(doorKey(file), greeting).key).toBe(key);
    });

    it('is new each time where it cannot be kept', () => {
        vi.spyOn(console, 'error').mockImplementationOnce(() => {});
        writeFileSync(join(dir, 'file'), '');
        expect(doorKey(join(dir, 'file', 'door-key.pem')).asymmetricKeyType).toBe('ec');
    });
});

describe('the door', () => {
    let pages: Pages;
    let sockets: WebSocket[];
    const key = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey;

    beforeEach(async () => {
        sockets = [];
        pages = new Pages(Promise.resolve('Claude'), key);
        await pages.listen([0]);
    });
    afterEach(() => {
        vi.useRealTimers();
        for (const socket of sockets) socket.terminate();
        pages.close();
    });

    const dial = (headers: Record<string, string> = {}, origin = 'https://openjammer.app') => {
        const socket = new WebSocket(`ws://127.0.0.1:${pages.port}`, { origin, headers });
        sockets.push(socket);
        return socket;
    };

    async function open(greeting: object = hello): Promise<FakePage> {
        const socket = dial();
        const heard: Record<string, unknown>[] = [];
        socket.on('message', (data) => heard.push(JSON.parse(String(data)) as Record<string, unknown>));
        const page = { socket, heard, say: (frame: object) => socket.send(JSON.stringify(frame)) };
        await new Promise((resolve) => socket.once('open', resolve));
        page.say(greeting);
        await vi.waitFor(() => expect(heard[0]).toMatchObject({ door: 1, agent: { name: 'Claude' } }));
        return page;
    }

    async function openAndIn(): Promise<FakePage> {
        const page = await open();
        page.say({ in: true });
        await vi.waitFor(() => expect(pages.isIn).toBe(true));
        return page;
    }

    it('listens on this computer only', async () => {
        const status = (socket: WebSocket) =>
            new Promise<number | undefined>((resolve) => {
                socket.on('unexpected-response', (_request, response) => resolve(response.statusCode));
                socket.on('open', () => resolve(101));
                socket.on('error', () => {});
            });
        expect(await status(dial())).toBe(101);
        expect(await status(dial({}, 'https://evil.example'))).toBe(403);
        expect(await status(dial({ host: 'evil.example' }))).toBe(403);
    });

    it('signs its greeting for this port and this connection', async () => {
        const { heard } = await open();
        const { run, proof } = heard[0] as { run: string; proof: { key: string; signature: string } };
        const holder = createPublicKey({ key: Buffer.from(proof.key, 'base64'), format: 'der', type: 'spki' });
        const signed = (nonce: string) =>
            verify('sha256', Buffer.from(greetingText({ port: pages.port, nonce, run, name: 'Claude' })), { key: holder, dsaEncoding: 'ieee-p1363' }, Buffer.from(proof.signature, 'base64'));
        expect(signed('n1')).toBe(true);
        expect(signed('n2')).toBe(false);
    });

    it('says what to do when no page is there', async () => {
        const answer = await pages.call('look', { what: 'patch' });
        expect(answer.ok).toBe(false);
        expect(answer.text).toContain('`open`');
    });

    it('sends no call before the person let the agent in, and asks for it', async () => {
        const page = await open();
        const answer = pages.call('look', { what: 'patch' });
        await vi.waitFor(() => expect(page.heard).toContainEqual({ knock: true }));
        expect(page.heard.some((frame) => 'tool' in frame)).toBe(false);
        page.say({ in: true });
        await vi.waitFor(() => expect(page.heard.at(-1)).toEqual({ id: 1, tool: 'look', args: { what: 'patch' } }));
        page.say({ id: 1, ok: true, text: 'node a osc.saw' });
        expect(await answer).toEqual({ ok: true, text: 'node a osc.saw' });
    });

    it('stops waiting for a person who does not answer, and takes no for an answer', async () => {
        const page = await open();
        expect((await pages.letIn(undefined, 30))?.text).toContain('have not answered');
        const answer = pages.call('look', { what: 'patch' });
        await vi.waitFor(() => expect(page.heard).toContainEqual({ knock: true }));
        page.socket.close(TURNED_AWAY);
        expect((await answer).text).toContain('did not let you in');
        expect((await pages.call('look', {})).text).toContain('did not let you in');
    });

    it('works on the page the person used last', async () => {
        const first = await openAndIn();
        const second = await open();
        second.say({ in: true });
        second.say({ focus: true });
        await vi.waitFor(async () => {
            void pages.call('look', { what: 'patch' });
            await new Promise((resolve) => setTimeout(resolve, 10));
            expect(second.heard.at(-1)).toMatchObject({ tool: 'look' });
        });
        first.say({ focus: true });
        await vi.waitFor(async () => {
            void pages.call('look', { what: 'sound' });
            await new Promise((resolve) => setTimeout(resolve, 10));
            expect(first.heard.at(-1)).toMatchObject({ args: { what: 'sound' } });
        });
    });

    it('gives up on a slow call and tells the page not to start it', async () => {
        const page = await openAndIn();
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const look = pages.call('look', { what: 'patch' });
        const write = pages.call('write_node', {});
        vi.advanceTimersByTime(60_000);
        expect((await look).text).toContain('look at the patch');
        vi.advanceTimersByTime(59_000);
        let written = false;
        void write.then(() => (written = true));
        await Promise.resolve();
        expect(written).toBe(false);
        vi.advanceTimersByTime(1_000);
        expect((await write).ok).toBe(false);
        vi.useRealTimers();
        await vi.waitFor(() => expect(page.heard).toContainEqual({ drop: 1 }));
    });

    it('answers a call whose page closed', async () => {
        const page = await openAndIn();
        const answer = pages.call('edit', { lines: 'node a osc.saw' });
        await vi.waitFor(() => expect(page.heard.at(-1)).toMatchObject({ tool: 'edit' }));
        page.socket.close();
        expect(await answer).toMatchObject({ ok: false, text: expect.stringContaining('closed') as string });
    });

    it('outlives frames that are not frames', async () => {
        const page = await openAndIn();
        for (const nonsense of ['', '{', '[]', 'null', '{"id":99,"ok":true}', '{"hello":"openjammer"}']) page.socket.send(nonsense);
        const answer = pages.call('look', { what: 'patch' });
        await vi.waitFor(() => expect(page.heard.at(-1)).toMatchObject({ tool: 'look' }));
        page.say({ id: page.heard.at(-1)!.id as number, ok: true, text: 'fine' });
        expect((await answer).text).toBe('fine');
    });

    describe('as an agent sees it', () => {
        const openPage = vi.fn(async () => ({ opened: true, url: 'https://openjammer.app/#agent=1' }));
        const met = vi.fn();
        const changed = vi.fn();
        let client: Client;

        beforeEach(async () => {
            vi.clearAllMocks();
            const [ours, theirs] = InMemoryTransport.createLinkedPair();
            await doorServer({ version: '1.0.0', pages, met, openPage }).connect(ours);
            client = new Client({ name: 'claude-ai', version: '1' });
            client.setNotificationHandler('notifications/tools/list_changed', changed);
            await client.connect(theirs);
        });
        afterEach(() => client.close());

        it('has `open` and the tools of a page, without those of the desktop app until that is there, and knows the agent by its name', async () => {
            const { tools } = await client.listTools();
            expect(tools.map((tool) => tool.name)).toEqual([...hello.tools.map((tool) => tool.name), 'open']);
            expect(tools.find((tool) => tool.name === 'look')?.annotations?.readOnlyHint).toBe(true);
            expect(tools.find((tool) => tool.name === 'edit')?.annotations?.readOnlyHint).toBe(false);
            expect(client.getInstructions()).toContain('audio.out');
            expect(met).toHaveBeenCalledWith('Claude');
        });

        it('opens a page once and waits for the person', async () => {
            openPage.mockImplementationOnce(async () => {
                void openAndIn();
                return { opened: true, url: '' };
            });
            expect((await client.callTool({ name: 'open', arguments: {} })).isError).toBe(false);
            await client.callTool({ name: 'open', arguments: {} });
            expect(openPage).toHaveBeenCalledTimes(1);
        });

        it('gives the address when no browser opens', async () => {
            openPage.mockResolvedValueOnce({ opened: false, url: 'https://openjammer.app/#agent=1' });
            const answer = await client.callTool({ name: 'open', arguments: {} });
            expect(answer.isError).toBe(true);
            expect(JSON.stringify(answer.content)).toContain('https://openjammer.app/#agent=1');
        });

        it('takes the tools of a newer page', async () => {
            await open();
            expect(changed).not.toHaveBeenCalled();
            await open({ ...hello, tools: 'none' });
            expect(changed).not.toHaveBeenCalled();
            await open({ ...hello, tools: [{ name: 'sing', description: 'Sing.', parameters: { type: 'object', properties: {}, additionalProperties: false } }] });
            await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
            expect((await client.listTools()).tools.map((tool) => tool.name)).toEqual(['sing', 'open']);
        });

        it('has the tools of the page its calls go to', async () => {
            const names = async () => (await client.listTools()).tools.map((tool) => tool.name);
            const sing = { name: 'sing', description: 'Sing.', parameters: { type: 'object', properties: {}, additionalProperties: false } };
            const first = await openAndIn();
            const second = await open({ ...hello, tools: [sing] });
            expect(await names()).toContain('look');
            second.say({ in: true });
            await vi.waitFor(async () => expect(await names()).toEqual(['sing', 'open']));
            first.say({ focus: true });
            await vi.waitFor(async () => expect(await names()).toContain('look'));
            first.socket.close();
            await vi.waitFor(async () => expect(await names()).toEqual(['sing', 'open']));
        });
    });
});

describe('names and addresses', () => {
    it('calls the agents what the person calls them', () => {
        expect(agentName({ name: 'claude-code' })).toBe('Claude Code');
        expect(agentName({ name: 'local-agent-mode-Openjammer' })).toBe('Claude');
        expect(agentName({ name: 'x', title: 'My agent' })).toBe('My agent');
        expect(agentName({ name: 'x' })).toBe('x');
        expect(agentName({ name: 'constructor' })).toBe('constructor');
        expect(agentName(undefined)).toBe('An agent');
    });

    it('opens the site, or the page it was told to, and nothing that is no web page', () => {
        expect(pageUrl(47801, 'https://openjammer.app/').href).toBe('https://openjammer.app/#agent=47801');
        expect(pageUrl(47801, 'http://localhost:4173/?core=web').href).toBe('http://localhost:4173/?core=web#agent=47801');
        expect(() => pageUrl(47801, 'file:///etc/passwd')).toThrow();
    });
});
