/**
 * The images API stand-in reads what the worker sends as the worker writes it:
 * the text fields of an edit's form as UTF-8, the file parts as bytes.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startImagesStandIn, type StandIn } from './imagesStandIn';

describe('the images API stand-in', () => {
    let standIn: StandIn;
    beforeAll(async () => {
        standIn = await startImagesStandIn();
    });
    afterAll(async () => {
        await standIn.close();
    });

    it('reads an edit form text field as UTF-8, beside a file part of bytes', async () => {
        const boundary = 'b0undary';
        const form = Buffer.concat([
            Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="prompt"\r\n\r\ncafé au lait\r\n`, 'utf8'),
            Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="image[]"; filename="a.png"\r\nContent-Type: image/png\r\n\r\n`, 'utf8'),
            Buffer.from([0x89, 0x50, 0x4e, 0x47, 0xc3, 0xa9, 0xff]),
            Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8'),
        ]);
        const answer = await fetch(`${standIn.url}/images/edits`, {
            method: 'POST',
            headers: { Authorization: 'Bearer sk-test', 'Content-Type': `multipart/form-data; boundary=${boundary}` },
            body: form,
        });
        expect(answer.status).toBe(200);
        expect(standIn.seen[standIn.seen.length - 1]).toMatchObject({ prompt: 'café au lait', images: 1 });
    });
});
