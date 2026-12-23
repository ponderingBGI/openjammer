/**
 * Audio Device Detection Utility
 * Detects professional/low-latency audio interfaces by label pattern matching
 */

// Professional audio interface brand patterns
// These devices typically bypass standard Windows audio processing for lower latency
const PRO_AUDIO_PATTERNS = [
    // Focusrite
    /focusrite/i, /scarlett/i, /clarett/i,
    // Universal Audio
    /universal audio/i, /apollo/i, /volt/i,
    // PreSonus
    /presonus/i, /audiobox/i, /studio 24/i, /studio 26/i,
    // MOTU
    /motu/i, /\bm2\b|\bm4\b/i, /ultralite/i,
    // RME
    /\brme\b/i, /babyface/i, /fireface/i,
    // Native Instruments
    /native instruments/i, /komplete audio/i,
    // Steinberg
    /steinberg/i, /ur\d{2}c?/i,
    // Behringer
    /behringer/i, /\bumc\b/i, /u-phoria/i,
    // Audient
    /audient/i, /\bevo\b/i, /\bid\d{1,2}\b/i,
    // SSL
    /\bssl\b/i,
    // Mackie
    /mackie/i, /onyx/i,
    // Tascam
    /tascam/i,
    // Zoom
    /zoom.*audio/i, /\buac-\d/i,
    // M-Audio
    /m-audio/i, /\bair\b.*192/i,
    // Roland
    /roland/i, /rubix/i,
    // Yamaha (AG series for streaming/music)
    /yamaha.*ag/i,
    // Arturia
    /arturia/i, /audiofuse/i,
    // IK Multimedia
    /ik multimedia/i, /axe i\/o/i,
    // Apogee
    /apogee/i, /duet/i, /symphony/i,
    // Solid State Logic
    /solid state logic/i,
    // Generic USB audio interface patterns
    /audio interface/i, /\basio\b/i
];

/**
 * Detects if a device label indicates a professional/low-latency audio interface
 */
export function detectLowLatencyDevice(label: string): boolean {
    if (!label) return false;
    return PRO_AUDIO_PATTERNS.some(pattern => pattern.test(label));
}
