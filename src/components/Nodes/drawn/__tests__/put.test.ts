import { expect, it, vi } from 'vitest';
import { put, putStyle } from '../put';

it('writes what is another, and nothing that is the same', () => {
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    const attribute = vi.spyOn(path, 'setAttribute');
    for (const d of ['M0 0', 'M0 0', 'M1 1']) put(path, 'd', d);
    expect(attribute.mock.calls).toEqual([['d', 'M0 0'], ['d', 'M1 1']]);
    const style = vi.spyOn(path.style, 'setProperty');
    for (const lit of ['0.100', '0.100', '0.000']) putStyle(path, '--lit', lit);
    expect(style.mock.calls).toEqual([['--lit', '0.100'], ['--lit', '0.000']]);
    put(null, 'd', 'M0 0');
    putStyle(undefined, '--lit', '1');
});
