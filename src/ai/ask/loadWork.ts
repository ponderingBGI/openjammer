/** Fetch {@link ./work}, once. Called as soon as an ask is likely, so that nobody waits for it. */
export const loadAskWork = () => import('./work');
