/**
 * The recorded take in `two-takes.workflow.json`, for the tests that supply its bytes.
 *
 * The old app's own code wrote that file (its song verbs, its save step and its
 * workflow writer) before that code was removed. It is frozen: never edit it.
 *
 * The song: two tracks of 3/4 at 92 BPM. "Keys" plays an electric piano
 * through a low-pass into the song's speaker, two clips of one riff, a lane
 * of its gain and one of the filter's frequency. "Vox" is a sound track (its
 * ref is a microphone, as the old app's audio tracks were) with one recorded
 * take, at a gain, faded in and out. A mark, and a loop over two bars. The old
 * song held one tempo and one meter, so it has no changes of either.
 */

/** The asset number the old engine gave the recorded take: the test supplies its bytes under it. */
export const TAKE_ASSET = '2a';
/** How long the take was, in frames at 48 kHz: one second. */
export const TAKE_FRAMES = 48_000;
