/**
 * Files dragged in from outside, the same in every window the app runs in.
 *
 * - One let go where nothing takes it does nothing. By itself a browser would
 *   leave the app and open the file instead.
 * - WebKitGTK (the desktop app on Linux) tells a page only that something with
 *   addresses is dragged, never its files; a file input under the pointer does
 *   get them. So while one is dragged in, a clear input lies over the page, and
 *   what it hears is passed on to what lies below as the drag it would have
 *   been: every place that takes a file works without knowing of this.
 */

/** What a place sees of the files before they are let go: that there are some, as in any browser. */
const promised = () => [new File([], 'file')];

const carrying = (files: readonly File[]): DataTransfer => {
    const data = new DataTransfer();
    for (const file of files) data.items.add(file);
    return data;
};

const takesFiles = (target: EventTarget | null) => target instanceof HTMLInputElement && target.type === 'file';

/** Start passing files on. Returns the function that stops. */
export function installOutsideDrops(): () => void {
    const stop = new AbortController();
    const { signal } = stop;
    /** Whether the page itself drags something: that needs no help. */
    let own = false;
    /** Whether a drag heard now is one passed on from here. */
    let passing = false;
    let sheet: HTMLInputElement | null = null;

    /** Lay the clear input over the page, until the drag ends one way or another. */
    const lay = () => {
        const input = document.createElement('input');
        input.type = 'file';
        input.multiple = true;
        input.tabIndex = -1;
        input.ariaHidden = 'true';
        input.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh;opacity:0;z-index:2147483647';
        let below: Element | null = null;
        let at = { clientX: 0, clientY: 0 };

        const pass = (type: string, target: Element | null, files: readonly File[], relatedTarget: Element | null = null) => {
            const event = new DragEvent(type, { bubbles: true, cancelable: true, composed: true, ...at, relatedTarget, dataTransfer: carrying(files) });
            passing = true;
            target?.dispatchEvent(event);
            passing = false;
            return event.defaultPrevented;
        };
        /** Tell what lies below where the pointer is now. Whether it takes files. */
        const move = (event: DragEvent) => {
            at = { clientX: event.clientX, clientY: event.clientY };
            const now = document.elementsFromPoint(at.clientX, at.clientY).find((element) => element !== input) ?? null;
            if (now !== below) {
                const was = below;
                below = now;
                pass('dragenter', now, promised(), was);
                pass('dragleave', was, promised(), now);
            }
            return pass('dragover', now, promised());
        };

        const lift = () => {
            input.remove();
            if (sheet === input) sheet = null;
        };
        /** It ended with nothing let go: what lies below no longer waits for it. */
        const end = () => {
            if (sheet !== input) return;
            lift();
            pass('dragleave', below, promised());
        };

        input.addEventListener('dragenter', (event) => event.stopPropagation());
        input.addEventListener('dragover', (event) => {
            event.stopPropagation();
            // Refused here, the input never gets the files: nothing below takes them.
            if (move(event)) return;
            event.preventDefault();
            if (event.dataTransfer) event.dataTransfer.dropEffect = 'none';
        });
        input.addEventListener('dragleave', (event) => {
            event.stopPropagation();
            end();
        });
        // The input has its files a moment after the drop. An address that is no file never comes.
        input.addEventListener('drop', (event) => {
            event.stopPropagation();
            // It gets them all the same. Under the pointer, WebKitGTK would say "no files selected" over the page.
            input.style.pointerEvents = 'none';
            setTimeout(end, 1000);
        });
        input.addEventListener('change', () => {
            const files = [...(input.files ?? [])];
            if (!files.length) return end();
            lift();
            pass('drop', below, files);
        });
        // No pointer moves during a drag: it ended without a word.
        input.addEventListener('pointermove', end);
        document.body.append(input);
        sheet = input;
    };

    window.addEventListener('dragstart', () => (own = true), { capture: true, signal });
    window.addEventListener('dragend', () => (own = false), { capture: true, signal });
    window.addEventListener('dragenter', (event) => {
        const types = event.dataTransfer?.types ?? [];
        if (own || sheet || types.includes('Files') || !types.includes('text/uri-list')) return;
        event.preventDefault();
        lay();
    }, { capture: true, signal });

    // Last of all listeners: nothing on the page took the file.
    const stray = (event: DragEvent) => {
        if (event.defaultPrevented || takesFiles(event.target) || passing || !event.dataTransfer?.types.includes('Files')) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'none';
    };
    window.addEventListener('dragover', stray, { signal });
    window.addEventListener('drop', stray, { signal });

    return () => {
        stop.abort();
        sheet?.remove();
    };
}
