import { afterEach, describe, expect, it } from 'vitest';
import { focusSurface } from '../focusSurface';

const show = (html: string) => { document.body.innerHTML = html; };
const at = (id: string) => document.getElementById(id)!;

describe('giving the keys to a surface', () => {
    afterEach(() => show(''));

    it('takes them from what is left', () => {
        show('<div id="canvas" data-surface-root="canvas" tabindex="-1"></div><textarea id="words"></textarea>');
        at('words').focus();
        focusSurface('canvas');
        expect(document.activeElement).toBe(at('canvas'));
    });

    it('leaves them in a field opened in the meantime', () => {
        show('<div id="canvas" data-surface-root="canvas" tabindex="-1"></div><div role="dialog"><textarea id="field"></textarea></div>');
        at('field').focus();
        focusSurface('canvas');
        expect(document.activeElement).toBe(at('field'));
    });
});
