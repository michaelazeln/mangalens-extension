import { useRef, useState } from 'react';
import { useApp, useUi } from './App';

/** The folded page corner that opens the panel. Drag it up/down to move it. */
export function CornerTab() {
  const { store, ctl } = useApp();
  const side = useUi((s) => s.settings.tabSide);
  const top = useUi((s) => s.settings.tabTop);
  const live = useUi((s) => s.live);
  const busy = useUi((s) => s.pages.some((p) => p.status === 'loading' || p.status === 'analyzing' || p.status === 'cleaning' || p.status === 'redrawing'));
  const open = useUi((s) => s.panelOpen);
  const [dragY, setDragY] = useState<number | null>(null);
  const drag = useRef<{ startY: number; startTop: number; moved: boolean } | null>(null);
  const y = dragY ?? Math.min(Math.max(8, top), Math.max(8, window.innerHeight - 60));
  const onDown = (e: PointerEvent) => {
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    drag.current = { startY: e.clientY, startTop: y, moved: false };
  };
  const onMove = (e: PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const dy = e.clientY - d.startY;
    if (Math.abs(dy) > 5) d.moved = true;
    if (d.moved) setDragY(Math.min(Math.max(0, d.startTop + dy), window.innerHeight - 50));
  };
  const onUp = () => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    if (d.moved && dragY !== null) {
      void ctl.updateSettings({ tabTop: Math.round(dragY) });
      setDragY(null);
      return;
    }
    setDragY(null);
    store.set((s) => ({ panelOpen: !s.panelOpen }));
  };
  const flap = side === 'right' ? 'M0 0 H46 V46 Z' : 'M0 0 H46 L0 46 Z';
  const fold = side === 'right' ? 'M0 0 L46 46' : 'M46 0 L0 46';
  return (
    <button
      className={`tab ${side} ${dragY !== null ? 'dragging' : ''}`}
      style={{ top: y, opacity: open ? 0.0 : 1, pointerEvents: open ? 'none' : 'auto' }}
      aria-label={open ? 'Close MangaLens' : 'Open MangaLens'}
      title="MangaLens (Alt+Shift+M) — drag to move"
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={() => {
        drag.current = null;
        setDragY(null);
      }}
    >
      <svg className="corner" viewBox="0 0 46 46" aria-hidden="true">
        <defs>
          <pattern id="ml-tone" width="4" height="4" patternUnits="userSpaceOnUse">
            <circle cx="2" cy="2" r="0.85" fill="#9fb3bb" />
          </pattern>
          <linearGradient id="ml-shade" x1={side === 'right' ? '0' : '1'} y1="0" x2={side === 'right' ? '1' : '0'} y2="1">
            <stop offset="0" stopColor="#ffffff" />
            <stop offset="1" stopColor="#e9eef0" />
          </linearGradient>
        </defs>
        <path d={flap} fill="url(#ml-shade)" />
        <path d={flap} fill="url(#ml-tone)" opacity="0.55" />
        <path d={fold} stroke="#1ea3c2" strokeWidth="2.2" />
      </svg>
      <LensMark className="lens" />
      {live || busy ? <span className={`dot ${busy ? 'dot-busy' : 'dot-live'}`} /> : null}
    </button>
  );
}

export function LensMark(p: { className?: string }) {
  return (
    <svg className={p.className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true">
      <circle cx="10" cy="10" r="6.2" />
      <path d="M14.6 14.6 L20.5 20.5" />
      <path d="M7.4 8.6 h5.2 M10 8.6 v4.2" strokeWidth="1.9" />
    </svg>
  );
}
