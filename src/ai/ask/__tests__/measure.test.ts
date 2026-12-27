import { expect, it } from 'vitest';
import { analyzeAudio, bandsOf, course, measured, mixDiagnostics, mono, sectionArc, SILENT, stemMasking } from '../measure';

const RATE = 48_000;
const tone = (hz: number, level: number, seconds = 1) => Float32Array.from({ length: RATE * seconds }, (_, i) => level * Math.sin((2 * Math.PI * hz * i) / RATE));

it('tells in which range a sound lies', () => {
    expect(bandsOf(tone(100, 0.5), RATE)).toEqual([0, 100, 0, 0, 0, 0]);
    const high = tone(3_000, 0.5);
    const [, bass, , , highMid] = bandsOf(tone(100, 0.5).map((sample, i) => sample + high[i]!), RATE);
    expect(Math.abs(bass! - highMid!)).toBeLessThan(3);
});

it('says how loud it is, what is cut off, and that nothing is there', () => {
    const said = measured([tone(1_000, 0.5), tone(1_000, 0.5)], RATE);
    expect(said).toMatch(/^-6\.0 LUFS, peak -6\.0 dB; mid 100%$/);
    expect(measured([tone(1_000, 1.2)], RATE)).toContain('too loud and cut off');
    expect(measured([new Float32Array(RATE)], RATE)).toBe(SILENT);
});

it('says how it goes on from place to place', () => {
    const sound = new Float32Array(RATE * 3);
    sound.set(tone(500, 0.5), 0);
    sound.set(tone(500, 0.05), RATE);
    expect(course([sound], RATE, [0, 1, 2])).toBe('-9 -29 -inf');
    expect([...mono([Float32Array.of(1, 0), Float32Array.of(0, 0)])]).toEqual([0.5, 0]);
});

it('reports crest factor, stereo width, phase cancellation, L/R imbalance, and low-end warnings', () => {
    // Pure sine has crest factor ~3.0 dB; stereo identical channels -> mono (width ~0, corr +1.00, centered)
    const clean = analyzeAudio([tone(1_000, 0.5), tone(1_000, 0.5)], RATE);
    expect(clean.silent).toBe(false);
    expect(Math.abs(clean.crestDb - 3.01)).toBeLessThan(0.2);
    expect(clean.stereo?.correlation).toBeCloseTo(1, 2);
    expect(clean.stereo?.width).toBeCloseTo(0, 2);
    expect(Math.abs(clean.stereo?.balanceDb ?? 99)).toBeLessThan(0.1);
    expect(mixDiagnostics(clean)).toContain('stereo mono (corr +1.00, centered)');

    // Out-of-phase stereo (L = +x, R = -x) triggers phase cancellation warning
    const left = tone(440, 0.4);
    const rightInv = left.map((s) => -s);
    const phased = analyzeAudio([left, rightInv], RATE);
    expect(phased.stereo?.correlation).toBeCloseTo(-1, 2);
    expect(phased.notes.some((n) => n.includes('phase cancellation'))).toBe(true);
    expect(mixDiagnostics(phased)).toContain('phase cancellation');

    // Heavy left/right imbalance (> 3 dB) triggers lean warning
    const tilted = analyzeAudio([tone(1_000, 0.5), tone(1_000, 0.1)], RATE);
    expect(tilted.stereo?.balanceDb).toBeLessThan(-10);
    expect(tilted.notes.some((n) => n.includes('leans') && n.includes('left'))).toBe(true);

    // Heavy sub/bass energy triggers low-end warning
    const sub = analyzeAudio([tone(50, 0.5), tone(50, 0.5)], RATE);
    expect(sub.bands.sub + sub.bands.bass).toBeGreaterThanOrEqual(95);
    expect(sub.notes.some((n) => n.includes('heavy low end'))).toBe(true);

    // Inter-sample peak above -0.1 dBTP without sample clipping (>= 1.0):
    // Fs/4 (12 kHz @ 48 kHz) sine at amplitude 1.05 & phase pi/4 has sample peaks ±0.742 (< 1.0),
    // while true peak is +0.42 dBTP; band-limited 4x12 polyphase FIR must detect >= +0.3 dBTP and warn.
    const isp = Float32Array.from({ length: RATE }, (_, i) => 1.05 * Math.sin(Math.PI / 4 + (Math.PI / 2) * i));
    const ispAnalysis = analyzeAudio([isp], RATE);
    expect(ispAnalysis.clippedSamples).toBe(0);
    expect(ispAnalysis.peakDb).toBeLessThan(-2.0);
    expect(ispAnalysis.truePeakDb).toBeGreaterThanOrEqual(0.3);
    expect(ispAnalysis.truePeakDb).toBeLessThan(0.6);
    expect(ispAnalysis.notes.some((n) => n.includes('inter-sample peak'))).toBe(true);

    // Outer-tap inter-sample peak where the two adjacent samples at the peak interval are both 0:
    const scale = 0.95 / 0.99;
    const outerIsp = Float32Array.from(
        [0.59, -0.99, 0, -0.59, -0.59, 0.59, 0, 0, -0.99, 0, 0, 0.99, -0.59, -0.59, 0.99, -0.59],
        (v) => v * scale,
    );
    const outerAnalysis = analyzeAudio([outerIsp], RATE);
    expect(outerAnalysis.clippedSamples).toBe(0);
    expect(outerAnalysis.truePeakDb).toBeGreaterThanOrEqual(0.9);
    expect(outerAnalysis.notes.some((n) => n.includes('inter-sample peak'))).toBe(true);
});

