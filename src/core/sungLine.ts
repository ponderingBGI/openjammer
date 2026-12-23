/** Which line of a `text.lyrics` is sung now, for its card. The engine says the words; a chorus has them more than once. */

/** What is sung of a line as it is written: without its marks (`[5.3]`, `[0:12.5]`). */
const wordsOf = (line: string) => line.replace(/^(\s*\[[^\]]*\])+/, '').trim();

/** The number of the line with these words: of several the next one from the line before, or else the first. */
export function sungLine(lyrics: string, words: string, before = -1): number {
    if (!words) return -1;
    const lines = lyrics.split('\n').map(wordsOf);
    const next = lines.indexOf(words, Math.max(0, before));
    return next >= 0 ? next : lines.indexOf(words);
}
