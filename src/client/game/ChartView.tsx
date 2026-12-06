import { useEffect, useMemo, useRef, useState } from 'react';
import { buildChart } from './chart.ts';
import type { WorldStore } from './store.ts';

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export function ChartView({ store, version }: { store: WorldStore; version: number }) {
  const ref = useRef<SVGSVGElement>(null);
  const [built, setBuilt] = useState(0);
  const lastBuild = useRef(0);
  const [box, setBox] = useState<Box | null>(null);

  useEffect(() => {
    store.want([...store.generated]);
    void store.loadTrails();
  }, [store]);

  // Rebuild at most once a second while things move.
  useEffect(() => {
    const wait = Math.max(0, 1000 - (performance.now() - lastBuild.current));
    const t = window.setTimeout(() => {
      lastBuild.current = performance.now();
      setBuilt((n) => n + 1);
    }, wait);
    return () => window.clearTimeout(t);
  }, [version]);

  const model = useMemo(() => buildChart(store), [store, built]);

  useEffect(() => {
    if (!model || box) return;
    const el = ref.current;
    const aspect = el ? el.clientWidth / Math.max(1, el.clientHeight) : 1;
    const me = store.myAdventurer();
    const cx = me ? me.x : model.x0 + model.w / 2;
    const cy = me ? me.y : model.y0 + model.h / 2;
    const h = Math.min(Math.max(model.h, 60), 220);
    const w = h * aspect;
    setBox({ x: cx - w / 2, y: cy - h / 2, w, h });
  }, [model, box, store]);

  // Pan and zoom.
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<{ d: number; box: Box } | null>(null);

  const toUnits = (dxPx: number, b: Box): number => {
    const el = ref.current;
    return el ? (dxPx / el.clientWidth) * b.w : 0;
  };

  const zoomAt = (factor: number, fx: number, fy: number, b: Box): Box => {
    const w = Math.min(4000, Math.max(24, b.w * factor));
    const h = (w / b.w) * b.h;
    return { x: b.x + (b.w - w) * fx, y: b.y + (b.h - h) * fy, w, h };
  };

  const onPointerDown = (e: React.PointerEvent) => {
    (e.target as Element).setPointerCapture?.(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size === 2 && box) {
      const [a, b] = [...pointers.current.values()];
      pinch.current = { d: Math.hypot(a.x - b.x, a.y - b.y), box };
    }
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const p = pointers.current.get(e.pointerId);
    if (!p || !box) return;
    const dx = e.clientX - p.x;
    const dy = e.clientY - p.y;
    p.x = e.clientX;
    p.y = e.clientY;
    if (pointers.current.size === 2 && pinch.current) {
      const [a, b] = [...pointers.current.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      setBox(zoomAt(pinch.current.d / Math.max(1, d), 0.5, 0.5, pinch.current.box));
      return;
    }
    setBox({ ...box, x: box.x - toUnits(dx, box), y: box.y - toUnits(dy, box) });
  };
  const onPointerUp = (e: React.PointerEvent) => {
    pointers.current.delete(e.pointerId);
    if (pointers.current.size < 2) pinch.current = null;
  };

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      setBox((b) => (b ? zoomAt(e.deltaY > 0 ? 1.2 : 1 / 1.2, (e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height, b) : b));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  const zoomBy = (f: number) => setBox((b) => (b ? zoomAt(f, 0.5, 0.5, b) : b));

  return (
    <div className="chart-wrap">
      <svg
        ref={ref}
        className="chart"
        viewBox={box ? `${box.x} ${box.y} ${box.w} ${box.h}` : '0 0 100 100'}
        preserveAspectRatio="xMidYMid slice"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        role="img"
        aria-label="Chart of the explored world"
        dangerouslySetInnerHTML={{ __html: model ? model.svg : '' }}
      />
      <svg className="compass" viewBox="-50 -50 100 100" aria-hidden="true">
        <circle r="38" fill="none" stroke="#3b2f22" strokeWidth="1.2" />
        <circle r="31" fill="none" stroke="#3b2f22" strokeWidth="0.6" />
        <path d="M0 -44 L7 0 L0 44 L-7 0 Z" fill="#3b2f22" />
        <path d="M-44 0 L0 -7 L44 0 L0 7 Z" fill="#3b2f22" opacity="0.6" />
        <path d="M0 -44 L7 0 L0 0 Z" fill="#e8dcbc" />
        <path d="M44 0 L0 7 L0 0 Z" fill="#e8dcbc" />
        <text y="-46" textAnchor="middle" className="compass-n">N</text>
      </svg>
      <div className="map-controls">
        <button type="button" className="icon-button" onClick={() => zoomBy(1 / 1.4)} aria-label="Zoom in">
          +
        </button>
        <button type="button" className="icon-button" onClick={() => zoomBy(1.4)} aria-label="Zoom out">
          −
        </button>
      </div>
    </div>
  );
}
