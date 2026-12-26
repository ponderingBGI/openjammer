/** The programs of a person's own that can do the asking, by the names they have here and there. */

import type { OwnProgram, Service } from '../ask/account';
import type { Program } from './shell';

const PROGRAMS: Partial<Record<Service, Program>> = { claudecode: 'claude', codex: 'codex', pi: 'pi', antigravity: 'agy' };

export const NAMES: Readonly<Record<Program, string>> = { claude: 'Claude Code', codex: 'Codex', pi: 'Pi', agy: 'Antigravity' };

/** Where a person signs in to each, for them to read. */
export const SIGN_IN: Readonly<Record<Program, string>> = { claude: 'Run claude in a terminal and sign in there.', codex: 'Run codex login in a terminal.', pi: 'Run pi in a terminal, then /login.', agy: 'Run agy in a terminal and sign in there.' };

export const serviceOf = (program: Program): OwnProgram => (Object.keys(PROGRAMS) as OwnProgram[]).find((service) => PROGRAMS[service] === program)!;

export const programOf = (service: Service): Program | undefined => PROGRAMS[service];
