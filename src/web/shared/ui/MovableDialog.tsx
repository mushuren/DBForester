import { useLayoutEffect, useRef, type ReactNode } from 'react';

const interactive = 'a, button, input, select, textarea, label, summary, [contenteditable], [role="button"], [role="link"], [tabindex]';

function enableMovement(panel: HTMLElement, content: HTMLElement, body: HTMLElement, area: HTMLElement) {
  let x = 0, y = 0;
  let gesture: AbortController | undefined;

  function moveTo(nextX: number, nextY: number) {
    // Layout offsets ignore our translation and Ant Design's opening zoom.
    const inset = parseFloat(getComputedStyle(area).paddingTop);
    const left = panel.offsetLeft, top = panel.offsetTop;
    x = Math.max(inset - left, Math.min(nextX, area.clientWidth - inset - left - panel.offsetWidth));
    y = Math.max(inset - top, Math.min(nextY, area.clientHeight - inset - top - panel.offsetHeight));
    panel.style.translate = x || y ? `${x}px ${y}px` : '';
  }

  function stop() {
    gesture?.abort();
    gesture = undefined;
  }

  function isDragRegion(hit: Element, clientY: number) {
    // The body follows the complete title, including wrapped text and the gap below it.
    const bounds = body.getBoundingClientRect();
    if (clientY < bounds.top || hit.closest('[data-dialog-drag]')) return true;

    // Extend only the side padding alongside an optional intro. Leave the scrollbar alone.
    if (hit !== content || clientY >= bounds.bottom) return false;
    const intro = body.querySelector(':scope > [data-dialog-drag="intro"]');
    return !!intro && clientY < intro.getBoundingClientRect().bottom;
  }

  function start(event: PointerEvent) {
    const { pointerId, clientX, clientY } = event;
    if (event.button !== 0 || !event.isPrimary) return;
    // A touch in the padding may be retargeted to a nearby button. Use the actual contact point.
    const hit = document.elementFromPoint(clientX, clientY);
    if (!hit || hit.closest('.ant-modal-content') !== content || content.contains(hit.closest(interactive))) return;
    if (!isDragRegion(hit, clientY)) return;

    // Avoid transferring focus away from a field or clearing a text selection.
    event.preventDefault();
    content.setPointerCapture(pointerId);
    gesture = new AbortController();
    const { signal } = gesture;
    const initialX = x, initialY = y;
    let moving = false;

    content.addEventListener('pointermove', e => {
      if (e.pointerId !== pointerId) return;
      const dx = e.clientX - clientX, dy = e.clientY - clientY;
      if (!moving && Math.hypot(dx, dy) <= 4) return;
      moving = true;
      moveTo(initialX + dx, initialY + dy);
    }, { signal });

    // A second touch, another modal taking focus or a lost pointer ends the drag.
    document.addEventListener('pointerdown', stop, { capture: true, signal });
    document.addEventListener('focusin', e => {
      if (!panel.contains(e.target as Node)) stop();
    }, { signal });
    window.addEventListener('blur', stop, { signal });
    content.addEventListener('lostpointercapture', stop, { signal });
    signal.addEventListener('abort', () => {
      if (content.hasPointerCapture(pointerId)) content.releasePointerCapture(pointerId);
    });
  }

  function preventNativeDrag(event: Event) {
    if (gesture && event.cancelable) event.preventDefault();
  }

  const observer = new ResizeObserver(() => {
    if (!panel.getClientRects().length) {
      // Some forms stay mounted while the dialog is closed.
      stop();
      x = y = 0;
      panel.style.translate = '';
    } else if (x || y) {
      moveTo(x, y);
    }
  });
  observer.observe(panel);
  observer.observe(area);
  content.addEventListener('pointerdown', start);
  content.addEventListener('dragstart', preventNativeDrag);
  // Blank padding belongs to the content element. Keep normal touch scrolling outside a drag.
  content.addEventListener('touchstart', preventNativeDrag, { passive: false });
  return () => {
    stop();
    observer.disconnect();
    content.removeEventListener('pointerdown', start);
    content.removeEventListener('dragstart', preventNativeDrag);
    content.removeEventListener('touchstart', preventNativeDrag);
  };
}

export function MovableDialog({ children }: { children: ReactNode }) {
  const frame = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const panel = frame.current?.closest<HTMLElement>('.ant-modal');
    const area = panel?.closest<HTMLElement>('.app-dialog-wrap');
    const content = frame.current?.querySelector<HTMLElement>('.ant-modal-content');
    // Confirm dialogs put both the icon and visible title inside the ordinary modal body.
    const body = content?.querySelector<HTMLElement>(
      panel?.classList.contains('ant-modal-confirm') ? '.ant-modal-confirm-content' : '.ant-modal-body',
    );
    if (panel && area && content && body) return enableMovement(panel, content, body, area);
  }, []);
  return <div ref={frame}>{children}</div>;
}
