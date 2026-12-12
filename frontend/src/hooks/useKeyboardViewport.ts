import { useEffect, useState } from 'react';

/**
 * The part of the screen still visible while a phone keyboard is up, or null
 * when nothing covers it (keyboard down, or no visualViewport).
 *
 * iOS Safari sizes `position: fixed; inset: 0` to the layout viewport, which
 * the keyboard does not shrink, and after the keyboard closes it can leave a
 * fixed layer painted at the keyboard-open size: a bottom sheet cut off at the
 * old keyboard line, the page undimmed below it. Pinning the layer to this box
 * while the keyboard is up, and letting go when it closes, makes the browser
 * lay it out again both times.
 */
export function useKeyboardViewport(active: boolean): { top: number; height: number } | null {
  const [box, setBox] = useState<{ top: number; height: number } | null>(null);

  useEffect(() => {
    const vv = typeof window !== 'undefined' ? window.visualViewport : null;
    if (!active || !vv) return;
    const update = () => {
      // Covered by more than a toolbar's worth, at no zoom: a keyboard. A pinch
      // zoom shrinks the visible box too, but it changes the scale.
      const covered = Math.abs((vv.scale || 1) - 1) < 0.01 && window.innerHeight - vv.height > 80;
      setBox((prev) => {
        if (!covered) return null;
        const next = { top: Math.round(vv.offsetTop), height: Math.round(vv.height) };
        return prev && prev.top === next.top && prev.height === next.height ? prev : next;
      });
    };
    update();
    vv.addEventListener('resize', update);
    vv.addEventListener('scroll', update);
    return () => {
      vv.removeEventListener('resize', update);
      vv.removeEventListener('scroll', update);
    };
  }, [active]);

  // A closed dialog never pins, whatever the last reading was.
  return active ? box : null;
}
