const ELEMENT_KEY = 'element-6066-11e4-a52e-4f735466cecf';

interface WebDriverReply<T> { value: T }
type ElementRef = Record<typeof ELEMENT_KEY, string>;
type WebDriverError = { error?: string; message?: string; stacktrace?: string };

export class TauriWebDriver {
    private sessionId: string | null = null;

    private readonly endpoint: string;

    constructor(endpoint = 'http://127.0.0.1:4444') {
        this.endpoint = endpoint;
    }

    private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
        const response = await fetch(`${this.endpoint}${path}`, {
            method,
            headers: { 'content-type': 'application/json' },
            body: body === undefined ? undefined : JSON.stringify(body),
        });
        const payload = await response.json() as WebDriverReply<T> & { value?: WebDriverError | string };
        if (!response.ok) {
            const detail = typeof payload.value === 'string'
                ? payload.value
                : payload.value?.message || payload.value?.error || response.status;
            throw new Error(`WebDriver ${method} ${path}: ${detail}`);
        }
        return payload.value;
    }

    async start(application: string, webviewUserDataFolder?: string, args?: string[]): Promise<void> {
        const reply = await this.request<{ sessionId?: string } & Record<string, unknown>>('POST', '/session', {
            capabilities: {
                alwaysMatch: {
                    browserName: 'wry',
                    'tauri:options': {
                        application,
                        ...(args ? { args } : {}),
                        ...(webviewUserDataFolder
                            ? { webviewOptions: { userDataFolder: webviewUserDataFolder } }
                            : {}),
                    },
                },
            },
        });
        this.sessionId = reply.sessionId ?? (reply as { session_id?: string }).session_id ?? null;
        if (!this.sessionId) throw new Error('tauri-driver did not return a session id');
    }

    async quit(): Promise<void> {
        if (!this.sessionId) return;
        const session = this.sessionId;
        this.sessionId = null;
        await this.request('DELETE', `/session/${session}`).catch(() => undefined);
    }

    private path(suffix: string): string {
        if (!this.sessionId) throw new Error('WebDriver session is not running');
        return `/session/${this.sessionId}${suffix}`;
    }

    async find(using: 'css selector' | 'xpath', value: string): Promise<string> {
        const element = await this.request<ElementRef>('POST', this.path('/element'), { using, value });
        return element[ELEMENT_KEY];
    }

    async waitFor(using: 'css selector' | 'xpath', value: string, timeoutMs = 15_000): Promise<string> {
        const deadline = Date.now() + timeoutMs;
        let last: unknown;
        while (Date.now() < deadline) {
            try { return await this.find(using, value); } catch (error) { last = error; }
            await Bun.sleep(100);
        }
        throw last ?? new Error(`Timed out waiting for ${value}`);
    }

    async execute<T>(script: string, args: unknown[] = []): Promise<T> {
        return this.request<T>('POST', this.path('/execute/sync'), { script, args });
    }

    async executeAsync<T>(script: string, args: unknown[] = []): Promise<T> {
        return this.request<T>('POST', this.path('/execute/async'), { script, args });
    }

    async invoke<T>(command: string, args: Record<string, unknown> = {}): Promise<T> {
        const result = await this.executeAsync<T | { __error: string }>(
            `const done = arguments[arguments.length - 1]; window.__TAURI__.core.invoke(arguments[0], arguments[1]).then(done, error => done({__error: String(error)}));`,
            [command, args],
        );
        if (result && typeof result === 'object' && '__error' in result) throw new Error(result.__error);
        return result as T;
    }
}

export async function waitForDriver(endpoint = 'http://127.0.0.1:4444', timeoutMs = 15_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        try {
            const response = await fetch(`${endpoint}/status`);
            if (response.ok) return;
        } catch { /* server is still starting */ }
        await Bun.sleep(100);
    }
    throw new Error('tauri-driver did not become ready');
}
