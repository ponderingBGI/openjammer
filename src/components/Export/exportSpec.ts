import type { BounceSpec } from './types';

export function safeExportFilename(name: string | null | undefined): string {
    const cleaned = (name || 'OpenJammer song')
        .replace(/[\\/:*?"<>|]/g, '-')
        .split('').filter((character) => character.charCodeAt(0) >= 32).join('')
        .replace(/\s+/g, ' ')
        .trim();
    return cleaned || 'OpenJammer song';
}

export function extensionFor(spec: Pick<BounceSpec, 'format'>): string {
    return spec.format === 'flac' ? 'flac' : 'wav';
}

export function joinExportPath(directory: string, filename: string, spec: BounceSpec): string {
    const separator = directory.includes('\\') && !directory.includes('/') ? '\\' : '/';
    return `${directory.replace(/[\\/]+$/, '')}${separator}${safeExportFilename(filename)}.${extensionFor(spec)}`;
}

export function peakWarning(peakDbfs: number): boolean {
    return Number.isFinite(peakDbfs) && peakDbfs > -1;
}

export function clipWarning(clippedSampleCount: number): boolean {
    return clippedSampleCount > 0;
}
