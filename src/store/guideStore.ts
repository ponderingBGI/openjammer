import { create } from 'zustand';

/** Whether the low-latency guide is open. */
const useGuideStore = create(() => ({ isOpen: false }));

export const useLowLatencyGuide = () => ({
  isOpen: useGuideStore((state) => state.isOpen),
  open: () => useGuideStore.setState({ isOpen: true }),
  close: () => useGuideStore.setState({ isOpen: false }),
});
