/** What an assistant asks before it does something on the computer: one question at a time, and no answer is a no. */

import { create } from 'zustand';

interface Question {
    /** Who asks. */
    name: string;
    /** What it wants to do, in its own words. */
    what: string;
    answer: (yes: boolean) => void;
}

/** What is asked now is the first. */
export const useQuestions = create<{ questions: Question[] }>(() => ({ questions: [] }));

/** Ask the person. A no when `signal` ends first. */
export function ask(name: string, what: string, signal: AbortSignal): Promise<boolean> {
    return new Promise((resolve) => {
        const answer = (yes: boolean) => {
            useQuestions.setState(({ questions }) => ({ questions: questions.filter((one) => one !== question) }));
            signal.removeEventListener('abort', no);
            resolve(yes);
        };
        const no = () => answer(false);
        const question: Question = { name, what, answer };
        if (signal.aborted) return resolve(false);
        signal.addEventListener('abort', no, { once: true });
        useQuestions.setState(({ questions }) => ({ questions: [...questions, question] }));
    });
}
