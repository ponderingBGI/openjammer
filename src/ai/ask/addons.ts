/**
 * `addons`: what the person has at hand in the app, for an agent to read and,
 * when they ask, to add to or take from. It is this computer's choice and no
 * part of the patch, so not of undo either. Whether a dropped file may add
 * what it needs without a question is the person's own to say: an agent reads
 * it and cannot change it.
 */

import type { CoreGraphBinding } from '../../core/coreGraph';
import type { Addon } from '../../core/protocol';
import type { Found } from './runTool';

/** One add-on in a line. */
function printAddon(addon: Addon): string {
    const brings = [
        addon.kinds.join(', '),
        addon.plugins.length ? `the ${addon.plugins.join(', ')} plugins installed here` : '',
        addon.surface ?? '',
        addon.opens.length ? `opens ${[...new Set(addon.opens.map(({ ending }) => ending))].join(' ')}` : '',
    ].filter(Boolean);
    return `${addon.id} (${addon.stays ? 'always there' : addon.on ? 'there' : addon.desktop ? 'not there, desktop app only' : 'not there'}): ${brings.join('; ')}`;
}

export async function changeAddons(binding: CoreGraphBinding, args: Record<string, unknown>): Promise<Found> {
    const { session } = binding;
    const { addons } = await session.addons();
    const add = typeof args.add === 'string' ? args.add.trim() : '';
    const remove = typeof args.remove === 'string' ? args.remove.trim() : '';
    if (add && remove) return { ok: false, summary: 'addons: add one or remove one, not both at once.' };
    const id = add || remove;
    if (!id) return { ok: true, summary: addons.map(printAddon).join('\n') };
    // Only an id that is there goes into the request.
    const addon = addons.find((one) => one.id === id);
    if (!addon) return { ok: false, summary: `There is no add-on ${id}. There are: ${addons.map((one) => one.id).join(', ')}.` };
    if (addon.on === !!add) return { ok: true, summary: 'It is so already.' };
    const answer = await session.request(`addon ${add ? 'add' : 'remove'} ${addon.id}`);
    if (!answer.ok) return { ok: false, summary: answer.reasons.join('; ') || 'The engine did not take it.' };
    if (remove) return { ok: true, summary: `${addon.title} is out. What uses it plays on.` };
    if (!addon.plugins.length) return { ok: true, summary: `${addon.title} is in.` };
    const scan = await session.scan();
    // The page looks by itself once a format comes in, so a scan may be running by now.
    const looking = scan.ok || scan.reasons.some((why) => why.includes('a scan is running'));
    return { ok: true, summary: `${addon.title} is in. ${looking ? 'The plugins on this computer are being looked for: in a moment `look` at the kinds lists them.' : `The plugins could not be looked for: ${scan.reasons.join('; ')}`}` };
}
