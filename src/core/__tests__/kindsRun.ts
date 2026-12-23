/**
 * Imported by every integration file on a real engine: a test fails when any
 * engine it talked to said that a kind cannot run here. An engine that cannot
 * build a kind (no compiler it can reach, no module built ahead of time) still
 * serves what it can, and most checks pass on a patch whose kinds never ran;
 * this makes that a failure instead of a line on stderr.
 *
 * It listens where every session hears the engine: the `problem` event of
 * `CoreSession`, whichever store or binding the test attached.
 */

import { afterEach, expect } from 'vitest';
import { CoreSession } from '../CoreSession';

const UNRUNNABLE = 'cannot run here';
const said: string[] = [];

type Emit = (this: CoreSession, event: string, ...args: unknown[]) => void;
const session = CoreSession.prototype as unknown as { emit: Emit };
const emit = session.emit;
session.emit = function (this: CoreSession, event: string, ...args: unknown[]) {
    const text = args[0];
    if (event === 'problem' && typeof text === 'string' && text.includes(UNRUNNABLE)) said.push(text);
    emit.call(this, event, ...args);
};

afterEach(() => {
    const now = said.splice(0);
    expect(now, 'an engine said that a kind cannot run here: every kind a test uses must run').toEqual([]);
});
