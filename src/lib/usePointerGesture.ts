import { useEffect, useRef, type PointerEvent as ReactPointerEvent } from 'react';

/** Bind a gesture to the document that actually owns the initiating DOM element.
 * Panel hosts can be adopted into another native window without remounting React.
 * Every termination path removes listeners, including host adoption and unmount.
 */
export function usePointerGesture() {
  const active = useRef<() => void>();
  useEffect(() => () => active.current?.(), []);
  return (event: ReactPointerEvent, handlers: {
    move?: (event: PointerEvent) => void;
    finish: (event: PointerEvent) => void;
    cancel: () => void;
  }) => {
    active.current?.();
    const target = event.currentTarget;
    const document = target.ownerDocument;
    const owner = document.defaultView;
    if (!owner) return;
    const pointerId = event.pointerId;
    let done = false;
    const cleanup = () => {
      done = true;
      owner.removeEventListener('pointermove', move);
      owner.removeEventListener('pointerup', finish);
      owner.removeEventListener('pointercancel', pointerCancel);
      owner.removeEventListener('blur', cancel);
      owner.removeEventListener('pagehide', cancel);
      observer.disconnect();
      if (active.current === cancel) active.current = undefined;
    };
    const cancel = () => { if (!done) { cleanup(); handlers.cancel(); } };
    const move = (next: PointerEvent) => {
      if (next.pointerId !== pointerId) return;
      if (target.ownerDocument !== document || !target.isConnected) return cancel();
      handlers.move?.(next);
    };
    const finish = (next: PointerEvent) => { if (!done && next.pointerId === pointerId) { cleanup(); handlers.finish(next); } };
    const pointerCancel = (next: PointerEvent) => { if (next.pointerId === pointerId) cancel(); };
    const observer = new MutationObserver(() => { if (target.ownerDocument !== document || !target.isConnected) cancel(); });
    observer.observe(document, { childList: true, subtree: true });
    active.current = cancel;
    owner.addEventListener('pointermove', move);
    owner.addEventListener('pointerup', finish);
    owner.addEventListener('pointercancel', pointerCancel);
    owner.addEventListener('blur', cancel);
    owner.addEventListener('pagehide', cancel);
  };
}
