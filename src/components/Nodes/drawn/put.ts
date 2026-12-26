/**
 * Writing onto a drawing with no React in between, only what is another than it was.
 * A shape that is written the same again is laid out and painted again, and most of
 * what moves with the sound stands still: the drums that are not hit, the curve of an EQ.
 */

export function put(element: Element | null | undefined, name: string, value: string): void {
    if (element && element.getAttribute(name) !== value) element.setAttribute(name, value);
}

/** The same for a property of its style, `--lit` say. */
export function putStyle(element: SVGElement | HTMLElement | null | undefined, name: string, value: string): void {
    if (element && element.style.getPropertyValue(name) !== value) element.style.setProperty(name, value);
}
