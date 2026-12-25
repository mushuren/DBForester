import type { Point, Rectangle, Size } from 'electron';

const clamp = (value: number, start: number, extent: number) => Math.max(start, Math.min(Math.round(value), start + extent));

// Crossing a shared edge does not make a window inaccessible. Coverage can
// only be lost when a display ends along either axis, including at a taskbar.
function visibleAcrossDisplays(rect: Rectangle, areas: Rectangle[]) {
  const xs = [rect.x, ...areas.map(a => a.x + a.width).filter(x => x > rect.x && x < rect.x + rect.width)];
  const ys = [rect.y, ...areas.map(a => a.y + a.height).filter(y => y > rect.y && y < rect.y + rect.height)];
  return xs.every(x => ys.every(y => areas.some(a =>
    x >= a.x && x < a.x + a.width && y >= a.y && y < a.y + a.height)));
}

// All coordinates are display-independent, including negative origins on secondary monitors.
export function promptBounds(area: Rectangle, parent: Rectangle, height: number, current?: Rectangle, areas = [area]): Rectangle {
  const width = Math.min(520, area.width);
  // Leave room to pick up even a long prompt on a small screen.
  height = Math.min(Math.ceil(height), Math.max(1, area.height - 40));
  const x = current?.x ?? Math.round(parent.x + (parent.width - width) / 2);
  const y = current?.y ?? Math.round(parent.y + (parent.height - height) / 2);
  const desired = { x, y, width, height };
  if (areas.length > 1 && visibleAcrossDisplays(desired, areas)) return desired;
  return { width, height, x: clamp(x, area.x, area.width - width), y: clamp(y, area.y, area.height - height) };
}

export function trayBounds(area: Rectangle, anchor: Point, size: Size): Rectangle {
  const width = Math.min(area.width, size.width);
  const height = Math.min(area.height, size.height);
  const x = anchor.x + width <= area.x + area.width ? anchor.x : anchor.x - width;
  const y = anchor.y + height <= area.y + area.height ? anchor.y : anchor.y - height;
  return {
    x: clamp(x, area.x, area.width - width), y: clamp(y, area.y, area.height - height), width, height,
  };
}
