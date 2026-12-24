/**
 * The steps of the page's project (`src/steps`): what `oj serve` keeps in
 * `<patch>.steps`, kept by the page in the project's folder and answered here,
 * off the audio thread, in the same words.
 */

import type { BlobAnswer } from './webBlobs';
import type { ProjectWriter } from './webProjects';

/** About how many letters one answer holds: it passes through the audio thread. */
const PIECE = 64 << 10;

const refuse = (why: string): BlobAnswer => ({ text: `why ${why}\nrefused` });

export class WebSteps {
    /** Every line written down so far, as the file holds them. */
    private kept: string;
    private readonly writer: ProjectWriter | null;
    private readonly readOnly: boolean;

    /** They could not be read: nothing is written after what nobody knows. */
    private readonly unread: boolean;

    /** With no `writer`, a page that keeps no files, they are there until it goes; a `readOnly` tab only reads them. */
    constructor(kept: string | null, writer: ProjectWriter | null, readOnly: boolean) {
        this.kept = kept ?? '';
        this.unread = kept === null;
        this.writer = writer;
        this.readOnly = readOnly;
    }

    /** What the steps name of the sounds and pictures kept beside the project: an earlier moment plays them. Null when nobody knows. */
    blobs(): string[] | null {
        return this.unread ? null : [...this.kept.matchAll(/blob:([0-9a-f]{64})/g)].map((found) => found[1]!);
    }

    answer(line: string): BlobAnswer {
        if (this.unread) return refuse('the steps of this project cannot be read');
        const add = /^steps add (\{.*)$/.exec(line)?.[1];
        const pen = `steps-pen ${this.readOnly ? 'no' : 'yes'}`;
        if (add !== undefined) {
            if (this.readOnly) return refuse('another page writes the steps down');
            this.kept += `${add}\n`;
            this.writer?.add(`${add}\n`);
            return { text: 'ok' };
        }
        const from = /^steps(?: (\d+|pen))?$/.exec(line);
        if (!from) return refuse('expected: steps [<from>], steps pen or steps add <json>');
        if (from[1] === 'pen') return { text: `${pen}\nok` };
        const start = Number(from[1] ?? 0);
        const end = this.kept.indexOf('\n', start + PIECE) + 1 || this.kept.length;
        const lines = this.kept.slice(start, end).split('\n').filter((said) => said.startsWith('{')).map((said) => `steps-line ${said}`);
        return { text: [...lines, ...(end < this.kept.length ? [`steps-next ${end}`] : []), pen, 'ok'].join('\n') };
    }
}
