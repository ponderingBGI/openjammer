/**
 * What an element says, written straight into the page: a readout that goes with
 * the sound. The letters change and the text node stays. A new one under the
 * pointer would make the browser forget that the pointer is there, so that the
 * element never hears it leave, and its hint stays up.
 */
export function writeText(element: Element | null, text: string): void {
    if (!element) return;
    const [only, more] = element.childNodes;
    if (only instanceof Text && !more) {
        if (only.data !== text) only.data = text;
    } else element.textContent = text;
}
