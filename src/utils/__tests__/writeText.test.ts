import { describe, expect, it } from 'vitest';
import { writeText } from '../writeText';

describe('writeText', () => {
    it('changes the letters and keeps the text node, so a pointer over it is not lost', () => {
        const element = document.createElement('span');
        element.textContent = '1.1';
        const node = element.firstChild;
        writeText(element, '1.2');
        expect(element.textContent).toBe('1.2');
        expect(element.firstChild).toBe(node);
    });

    it('fills an element that is empty or holds more than words, and leaves nothing alone', () => {
        const element = document.createElement('span');
        writeText(element, '1.1');
        expect(element.textContent).toBe('1.1');
        element.append(document.createElement('b'));
        writeText(element, '1.2');
        expect(element.innerHTML).toBe('1.2');
        writeText(null, '1.3');
    });
});
