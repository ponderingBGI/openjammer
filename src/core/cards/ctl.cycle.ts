import type { Card } from './card';

export default {
    remark: 'keeps time with the song by itself: for a wobble, a swell or a duck on every beat wire its value to the number and set low and high to what that number should reach; sine is lowest on the beat',
    // Position and tempo follow the song with no wire.
    folded: ['position', 'bpm'],
    socketOnly: ['position', 'bpm'],
} satisfies Card;
