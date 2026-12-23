/**
 * OnboardingHost — what actually happens when the third question is answered.
 *
 * The order here is the whole contract, and it is deliberate:
 *   1. THEME first, so the studio behind the overlay is already wearing the
 *      answer when the overlay lifts.
 *   2. ANSWERS second, which takes the overlay down.
 *   3. RIG last: added to the served patch through the old-project importer
 *      (`core/coreOnboarding.ts`), one history entry, `Ctrl+Z` removes it.
 *
 * There is no AudioContext to unlock: the engine plays.
 */

import { useCallback } from 'react';
import { applyTheme, getThemeById, saveThemeId } from '@openjammer/oj-tokens';
import { useOnboardingStore, type OnboardingAnswers } from '../../store/onboardingStore';
import { logger } from '../../utils/log';
import { reportLostNodes, useImportReport } from '../Dialogs/importReportStore';
import { toast } from 'sonner';
import { Onboarding } from './Onboarding';

const log = logger('onboarding');

/**
 * The first run's rig on the core, said when it fails: a toast that stays,
 * with Try again. The answers are kept either way; a retry adds the rig only
 * to a patch that is still empty, so a rig never comes in twice.
 */
async function firstRigOnCore(chosen: OnboardingAnswers, retry: boolean): Promise<void> {
    const again = { label: 'Try again', onClick: () => { void firstRigOnCore(chosen, true); } };
    let outcome: Awaited<ReturnType<typeof import('../../core/coreOnboarding').addFirstRig>>;
    try {
        // The importer is loaded on demand: a load that fails (the network, a
        // new build) is said like any other failure, not lost.
        const { addFirstRig } = await import('../../core/coreOnboarding');
        outcome = await addFirstRig(chosen.goal, chosen.exp, retry);
    } catch (error) {
        log.warn('the rig could not be added on the core', { error });
        toast.error('Your rig could not be added', { description: 'The part of the app that adds it did not load.', action: again, duration: Infinity });
        return;
    }
    if ('added' in outcome) {
        if (reportLostNodes(outcome.added)) useImportReport.getState().show(outcome.added);
        return;
    }
    if ('notEmpty' in outcome) {
        toast.info('The rig was not added again', {
            description: 'The patch has nodes in it now, perhaps part of the rig. Ctrl+Z takes back what came, then try again.',
            action: again,
            duration: Infinity,
        });
        return;
    }
    log.warn('the rig could not be added on the core', { why: outcome.failed });
    toast.error('Your rig could not be added', { description: `${outcome.failed[0]?.toUpperCase() ?? ''}${outcome.failed.slice(1)}.`, action: again, duration: Infinity });
}

export function OnboardingHost() {
    const answers = useOnboardingStore((state) => state.answers);

    const finish = useCallback((chosen: OnboardingAnswers) => {
        // 1 — theme.
        const theme = getThemeById(chosen.theme);
        if (theme) {
            applyTheme(theme);
            saveThemeId(chosen.theme);
        }
        // 2 — the answers; the overlay lifts on this state change.
        useOnboardingStore.getState().complete(chosen);
        // 3 — the rig, added to the served patch as an import (one undo step;
        // what the core cannot carry is said).
        void firstRigOnCore(chosen, false);
    }, []);

    if (answers) return null;
    return <Onboarding onFinish={finish} />;
}
