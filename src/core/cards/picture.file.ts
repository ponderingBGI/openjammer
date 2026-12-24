import type { Card } from './card';

export default {
    name: 'Photo',
    words: 'picture, image, jpg, png',
    // A Photo's file is dropped, pasted or chosen on its picture.
    inputsWhenWired: ['file'],
} satisfies Card;
