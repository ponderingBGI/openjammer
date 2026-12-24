/** Files dragged in from outside (`outsideDrops.ts`), with a page that has a place for files and one beside it. */

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { installOutsideDrops } from '../outsideDrops';

class Data {
    dropEffect = 'copy';
    files: File[] = [];
    items = { add: (file: File) => void this.files.push(file) };
    private readonly foreign: string[];
    constructor(foreign: string[] = []) {
        this.foreign = foreign;
    }
    get types() {
        return this.files.length ? ['Files'] : this.foreign;
    }
}
class Drag extends MouseEvent {
    readonly dataTransfer: Data | null;
    constructor(type: string, init: MouseEventInit & { dataTransfer?: Data } = {}) {
        super(type, { bubbles: true, cancelable: true, ...init });
        this.dataTransfer = init.dataTransfer ?? null;
    }
}

let stop: () => void;
let place: HTMLElement;
let beside: HTMLElement;
let under: Element;
let heard: string[];
const sheet = () => document.querySelector<HTMLInputElement>('input[type=file]');
/** What WebKitGTK says of files dragged in: addresses, and no files. */
const gtk = () => new Data(['text/uri-list', 'text/html']);

beforeEach(() => {
    vi.stubGlobal('DataTransfer', Data);
    vi.stubGlobal('DragEvent', Drag);
    document.body.innerHTML = '<div id="place"></div><div id="beside"></div>';
    place = document.getElementById('place')!;
    beside = document.getElementById('beside')!;
    under = place;
    document.elementsFromPoint = () => [sheet()!, under, document.body].filter(Boolean);
    heard = [];
    for (const type of ['dragenter', 'dragover', 'dragleave', 'drop']) {
        place.addEventListener(type, (event) => {
            const { dataTransfer, clientX } = event as unknown as Drag;
            if (dataTransfer!.types.includes('Files') && type !== 'dragleave') event.preventDefault();
            heard.push(type === 'drop' ? `drop ${dataTransfer!.files.map((file) => file.name).join()} at ${clientX}` : type);
        });
    }
    stop = installOutsideDrops();
});
afterEach(() => {
    stop();
    vi.unstubAllGlobals();
});

function letGo(files: File[]) {
    const input = sheet()!;
    input.dispatchEvent(new Drag('drop', { dataTransfer: gtk() }));
    // Else WebKitGTK writes "no files selected" where the pointer rests, over the page.
    expect(input.style.pointerEvents).toBe('none');
    Object.defineProperty(input, 'files', { value: files });
    input.dispatchEvent(new Event('change', { bubbles: true }));
}

it('where the page is told of no files, the place under the pointer gets them all the same', () => {
    place.dispatchEvent(new Drag('dragenter', { dataTransfer: gtk() }));
    heard.length = 0;
    const over = new Drag('dragover', { dataTransfer: gtk(), clientX: 40 });
    sheet()!.dispatchEvent(over);
    // Left to the input, which only then gets the files.
    expect(over.defaultPrevented).toBe(false);
    letGo([new File(['x'], 'kick.wav'), new File(['y'], 'snare.wav')]);
    expect(heard).toEqual(['dragenter', 'dragover', 'drop kick.wav,snare.wav at 40']);
    expect(sheet()).toBeNull();
});

it('a place that takes none refuses them, and hears the pointer come and go', () => {
    place.dispatchEvent(new Drag('dragenter', { dataTransfer: gtk() }));
    heard.length = 0;
    sheet()!.dispatchEvent(new Drag('dragover', { dataTransfer: gtk() }));
    under = beside;
    const over = new Drag('dragover', { dataTransfer: gtk() });
    sheet()!.dispatchEvent(over);
    expect(heard).toEqual(['dragenter', 'dragover', 'dragleave']);
    expect([over.defaultPrevented, over.dataTransfer!.dropEffect]).toEqual([true, 'none']);
});

it('leaves the page free once the drag is over: taken away, or ended without a word', () => {
    for (const end of [new Drag('dragleave', { dataTransfer: gtk() }), new MouseEvent('pointermove')]) {
        place.dispatchEvent(new Drag('dragenter', { dataTransfer: gtk() }));
        sheet()!.dispatchEvent(new Drag('dragover', { dataTransfer: gtk() }));
        heard.length = 0;
        sheet()!.dispatchEvent(end);
        expect(sheet()).toBeNull();
        // What lay below no longer shows that it waits for a file.
        expect(heard).toEqual(['dragleave']);
    }
});

it('a drop does not end the drag that comes right after it', () => {
    vi.useFakeTimers();
    try {
        place.dispatchEvent(new Drag('dragenter', { dataTransfer: gtk() }));
        sheet()!.dispatchEvent(new Drag('dragover', { dataTransfer: gtk() }));
        letGo([new File(['x'], 'kick.wav')]);
        place.dispatchEvent(new Drag('dragenter', { dataTransfer: gtk() }));
        const next = sheet();
        vi.advanceTimersByTime(2000);
        expect(next).not.toBeNull();
        expect(sheet()).toBe(next);
    } finally {
        vi.useRealTimers();
    }
});

it('stays out of the way of the page\'s own drags and of browsers that say there are files', () => {
    place.dispatchEvent(new Drag('dragstart', { dataTransfer: gtk() }));
    place.dispatchEvent(new Drag('dragenter', { dataTransfer: gtk() }));
    expect(sheet()).toBeNull();
    place.dispatchEvent(new Drag('dragend', { dataTransfer: gtk() }));
    const files = new Data();
    files.items.add(new File([], 'kick.wav'));
    place.dispatchEvent(new Drag('dragenter', { dataTransfer: files }));
    expect(sheet()).toBeNull();
});

it('a file let go where nothing takes it does nothing, and one a place took is left alone', () => {
    const files = new Data();
    files.items.add(new File([], 'kick.wav'));
    const stray = new Drag('drop', { dataTransfer: files });
    beside.dispatchEvent(stray);
    expect([stray.defaultPrevented, files.dropEffect]).toEqual([true, 'none']);
    const taken = new Data();
    taken.items.add(new File([], 'kick.wav'));
    place.dispatchEvent(new Drag('drop', { dataTransfer: taken }));
    expect(taken.dropEffect).toBe('copy');
});
