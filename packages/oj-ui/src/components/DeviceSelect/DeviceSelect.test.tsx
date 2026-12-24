import { fireEvent, render } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { DeviceSelect, type DeviceSelectItem } from './DeviceSelect';

const ITEMS: DeviceSelectItem[] = [
    { id: 'a', label: 'Built-in Microphone' },
    { id: 'b', label: 'Scarlett 2i2', lowLatency: true },
    { id: 'c', label: 'USB Mic' },
];

describe('DeviceSelect', () => {
    it('renders the base class and shows the selected label on the trigger', () => {
        const { container } = render(
            <DeviceSelect
                ariaLabel="Microphone"
                items={ITEMS}
                value="b"
                open={false}
                onToggle={() => {}}
                onSelect={() => {}}
            />,
        );
        expect(container.querySelector('.oj-device-select')).not.toBeNull();
        const trigger = container.querySelector('.oj-device-select__trigger')!;
        expect(trigger.textContent).toContain('Scarlett 2i2');
        expect(trigger.getAttribute('role')).toBe('combobox');
        expect(trigger.getAttribute('aria-label')).toBe('Microphone');
        expect(trigger.getAttribute('aria-expanded')).toBe('false');
    });

    it('falls back to the placeholder when no item matches value', () => {
        const { container } = render(
            <DeviceSelect
                ariaLabel="Microphone"
                placeholder="No device"
                items={ITEMS}
                value="missing"
                open={false}
                onToggle={() => {}}
                onSelect={() => {}}
            />,
        );
        expect(container.querySelector('.oj-device-select__label')!.textContent).toBe(
            'No device',
        );
    });

    it('does not render the list when closed', () => {
        const { container } = render(
            <DeviceSelect
                ariaLabel="Microphone"
                items={ITEMS}
                value="a"
                open={false}
                onToggle={() => {}}
                onSelect={() => {}}
            />,
        );
        expect(container.querySelector('.oj-device-select__list')).toBeNull();
    });

    it('renders one option per item when open and marks the selected one', () => {
        const { container } = render(
            <DeviceSelect
                ariaLabel="Microphone"
                items={ITEMS}
                value="b"
                open
                onToggle={() => {}}
                onSelect={() => {}}
            />,
        );
        const list = container.querySelector('.oj-device-select__list')!;
        expect(list.getAttribute('role')).toBe('listbox');
        const options = list.querySelectorAll('.oj-device-select__option');
        expect(options.length).toBe(3);
        const selected = list.querySelector('[aria-selected="true"]')!;
        expect(selected.textContent).toContain('Scarlett 2i2');
        expect(selected.className).toContain('is-active');
    });

    it('shows a bolt only on low-latency devices', () => {
        const { container } = render(
            <DeviceSelect
                ariaLabel="Microphone"
                items={ITEMS}
                value="a"
                open
                onToggle={() => {}}
                onSelect={() => {}}
            />,
        );
        const options = container.querySelectorAll('.oj-device-select__option');
        // Only the second item (Scarlett 2i2) is low-latency.
        expect(options[0]!.querySelector('.oj-device-select__option-bolt')).toBeNull();
        expect(options[1]!.querySelector('.oj-device-select__option-bolt')).not.toBeNull();
        expect(options[1]!.textContent).toContain('low latency');
        expect(options[2]!.querySelector('.oj-device-select__option-bolt')).toBeNull();
    });

    it('uses active-descendant keyboard navigation and selects with Enter', () => {
        const onSelect = vi.fn();
        const { container } = render(
            <DeviceSelect
                ariaLabel="Microphone"
                items={ITEMS}
                value="b"
                open
                onToggle={() => {}}
                onSelect={onSelect}
            />,
        );
        const trigger = container.querySelector('.oj-device-select__trigger')!;
        fireEvent.keyDown(trigger, { key: 'ArrowDown' });
        const activeId = trigger.getAttribute('aria-activedescendant')!;
        expect(container.querySelector(`#${activeId}`)!.textContent).toContain('USB Mic');
        fireEvent.keyDown(trigger, { key: 'Enter' });
        expect(onSelect).toHaveBeenCalledWith('c');
    });

    it('reconciles the active descendant when controlled value or items change', () => {
        const onSelect = vi.fn();
        const shared = {
            ariaLabel: 'Microphone',
            open: true,
            onToggle: () => {},
            onSelect,
        };
        const { container, rerender } = render(
            <DeviceSelect {...shared} items={ITEMS} value="a" />,
        );
        const trigger = container.querySelector('.oj-device-select__trigger')!;
        fireEvent.keyDown(trigger, { key: 'ArrowDown' });

        rerender(<DeviceSelect {...shared} items={ITEMS} value="c" />);
        expect(container.querySelector(`#${trigger.getAttribute('aria-activedescendant')}`)!.textContent)
            .toContain('USB Mic');
        fireEvent.keyDown(trigger, { key: 'Enter' });
        expect(onSelect).toHaveBeenLastCalledWith('c');

        const reordered = [ITEMS[2]!, ITEMS[0]!];
        rerender(<DeviceSelect {...shared} items={reordered} value="a" />);
        expect(container.querySelector(`#${trigger.getAttribute('aria-activedescendant')}`)!.textContent)
            .toContain('Built-in Microphone');
        fireEvent.keyDown(trigger, { key: 'Enter' });
        expect(onSelect).toHaveBeenLastCalledWith('a');
    });

    it('supports Home, End, Escape and prefix typeahead', () => {
        const onToggle = vi.fn();
        const { container } = render(
            <DeviceSelect
                ariaLabel="Microphone"
                items={ITEMS}
                value="a"
                open
                onToggle={onToggle}
                onSelect={() => {}}
            />,
        );
        const trigger = container.querySelector('.oj-device-select__trigger')!;
        fireEvent.keyDown(trigger, { key: 'End' });
        expect(container.querySelector(`#${trigger.getAttribute('aria-activedescendant')}`)!.textContent)
            .toContain('USB Mic');
        fireEvent.keyDown(trigger, { key: 'Home' });
        expect(container.querySelector(`#${trigger.getAttribute('aria-activedescendant')}`)!.textContent)
            .toContain('Built-in Microphone');
        fireEvent.keyDown(trigger, { key: 's' });
        expect(container.querySelector(`#${trigger.getAttribute('aria-activedescendant')}`)!.textContent)
            .toContain('Scarlett 2i2');
        fireEvent.keyDown(trigger, { key: 'Escape' });
        expect(onToggle).toHaveBeenCalledTimes(1);
    });

    it('forwards disabled to the trigger and blocks toggling', () => {
        const onToggle = vi.fn();
        const { container } = render(
            <DeviceSelect
                ariaLabel="Microphone"
                items={ITEMS}
                value="a"
                open={false}
                disabled
                onToggle={onToggle}
                onSelect={() => {}}
            />,
        );
        const trigger = container.querySelector('.oj-device-select__trigger') as HTMLButtonElement;
        expect(trigger.disabled).toBe(true);
        trigger.click();
        expect(onToggle).not.toHaveBeenCalled();
    });

    it('fires onToggle when the trigger is clicked', () => {
        const onToggle = vi.fn();
        const { container } = render(
            <DeviceSelect
                ariaLabel="Microphone"
                items={ITEMS}
                value="a"
                open={false}
                onToggle={onToggle}
                onSelect={() => {}}
            />,
        );
        fireEvent.click(container.querySelector('.oj-device-select__trigger')!);
        expect(onToggle).toHaveBeenCalledTimes(1);
    });

    it('fires onSelect with the clicked device id', () => {
        const onSelect = vi.fn();
        const { container } = render(
            <DeviceSelect
                ariaLabel="Microphone"
                items={ITEMS}
                value="a"
                open
                onToggle={() => {}}
                onSelect={onSelect}
            />,
        );
        const options = container.querySelectorAll<HTMLButtonElement>(
            '.oj-device-select__option',
        );
        fireEvent.click(options[2]!);
        expect(onSelect).toHaveBeenCalledWith('c');
    });

    it('forwards native props and merges className onto the root', () => {
        const { container } = render(
            <DeviceSelect
                ariaLabel="Microphone"
                items={ITEMS}
                value="a"
                open={false}
                onToggle={() => {}}
                onSelect={() => {}}
                className="extra"
                data-testid="picker"
            />,
        );
        const root = container.querySelector('.oj-device-select')!;
        expect(root.className).toContain('extra');
        expect(root.getAttribute('data-testid')).toBe('picker');
    });

    it('opens upward when the pane that scrolls it has no room below', () => {
        const boxes = new Map<string, Partial<DOMRect>>([
            ['pane', { top: 0, bottom: 400, height: 400 }],
            ['oj-device-select', { top: 340, bottom: 372, height: 32 }],
            ['oj-device-select__list', { top: 376, bottom: 516, height: 140 }],
        ]);
        const measure = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
            const key = this.getAttribute('data-box') ?? [...this.classList].find((name) => boxes.has(name)) ?? '';
            return { top: 0, bottom: 0, height: 0, left: 0, right: 0, width: 0, x: 0, y: 0, ...boxes.get(key) } as DOMRect;
        });
        const picker = (open: boolean) => (
            <div data-box="pane" style={{ overflowY: 'auto' }}>
                <DeviceSelect ariaLabel="Input" items={ITEMS} value="a" open={open} onToggle={() => {}} onSelect={() => {}} />
            </div>
        );
        const { container, rerender } = render(picker(false));
        rerender(picker(true));
        expect(container.querySelector('.oj-device-select')!.className).toContain('is-upward');
        boxes.set('oj-device-select', { top: 20, bottom: 52, height: 32 });
        rerender(picker(false));
        rerender(picker(true));
        expect(container.querySelector('.oj-device-select')!.className).not.toContain('is-upward');
        measure.mockRestore();
    });

    it('opens upward when what lies over the end of the pane would hide it', () => {
        const boxes = new Map<string, Partial<DOMRect>>([
            ['pane', { top: 0, bottom: 800, height: 800 }],
            ['oj-device-select', { top: 340, bottom: 372, height: 32 }],
            ['oj-device-select__list', { top: 376, bottom: 516, height: 140 }],
        ]);
        const measure = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
            const key = this.getAttribute('data-box') ?? [...this.classList].find((name) => boxes.has(name)) ?? '';
            return { top: 0, bottom: 0, height: 0, left: 0, right: 0, width: 0, x: 0, y: 0, ...boxes.get(key) } as DOMRect;
        });
        const picker = (covered: string) => (
            <div key={covered} data-box="pane" style={{ overflowY: 'clip', scrollPaddingBottom: covered }}>
                <DeviceSelect ariaLabel="Input" items={ITEMS} value="a" open onToggle={() => {}} onSelect={() => {}} />
            </div>
        );
        const { container, rerender } = render(picker('0px'));
        expect(container.querySelector('.oj-device-select')!.className).not.toContain('is-upward');
        rerender(picker('350px'));
        expect(container.querySelector('.oj-device-select')!.className).toContain('is-upward');
        measure.mockRestore();
    });

    it('cuts a list too tall for either side to the room there is, and places it again as the pane scrolls', () => {
        const boxes = new Map<string, Partial<DOMRect>>([
            ['pane', { top: 0, bottom: 400, height: 400 }],
            ['oj-device-select', { top: 340, bottom: 372, height: 32 }],
            ['oj-device-select__list', { top: 376, bottom: 876, height: 500 }],
        ]);
        const measure = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
            const key = this.getAttribute('data-box') ?? [...this.classList].find((name) => boxes.has(name)) ?? '';
            return { top: 0, bottom: 0, height: 0, left: 0, right: 0, width: 0, x: 0, y: 0, ...boxes.get(key) } as DOMRect;
        });
        const picker = (className: string) => (
            <div data-box="pane" style={{ overflowY: 'auto' }}>
                <DeviceSelect className={className} ariaLabel="Input" items={ITEMS} value="a" open onToggle={() => {}} onSelect={() => {}} />
            </div>
        );
        const { container, rerender } = render(picker('one'));
        const root = container.querySelector<HTMLElement>('.oj-device-select')!;
        const list = container.querySelector<HTMLElement>('.oj-device-select__list')!;
        // Upward, as there is more room there, and cut to it: it scrolls inside.
        expect(root.className).toContain('is-upward');
        expect(list.style.maxHeight).toBe('332px');
        // Other class names keep its place.
        rerender(picker('two'));
        expect(root.className).toContain('is-upward');
        // The pane scrolls the trigger up to its top: the list goes below.
        boxes.set('oj-device-select', { top: 20, bottom: 52, height: 32 });
        fireEvent.scroll(container.querySelector('[data-box="pane"]')!);
        expect(root.className).not.toContain('is-upward');
        expect(list.style.maxHeight).toBe('340px');
        measure.mockRestore();
    });
});
