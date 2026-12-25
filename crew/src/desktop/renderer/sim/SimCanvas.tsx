// The canvas in React: size, mouse, fingers, and one drawing loop that stops when hidden.
import { useEffect, useRef, useState } from 'react';
import { getStore, isDark, set, useStore, world, type Selection } from '../store.js';
import { fit, freeArea, Renderer, type Camera } from './render.js';

export interface Inset {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

const ZOOM = { min: 3, max: 96 };

export function SimCanvas({ inset, still = false }: { inset: Inset; still?: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const insetRef = useRef(inset);
  insetRef.current = inset;
  const free = useRef<Camera | null>(null);
  const [moved, setMoved] = useState(false);
  const [words, setWords] = useState('');
  const view = useStore((s) => s.view);
  const focus = useStore((s) => s.focus);
  const focused = focus && !still ? view?.state.members.find((m) => m.id === focus) : undefined;

  useEffect(() => setWords(world.describe()), [view]);
  // Looking at one laptop, or at everything again, ends a view that was moved by hand.
  useEffect(() => {
    free.current = null;
    setMoved(false);
  }, [focus]);

  useEffect(() => {
    const el = ref.current!;
    const c = el.getContext('2d')!;
    const r = new Renderer();
    const less = matchMedia('(prefers-reduced-motion: reduce)');
    let cam: Camera | null = null;
    let hover: Selection = null;
    let raf = 0;
    let last = performance.now();
    let size = { w: 0, h: 0, dpr: 1 };

    const measure = () => {
      const b = el.getBoundingClientRect();
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      size = { w: b.width, h: b.height, dpr };
      el.width = Math.round(b.width * dpr);
      el.height = Math.round(b.height * dpr);
    };
    const seen = new ResizeObserver(measure);
    seen.observe(el);
    measure();

    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      if (document.hidden || !size.w) return;
      // After a pause (another window in front), catch up in small steps instead of showing old news.
      const dt = Math.min(3, (now - last) / 1000);
      last = now;
      world.calm = less.matches;
      const area = freeArea(size.w, size.h, insetRef.current);
      world.setArea(area.w, area.h, !cam);
      for (let left = dt; left > 0; left -= 0.05) world.step(Math.min(0.05, left));
      const goal = free.current ?? fit(world, size.w, size.h, insetRef.current, still ? null : getStore().focus);
      const k = cam && !free.current && !less.matches ? 1 - Math.exp(-dt * 6) : 1;
      cam = cam ? { x: cam.x + (goal.x - cam.x) * k, y: cam.y + (goal.y - cam.y) * k, k: cam.k + (goal.k - cam.k) * k } : goal;
      r.draw(c, world, cam, { width: size.w, height: size.h, dpr: size.dpr, dark: isDark(), selection: getStore().selection, hover });
    };
    raf = requestAnimationFrame(frame);

    const find = (e: PointerEvent | MouseEvent): Selection => {
      const b = el.getBoundingClientRect();
      const x = e.clientX - b.left;
      const y = e.clientY - b.top;
      for (let i = r.hits.length - 1; i >= 0; i--) {
        const h = r.hits[i];
        if (x >= h.x && x <= h.x + h.w && y >= h.y && y <= h.y + h.h) return h.sel;
      }
      return null;
    };
    /** The laptop under a point, whatever stands on it. */
    const laptopAt = (e: MouseEvent): string | null => {
      const s = find(e);
      if (s?.kind === 'member') return s.id;
      return (s?.kind === 'worker' && world.robots.get(s.id)?.member) || null;
    };

    const look = (to: Camera) => {
      free.current = to;
      setMoved(true);
    };
    /** Zoom so that the point under the mouse or between the fingers stays where it is. */
    const zoomAt = (from: Camera, clientX: number, clientY: number, k: number): Camera => {
      const b = el.getBoundingClientRect();
      const px = clientX - b.left - b.width / 2;
      const py = clientY - b.top - b.height / 2;
      const to = Math.max(ZOOM.min, Math.min(ZOOM.max, k));
      return { k: to, x: from.x + px / from.k - px / to, y: from.y + py / from.k - py / to };
    };

    // One finger or the mouse moves the table, two fingers also zoom.
    const fingers = new Map<number, { x: number; y: number }>();
    const middle = () => {
      const p = [...fingers.values()];
      const x = p.reduce((a, q) => a + q.x, 0) / p.length;
      const y = p.reduce((a, q) => a + q.y, 0) / p.length;
      return { x, y, spread: p.length > 1 ? Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y) : 0 };
    };
    let drag: { from: ReturnType<typeof middle>; cam: Camera; far: boolean } | null = null;
    const grab = (far: boolean) => (drag = fingers.size && cam ? { from: middle(), cam: { ...cam }, far } : null);
    const down = (e: PointerEvent) => {
      if (still || e.button !== 0) return;
      el.setPointerCapture(e.pointerId);
      fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      grab(fingers.size > 1);
    };
    const move = (e: PointerEvent) => {
      if (still) return;
      if (!fingers.has(e.pointerId)) {
        hover = e.pointerType === 'touch' ? null : find(e);
        el.style.cursor = hover ? 'pointer' : 'grab';
        return;
      }
      fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (!drag) return;
      const now = middle();
      const [dx, dy] = [now.x - drag.from.x, now.y - drag.from.y];
      if (Math.hypot(dx, dy) > (e.pointerType === 'touch' ? 9 : 5)) drag.far = true;
      if (!drag.far) return;
      const moved = { k: drag.cam.k, x: drag.cam.x - dx / drag.cam.k, y: drag.cam.y - dy / drag.cam.k };
      look(drag.from.spread && now.spread ? zoomAt(moved, now.x, now.y, (drag.cam.k * now.spread) / drag.from.spread) : moved);
    };
    const up = (e: PointerEvent) => {
      if (!fingers.delete(e.pointerId)) return;
      if (drag && !drag.far && e.type === 'pointerup') set({ selection: find(e) });
      grab(true);
    };
    const out = () => (hover = null);
    const twice = (e: MouseEvent) => {
      if (still) return;
      const id = laptopAt(e);
      set({ focus: id && id !== getStore().focus ? id : null });
    };
    const wheel = (e: WheelEvent) => {
      if (still || !cam) return;
      e.preventDefault();
      if (e.ctrlKey || Math.abs(e.deltaY) > Math.abs(e.deltaX)) look(zoomAt(cam, e.clientX, e.clientY, cam.k * Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0016))));
      else look({ ...cam, x: cam.x + e.deltaX / cam.k });
      cam = free.current;
    };
    el.addEventListener('pointerdown', down);
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    el.addEventListener('pointerleave', out);
    el.addEventListener('dblclick', twice);
    el.addEventListener('wheel', wheel, { passive: false });
    return () => {
      cancelAnimationFrame(raf);
      seen.disconnect();
      el.removeEventListener('pointerdown', down);
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
      el.removeEventListener('pointerleave', out);
      el.removeEventListener('dblclick', twice);
      el.removeEventListener('wheel', wheel);
    };
  }, [still]);

  return (
    <>
      <canvas ref={ref} className="sim" role="img" aria-label={`The table. ${words}`} />
      {(moved || focused) && !still && (
        <button
          className="btn small fitbtn"
          style={{ right: inset.right + 16, bottom: inset.bottom + 14 }}
          onClick={() => {
            free.current = null;
            setMoved(false);
            set({ focus: null });
          }}
        >
          Show everything
        </button>
      )}
    </>
  );
}
