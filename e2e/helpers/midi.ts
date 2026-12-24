import type { Page } from '@playwright/test';

type MidiBytes = readonly [number, number, number];

/** `name` is the device's own. `granted`: the browser gave MIDI to this page before, so nothing is asked. */
export async function installWebMidiShim(page: Page, { name = 'E2E Keys', granted = false } = {}): Promise<void> {
    if (granted) await page.addInitScript(() => {
        const query = navigator.permissions.query.bind(navigator.permissions);
        navigator.permissions.query = async (asked) => ((asked.name as string) === 'midi' ? { state: 'granted' } as PermissionStatus : query(asked));
    });
    await page.addInitScript((name) => {
        type Input = {
            id: string; name: string; manufacturer: string; version: string; type: 'input'; state: 'connected'; connection: 'open';
            onmidimessage: ((event: MIDIMessageEvent) => void) | null; open(): Promise<Input>; close(): Promise<Input>;
        };
        const input: Input = {
            id: 'e2e-keys', name, manufacturer: 'OpenJammer', version: '1.0', type: 'input', state: 'connected', connection: 'open',
            onmidimessage: null, async open() { return this; }, async close() { return this; },
        };
        const inputs = new Map<string, Input>([[input.id, input]]);
        const access = { inputs, outputs: new Map(), sysexEnabled: false, onstatechange: null, addEventListener() {}, removeEventListener() {}, dispatchEvent() { return true; } };
        Object.defineProperty(navigator, 'requestMIDIAccess', { configurable: true, value: async () => access });
        (window as unknown as { __e2eMidi: { send(bytes: number[], at?: number): void; sent: Array<{ bytes: number[]; at: number }> } }).__e2eMidi = {
            sent: [],
            send(bytes, at = performance.now()) {
                this.sent.push({ bytes: [...bytes], at });
                const event = new Event('midimessage') as MIDIMessageEvent;
                Object.defineProperties(event, { data: { value: Uint8Array.from(bytes) }, timeStamp: { value: at } });
                input.onmidimessage?.(event);
            },
        };
    }, name);
}

export class VirtualMidiInput {
    private readonly page: Page;

    constructor(page: Page) {
        this.page = page;
    }

    private async send(bytes: MidiBytes): Promise<void> {
        await this.page.evaluate((message) => (window as unknown as { __e2eMidi: { send(bytes: number[]): void } }).__e2eMidi.send(message), [...bytes]);
    }

    async note(note: number, velocity: number, durationMs: number, channel = 0): Promise<void> {
        await this.send([0x90 | channel, note, velocity]);
        await this.page.waitForTimeout(durationMs);
        await this.send([0x80 | channel, note, 0]);
    }

    async chord(notes: readonly number[], velocity: number, durationMs: number): Promise<void> {
        for (const note of notes) await this.send([0x90, note, velocity]);
        await this.page.waitForTimeout(durationMs);
        for (const note of notes) await this.send([0x80, note, 0]);
    }

    /** Turn the control `controller` from one value to another. */
    async turn(controller: number, from: number, to: number, durationMs = 400): Promise<void> {
        const steps = Math.max(1, Math.round(durationMs / 20));
        for (let step = 0; step <= steps; step++) {
            await this.send([0xb0, controller, Math.round(from + (to - from) * step / steps)]);
            await this.page.waitForTimeout(durationMs / steps);
        }
    }

    /** Push the pitch bend from one place to another, each from -1 to 1. */
    async bend(from: number, to: number, durationMs = 400): Promise<void> {
        const steps = Math.max(1, Math.round(durationMs / 20));
        for (let step = 0; step <= steps; step++) {
            const raw = Math.round(8192 + 8191 * (from + (to - from) * step / steps));
            await this.send([0xe0, raw & 0x7f, raw >> 7]);
            await this.page.waitForTimeout(durationMs / steps);
        }
    }

    async sustain(down: boolean): Promise<void> { await this.send([0xb0, 64, down ? 127 : 0]); }

    async noteStorm(options: { notes?: number; startNote?: number; jitterMs?: number } = {}): Promise<void> {
        const count = options.notes ?? 32;
        const start = options.startNote ?? 48;
        const jitter = options.jitterMs ?? 3;
        for (let index = 0; index < count; index++) {
            const note = start + index % 24;
            await this.send([0x90, note, 50 + index % 70]);
            if (jitter) await this.page.waitForTimeout((index * 17) % (jitter + 1));
            await this.send([0x80, note, 0]);
        }
    }

    async sentCount(): Promise<number> {
        return this.page.evaluate(() => (window as unknown as { __e2eMidi: { sent: unknown[] } }).__e2eMidi.sent.length);
    }
}
