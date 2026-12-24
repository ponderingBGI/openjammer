/**
 * The pictures of choices, by their word: a kind whose `choices=` are all here
 * shows them as pictures, whoever wrote it. One path each, on 22 by 20.
 */

export const CHOICE_PATHS: Readonly<Record<string, string>> = {
    // What a filter keeps.
    'low-pass': 'M2 6H11C15 6 16 9 18 14',
    'high-pass': 'M4 14C6 9 7 6 11 6H20',
    'band-pass': 'M3 14C7 13 8 5 11 5S15 13 19 14',
    notch: 'M2 6H7C10 6 10 14 11 14S12 6 15 6H20',
    // How a wave goes.
    sine: 'M2 15C6 15 7 5 11 5S16 15 20 15',
    rise: 'M3 15L17 5V15',
    fall: 'M5 15V5L19 15',
    pulse: 'M3 15V5H11V15H19',
    // Which key comes next: each dash is a note.
    up: 'M3 15H7M9 10H13M15 5H19',
    down: 'M3 5H7M9 10H13M15 15H19',
    up_and_down: 'M1.5 15H5M6.5 10H10M11.5 5H15M16.5 10H20',
    as_played: 'M3 9H7M9 15H13M15 5H19',
    // A shape, and how a picture sits in a frame.
    box: 'M4 5H18V15H4Z',
    ellipse: 'M4 10A7 5 0 1 0 18 10A7 5 0 1 0 4 10',
    contain: 'M3 4H19V16H3ZM8 4V16M14 4V16',
    cover: 'M6 6H16V14H6ZM6 2.5V6M16 2.5V6M6 14V17.5M16 14V17.5',
    stretch: 'M3 4H19V16H3ZM6 10H16M8 8L6 10L8 12M14 8L16 10L14 12',
};

/** Lengths as they are written over a note, for choices that are all of them. */
export const LENGTHS: Readonly<Record<string, string>> = {
    '4_beats': '4', '2_beats': '2', '1_beat': '1', half_a_beat: '½', a_quarter: '¼', an_eighth: '⅛',
};

export const allLengths = (words: readonly string[]): boolean => words.every((word) => Object.hasOwn(LENGTHS, word));

/** Whether every one of these words has a picture. */
export const allPictured = (words: readonly string[]): boolean => words.every((word) => Object.hasOwn(CHOICE_PATHS, word));
