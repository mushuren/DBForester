import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { usePageActive } from '../workspace/activity';

/** Navigation stays natural-height and only sticks when all of it fits on screen. */
export default function CommandWorkspace({navigation, navigationLabel, children, fixed = false, className = ''}: {
  navigation: ReactNode; navigationLabel: string; children: ReactNode; fixed?: boolean; className?: string;
}) {
  const active = usePageActive();
  const navigationRef = useRef<HTMLElement>(null);
  const [sticky, setSticky] = useState(false);
  useLayoutEffect(() => {
    const element = navigationRef.current;
    if (fixed || !active || !element) return;
    let frame = 0;
    const measure = () => setSticky(window.matchMedia('(min-width: 992px)').matches &&
      element.getBoundingClientRect().height <= window.innerHeight - 32);
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    };
    const observer = new ResizeObserver(schedule);
    observer.observe(element);
    window.addEventListener('resize', schedule);
    measure();
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', schedule);
      cancelAnimationFrame(frame);
    };
  }, [active, fixed]);
  return <div className={'command-workspace' + (fixed ? ' command-workspace-fixed' : '')+' '+className}>
    <aside ref={navigationRef} className="command-navigation" aria-label={navigationLabel} data-sticky={sticky}>
      <div className="command-navigation-content">{navigation}</div>
    </aside>
    <div className="command-main">{children}</div>
  </div>;
}
