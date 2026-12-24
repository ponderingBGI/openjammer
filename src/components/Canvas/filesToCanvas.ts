import { coreParts } from '../../core/coreParts';
import { useCanvasNavigationStore } from '../../store/canvasNavigationStore';
import { placeInSight } from '../../utils/canvasInSight';
import type { Dropped } from '../../utils/droppedFiles';

/** Files on the canvas, where there is room in sight: each is the card that opens it. */
export function filesToCanvas(files: readonly (File | Dropped)[]): void {
    const level = useCanvasNavigationStore.getState().currentViewNodeId;
    void coreParts()?.dropFiles(files, placeInSight({ width: 260, height: 200 }, level), level);
}

/** Choose files of the computer, for what letting them go on the canvas does. */
export function openFiles(): void {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.addEventListener('change', () => filesToCanvas([...input.files ?? []]), { once: true });
    input.click();
}
