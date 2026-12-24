/** What lies in a list goes to its new place when the list puts it there. */

import { Spring } from '../../motion/spring';

interface Place {
    x: number;
    y: number;
}

export class Glide {
    private places = new Map<HTMLElement, Place>();
    private from = new Map<HTMLElement, Place>();
    private readonly spring: Spring;
    private readonly drawn: (off: (item: HTMLElement) => Place) => void;

    /** `drawn` hears how far each still is from its place. */
    constructor(drawn: (off: (item: HTMLElement) => Place) => void) {
        this.drawn = drawn;
        this.spring = new Spring(0, { response: 0.42, damping: 0.82, rest: 0.002, onFrame: () => this.draw(), onRest: () => this.lie() });
    }

    private readonly off = (item: HTMLElement): Place => {
        const from = this.from.get(item);
        return from ? { x: from.x * this.spring.value, y: from.y * this.spring.value } : { x: 0, y: 0 };
    };

    private draw(): void {
        for (const item of this.from.keys()) {
            const { x, y } = this.off(item);
            item.style.translate = `${x}px ${y}px`;
        }
        this.drawn(this.off);
    }

    private lie(): void {
        for (const item of this.from.keys()) item.style.removeProperty('translate');
        this.from.clear();
        this.drawn(this.off);
    }

    /** The list was laid out. With `go` its items go to their places from where they are seen, but for one that a hand holds. */
    laid(items: Iterable<HTMLElement>, go: boolean, held: (item: HTMLElement) => boolean): void {
        const now = new Map([...items].map((item) => [item, { x: item.offsetLeft, y: item.offsetTop }]));
        const from = new Map<HTMLElement, Place>();
        for (const [item, at] of now) {
            const was = this.places.get(item);
            const off = this.off(item);
            const left = was && !held(item) ? { x: was.x + off.x - at.x, y: was.y + off.y - at.y } : { x: 0, y: 0 };
            if (go && (Math.abs(left.x) > 0.5 || Math.abs(left.y) > 0.5)) from.set(item, left);
        }
        const moved = [...now].some(([item, at]) => {
            const was = this.places.get(item);
            return !was || was.x !== at.x || was.y !== at.y;
        });
        this.places = now;
        if (!moved) return;
        for (const item of this.from.keys()) if (!from.has(item)) item.style.removeProperty('translate');
        this.from = from;
        this.spring.stop();
        if (!from.size) return this.lie();
        this.spring.jump(1);
        this.draw();
        this.spring.to(0);
    }

    stop(): void {
        this.spring.stop();
        this.lie();
    }
}
