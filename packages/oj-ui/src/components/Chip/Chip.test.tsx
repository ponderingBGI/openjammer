import { render } from '@testing-library/react';
import { describe, it, expect } from 'vitest';
import { Chip } from './Chip';

describe('Chip', () => {
    it('renders the base class and its label for the default neutral tone', () => {
        const { container } = render(<Chip>Tag</Chip>);
        const chip = container.querySelector('span.oj-chip')!;
        expect(chip.className).toContain('oj-chip');
        expect(chip.querySelector('.oj-chip__label')!.textContent).toBe('Tag');
    });

    it('omits a tone modifier for the default neutral tone', () => {
        const { container } = render(<Chip>n</Chip>);
        expect(container.querySelector('span.oj-chip')!.className).not.toContain('oj-chip--');
    });

    it('applies tone and pressed modifiers', () => {
        const { container } = render(
            <Chip tone="danger" pressed>
                x
            </Chip>,
        );
        const cls = container.querySelector('span.oj-chip')!.className;
        expect(cls).toContain('oj-chip--danger');
        expect(cls).toContain('is-pressed');
    });

    it('suppresses dot glyphs but keeps the exact count', () => {
        const { container } = render(
            <Chip glyph="●" count={7}>
                reverb
            </Chip>,
        );
        expect(container.querySelector('.oj-chip__glyph')).toBeNull();
        expect(container.querySelector('.oj-chip__count')!.textContent).toBe('7');
    });

    it('renders a non-dot glyph for compatibility', () => {
        const { container } = render(<Chip glyph={<span data-testid="bolt">bolt</span>}>x</Chip>);
        const glyph = container.querySelector('.oj-chip__glyph')!;
        expect(glyph.getAttribute('aria-hidden')).toBe('true');
        expect(glyph.querySelector('[data-testid="bolt"]')).not.toBeNull();
    });

    it('omits glyph and count slots when not provided', () => {
        const { container } = render(<Chip>bare</Chip>);
        expect(container.querySelector('.oj-chip__glyph')).toBeNull();
        expect(container.querySelector('.oj-chip__count')).toBeNull();
    });

    it('renders a zero count rather than dropping it', () => {
        const { container } = render(<Chip count={0}>z</Chip>);
        expect(container.querySelector('.oj-chip__count')!.textContent).toBe('0');
    });

    it('forwards native props (className merge, data-*), and takes title as its hint', () => {
        const { container } = render(
            <Chip className="extra" title="hint" data-id="42">
                x
            </Chip>,
        );
        const chip = container.querySelector('span.oj-chip')!;
        expect(chip.className).toContain('oj-chip');
        expect(chip.className).toContain('extra');
        // The words reach the person through the one hint system, not a native tooltip.
        expect(chip.hasAttribute('title')).toBe(false);
        expect(document.getElementById(chip.getAttribute('aria-describedby')!)!.textContent).toBe('hint');
        expect(chip.getAttribute('data-id')).toBe('42');
    });
});
