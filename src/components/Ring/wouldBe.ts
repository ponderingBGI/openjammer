/** Mark things with the tool that would be used on them, each with its own measure in px (`--would`). */
export function wouldBe(tool: string, things: Iterable<HTMLElement>, by: (thing: HTMLElement) => number = () => 0): () => void {
    const marked = [...things];
    for (const thing of marked) {
        thing.dataset.wouldBe = tool;
        thing.style.setProperty('--would', `${by(thing)}px`);
    }
    return () => {
        for (const thing of marked) {
            delete thing.dataset.wouldBe;
            thing.style.removeProperty('--would');
        }
    };
}
