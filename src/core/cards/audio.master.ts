import { PICTURE_HEIGHT, type Card } from './card';

export default {
    words: 'mastering, loudness, lufs, limiter, maximizer, loud, reference, finish',
    remark: 'what the whole song goes through last, once, right before the speaker: gain makes the song louder and ceiling is what it never gets past, so put no limiter beside it',
    panel: { extraHeight: PICTURE_HEIGHT, width: 258 },
    folded: ['compare'],
    pictured: ['gain', 'ceiling'],
} satisfies Card;
