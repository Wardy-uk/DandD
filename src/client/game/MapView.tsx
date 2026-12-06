import { useEffect, useRef, useState } from 'react';
import { MapRenderer } from './map.ts';
import type { WorldStore } from './store.ts';

export function MapView({ store, onTap }: { store: WorldStore; onTap: (x: number, y: number) => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const renderer = useRef<MapRenderer | null>(null);
  const [follow, setFollow] = useState(true);
  const tapRef = useRef(onTap);
  tapRef.current = onTap;

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const r = new MapRenderer(canvas, store);
    r.onTap = (x, y) => tapRef.current(x, y);
    r.onFollowChange = setFollow;
    renderer.current = r;
    return () => {
      r.destroy();
      renderer.current = null;
    };
  }, [store]);

  return (
    <div className="map-wrap">
      <canvas ref={ref} className="map-canvas" aria-label="World map. Tap or click a tile to walk there." />
      <div className="map-controls">
        <button type="button" className="icon-button" aria-label="Zoom in" onClick={() => renderer.current?.setZoom(renderer.current.zoom + 1)}>
          +
        </button>
        <button type="button" className="icon-button" aria-label="Zoom out" onClick={() => renderer.current?.setZoom(renderer.current.zoom - 1)}>
          −
        </button>
        <button
          type="button"
          className={`icon-button${follow ? ' is-on' : ''}`}
          aria-label="Centre on my adventurer"
          aria-pressed={follow}
          onClick={() => renderer.current?.setFollow(true)}
        >
          ◎
        </button>
      </div>
    </div>
  );
}
