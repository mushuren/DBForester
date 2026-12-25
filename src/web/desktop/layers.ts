const layers: HTMLElement[] = [];
const listeners = new Set<() => void>();
export function registerDesktopLayer(element: HTMLElement) {
  layers.push(element);
  listeners.forEach(listener => listener());
  return () => {
    const index = layers.lastIndexOf(element);
    if (index >= 0) layers.splice(index, 1);
    listeners.forEach(listener => listener());
  };
}
export const desktopLayer = {
  getSnapshot: () => layers.at(-1) ?? null,
  subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
};
