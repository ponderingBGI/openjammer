/** The page's cameras: opened once each, shut with their last node, and waited for when they go. */

import { describe, expect, it } from 'vitest';
import { WebCameras, type CameraGives, type CameraWant } from '../webCameras';
import { fakeCameras } from './fakeCameras';

const settle = () => new Promise((resolve) => setTimeout(resolve, 5));
const want = (node: string, more: Partial<CameraWant> = {}): CameraWant => ({ node, live: true, side: 1280, from: '', ...more });

function page(plugged: string[]) {
    const browser = fakeCameras(plugged);
    const gave: CameraGives[] = [];
    const names: string[][] = [];
    const cameras = new WebCameras((message) => gave.push(message), (now) => names.push(now), browser.door);
    const frames = (node: string) => gave.filter((message) => message.node === node && 'frame' in message).length;
    const said = (node: string) => gave.filter((message) => message.node === node && 'said' in message).map((message) => (message as { said: string }).said).at(-1);
    return { browser, cameras, names, frames, said };
}

describe('the cameras of a page', () => {
    it('open once for two nodes, at the size of the larger, and shut with the last', async () => {
        const { browser, cameras, names, frames, said } = page(['Webcam']);
        cameras.want([want('one', { side: 640 })]);
        await settle();
        cameras.want([want('one', { side: 640 }), want('two')]);
        await settle();
        expect(browser.open).toHaveLength(1);
        expect(browser.asked.map((asked) => asked.width)).toEqual([{ ideal: 640 }, { ideal: 1280 }]);
        expect(names.at(-1)).toEqual(['Webcam']);
        browser.frame(1);
        await settle();
        expect([frames('one'), frames('two'), said('two')]).toEqual([1, 1, 'Webcam 1280x720']);
        cameras.want([want('two')]);
        expect(browser.open).toHaveLength(1);
        cameras.want([]);
        expect(browser.open).toHaveLength(0);
        cameras.close();
        expect(browser.listening()).toBe(false);
    });

    it('send the next frame once the last was taken, and none to a node that holds', async () => {
        const { browser, cameras, frames } = page(['Webcam']);
        cameras.want([want('live'), want('held', { live: false })]);
        await settle();
        for (const red of [1, 2, 3]) {
            browser.frame(red);
            await settle();
        }
        expect([frames('live'), frames('held')]).toEqual([1, 0]);
        cameras.took('live');
        browser.frame(4);
        await settle();
        expect(frames('live')).toBe(2);
    });

    it('take the one that was named, never another in its place, and take it again when it is back', async () => {
        const { browser, cameras, said, frames } = page(['Webcam', 'Stage']);
        cameras.want([want('cam', { from: 'Stage' })]);
        await settle();
        expect(browser.open.map(({ label }) => label)).toEqual(['Stage']);
        browser.plug(['Webcam']);
        await settle();
        expect(browser.open).toHaveLength(0);
        expect(said('cam')).toBe('waiting for Stage');
        browser.plug(['Webcam', 'Stage']);
        await settle();
        browser.frame(1);
        await settle();
        expect([browser.open.map(({ label }) => label), frames('cam')]).toEqual([['Stage'], 1]);
    });

    it('say why there is none, and look again when one is plugged in', async () => {
        const { browser, cameras, said } = page([]);
        cameras.want([want('cam')]);
        await settle();
        expect(said('cam')).toBe('no camera is plugged in');
        browser.plug(['Webcam']);
        await settle();
        expect(browser.open).toHaveLength(1);
    });

    it('say what to do when the person did not let the page see one', async () => {
        const { browser, cameras, said } = page(['Webcam']);
        browser.set({ fails: 'NotAllowedError' });
        cameras.want([want('cam')]);
        await settle();
        expect(said('cam')).toContain('allow the camera');
    });
});