it('tracks per-section energy arc and flags inverted chorus or flat dynamics', () => {
    // Healthy lift: dark quiet Intro -> Verse -> bright louder Chorus (no warnings)
    const lifted = new Float32Array(RATE * 3);
    lifted.set(tone(100, 0.1), 0);
    lifted.set(tone(800, 0.25), RATE);
    lifted.set(tone(4_000, 0.6), RATE * 2);
    const arcGood = sectionArc([lifted], RATE, [
        { name: 'Intro', fromSec: 0, toSec: 1 },
        { name: 'Verse', fromSec: 1, toSec: 2 },
        { name: 'Chorus', fromSec: 2, toSec: 3 },
    ]);
    expect(arcGood).toContain('Section arc: Intro');
    expect(arcGood).toContain('(dark)');
    expect(arcGood).toContain('Chorus');
    expect(arcGood).toContain('(bright)');
    expect(arcGood).not.toContain('Watch:');

    // Inverted energy: Chorus quieter than Verse triggers warning
    const inverted = new Float32Array(RATE * 2);
    inverted.set(tone(800, 0.5), 0);
    inverted.set(tone(800, 0.15), RATE);
    const arcInv = sectionArc([inverted], RATE, [
        { name: 'Verse', fromSec: 0, toSec: 1 },
        { name: 'Chorus', fromSec: 1, toSec: 2 },
    ]);
    expect(arcInv).toContain('Watch:');
    expect(arcInv).toContain('Chorus');
    expect(arcInv).toContain('quieter than Verse');

    // Flat energy across 3+ sections triggers dynamic contrast warning
    const flat = new Float32Array(RATE * 3);
    flat.set(tone(500, 0.3), 0);
    flat.set(tone(500, 0.31), RATE);
    flat.set(tone(500, 0.29), RATE * 2);
    const arcFlat = sectionArc([flat], RATE, [
        { name: 'Intro', fromSec: 0, toSec: 1 },
        { name: 'Verse', fromSec: 1, toSec: 2 },
        { name: 'Chorus', fromSec: 2, toSec: 3 },
    ]);
    expect(arcFlat).toContain('flat energy across sections');
});

it('detects low-end and midrange stem masking while staying quiet on well-separated stems', () => {
    const bass = analyzeAudio([tone(90, 0.4), tone(90, 0.4)], RATE);
    const muddyPad = analyzeAudio([tone(140, 0.35), tone(140, 0.35)], RATE);
    const brightLead = analyzeAudio([tone(3_500, 0.35), tone(3_500, 0.35)], RATE);
    const midKeys = analyzeAudio([tone(900, 0.35), tone(900, 0.35)], RATE);
    const midGuitar = analyzeAudio([tone(1_100, 0.35), tone(1_100, 0.35)], RATE);

    // Well-separated bass + bright lead: zero masking warnings
    expect(stemMasking([
        { name: 'Bass', analysis: bass },
        { name: 'Lead', analysis: brightLead },
    ])).toBe('');

    // Two low-end heavy stems at comparable level: flagged
    const lowClash = stemMasking([
        { name: 'Bass', analysis: bass },
        { name: 'Pad', analysis: muddyPad },
    ]);
    expect(lowClash).toContain('Masking:');
    expect(lowClash).toContain('Bass and Pad crowd the low end');

    // Two midrange stems with heavy spectral overlap: flagged
    const midClash = stemMasking([
        { name: 'Keys', analysis: midKeys },
        { name: 'Guitar', analysis: midGuitar },
    ]);
    expect(midClash).toContain('Masking:');
    expect(midClash).toContain('Keys and Guitar overlap in mid');
});
