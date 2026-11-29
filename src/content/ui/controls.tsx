import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { LuCheck, LuChevronDown, LuChevronRight } from 'react-icons/lu';

export function cx(...parts: (string | false | null | undefined)[]) {
  return parts.filter(Boolean).join(' ');
}

// ------------------------------------------------------------------ segmented
export interface SegOption<T extends string> {
  value: T;
  label?: string;
  icon?: any;
  title?: string;
}

export function Segmented<T extends string>(p: { value: T; options: SegOption<T>[]; onChange: (v: T) => void; small?: boolean; icons?: boolean; ariaLabel?: string }) {
  return (
    <div className={cx('seg', p.small && 'small', p.icons && 'icons')} role="radiogroup" aria-label={p.ariaLabel}>
      {p.options.map((o) => (
        <button key={o.value} className={cx(o.value === p.value && 'on')} role="radio" aria-checked={o.value === p.value} title={o.title || o.label} onClick={() => p.onChange(o.value)}>
          {o.icon ? <o.icon /> : null}
          {o.label ? <span>{o.label}</span> : null}
        </button>
      ))}
    </div>
  );
}

// ------------------------------------------------------------------ select / dropdown
export interface SelectOption {
  value: string;
  label: string;
  sub?: string;
  group?: string;
  style?: Record<string, string | number>;
}

export function Select(p: {
  value: string;
  options: SelectOption[];
  onChange: (v: string) => void;
  icon?: any;
  display?: string;
  searchable?: boolean;
  ariaLabel?: string;
  footer?: any;
  onOpen?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [pos, setPos] = useState<{ left: number; top: number; width: number; maxH: number; up: boolean } | null>(null);
  // how far the list landed from where it was put: anything between it and the window with a
  // transform or filter (in our UI or the site's) makes fixed positions relative to that element
  const [fix, setFix] = useState<{ dx: number; dy: number } | null>(null);
  const btn = useRef<HTMLButtonElement | null>(null);
  const menu = useRef<HTMLDivElement | null>(null);
  const cur = p.options.find((o) => o.value === p.value);
  const filtered = useMemo(() => {
    const s = q.trim().toLowerCase();
    if (!s) return p.options;
    return p.options.filter((o) => o.label.toLowerCase().includes(s) || o.value.toLowerCase().includes(s) || (o.sub || '').toLowerCase().includes(s));
  }, [q, p.options]);
  useLayoutEffect(() => {
    if (!open || !btn.current) return;
    const r = btn.current.getBoundingClientRect();
    const below = window.innerHeight - r.bottom - 12;
    const above = r.top - 12;
    const up = below < 260 && above > below;
    setFix(null);
    setPos({ left: Math.max(8, Math.min(r.left, window.innerWidth - Math.max(r.width, 220) - 8)), top: up ? r.top - 6 : r.bottom + 6, width: Math.max(r.width, 220), maxH: Math.min(420, up ? above : below), up });
  }, [open]);
  useLayoutEffect(() => {
    // measured before the first paint, so a misplaced list is never seen
    if (!open || !pos || fix || !menu.current) return;
    const r = menu.current.getBoundingClientRect();
    setFix({ dx: Math.round(r.left - pos.left), dy: Math.round((pos.up ? r.bottom : r.top) - pos.top) });
  });
  // the window's edges in the list's own coordinates
  const ox = fix?.dx || 0, oy = fix?.dy || 0;
  const pick = (v: string) => {
    p.onChange(v);
    setOpen(false);
    setQ('');
  };
  let lastGroup = '';
  return (
    <div className="sel">
      <button
        ref={btn}
        className="sel-btn"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={p.ariaLabel}
        onClick={() => {
          setOpen(!open);
          if (!open) p.onOpen?.();
        }}
      >
        {p.icon ? (
          <span className="ic">
            <p.icon />
          </span>
        ) : null}
        <span className="v" style={cur?.style}>
          {p.display ?? cur?.label ?? p.value}
        </span>
        <LuChevronDown className="chev" />
      </button>
      {open && pos ? (
        <>
          <div style={{ position: 'fixed', left: -ox, top: -oy, width: '100vw', height: '100vh', zIndex: 49 }} onClick={() => setOpen(false)} />
          <div
            ref={menu}
            className="menu"
            role="listbox"
            style={{
              left: pos.left - ox,
              top: pos.up ? undefined : pos.top - oy,
              bottom: pos.up ? window.innerHeight - pos.top + oy : undefined,
              width: pos.width,
              maxHeight: pos.maxH,
            }}
            onKeyDown={(e: KeyboardEvent) => {
              if (e.key === 'Escape') setOpen(false);
            }}
          >
            {p.searchable ? <input className="input search" autoFocus placeholder="Search…" value={q} onChange={(e: any) => setQ(e.currentTarget.value)} /> : null}
            {filtered.map((o) => {
              const showGroup = o.group && o.group !== lastGroup;
              lastGroup = o.group || lastGroup;
              return (
                <div key={o.value}>
                  {showGroup ? <div className="menu-group">{o.group}</div> : null}
                  <button className={cx('menu-item', o.value === p.value && 'on')} role="option" aria-selected={o.value === p.value} onClick={() => pick(o.value)}>
                    <span className="mi-main">
                      <span style={o.style}>{o.label}</span>
                      {o.sub ? <span className="mi-sub">{o.sub}</span> : null}
                    </span>
                    {o.value === p.value ? <LuCheck className="check" /> : null}
                  </button>
                </div>
              );
            })}
            {!filtered.length ? <div className="note" style={{ padding: 10 }}>No matches</div> : null}
            {p.footer}
          </div>
        </>
      ) : null}
    </div>
  );
}

// ------------------------------------------------------------------ toggle
export function Switch(p: { on: boolean; onChange: (v: boolean) => void; label?: string }) {
  return <button className={cx('switch', p.on && 'on')} role="switch" aria-checked={p.on} aria-label={p.label} onClick={() => p.onChange(!p.on)} />;
}

export function ToggleRow(p: { title: string; desc?: string; on: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="toggle-row">
      <div className="tr-t">
        <b>{p.title}</b>
        {p.desc ? <span>{p.desc}</span> : null}
      </div>
      <Switch on={p.on} onChange={p.onChange} label={p.title} />
    </div>
  );
}

// ------------------------------------------------------------------ collapsible section
export function Collapsible(p: { title: string; sub?: string; open: boolean; onToggle: () => void; children?: any; id?: string }) {
  return (
    <div className={cx('coll', p.open && 'open')} id={p.id}>
      <button className="coll-h" aria-expanded={p.open} onClick={p.onToggle}>
        <span className="ct">
          {p.title}
          {p.sub ? <span className="cs">{p.sub}</span> : null}
        </span>
        <LuChevronRight />
      </button>
      {p.open ? <div className="coll-b">{p.children}</div> : null}
    </div>
  );
}

// ------------------------------------------------------------------ slider with numeric box
export function Slider(p: {
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (v: number) => void;
  onCommit?: () => void;
  icon?: any;
  unit?: string;
  ariaLabel?: string;
  format?: (v: number) => string;
}) {
  const [text, setText] = useState<string | null>(null);
  const fmt = p.format || ((v: number) => `${Math.round(v * 10) / 10}${p.unit || ''}`);
  return (
    <div className="slider">
      {p.icon ? (
        <span className="sic">
          <p.icon />
        </span>
      ) : null}
      <input
        type="range"
        min={p.min}
        max={p.max}
        step={p.step ?? 1}
        value={Math.max(p.min, Math.min(p.max, p.value))}
        aria-label={p.ariaLabel}
        onChange={(e: any) => p.onChange(parseFloat(e.currentTarget.value))}
        onPointerUp={() => p.onCommit?.()}
        onKeyUp={() => p.onCommit?.()}
      />
      <input
        className="num"
        inputMode="decimal"
        value={text ?? fmt(p.value)}
        aria-label={p.ariaLabel ? `${p.ariaLabel} value` : undefined}
        onFocus={(e: any) => {
          setText(String(Math.round(p.value * 10) / 10));
          requestAnimationFrame(() => e.target.select?.());
        }}
        onChange={(e: any) => setText(e.currentTarget.value)}
        onBlur={() => {
          const v = parseFloat(text || '');
          if (!isNaN(v)) {
            p.onChange(v);
            p.onCommit?.();
          }
          setText(null);
        }}
        onKeyDown={(e: any) => {
          if (e.key === 'Enter') e.currentTarget.blur();
        }}
      />
    </div>
  );
}

// ------------------------------------------------------------------ colour swatch
export function Swatch(p: { label: string; value: string; onChange: (v: string) => void; onCommit?: () => void }) {
  const safe = /^#[0-9a-f]{6}$/i.test(p.value) ? p.value : '#000000';
  return (
    <div className="sw">
      <span>{p.label}</span>
      <label style={{ background: safe }} title={safe}>
        <input type="color" value={safe} onChange={(e: any) => p.onChange(e.currentTarget.value)} onBlur={() => p.onCommit?.()} aria-label={`${p.label} colour`} />
      </label>
    </div>
  );
}

// ------------------------------------------------------------------ chip toggle
export function Chip(p: { on: boolean; onClick: () => void; icon?: any; label?: string; title?: string; square?: boolean }) {
  return (
    <button className={cx('chip', p.on && 'on', p.square && 'square')} aria-pressed={p.on} title={p.title || p.label} onClick={p.onClick}>
      {p.icon ? <p.icon /> : null}
      {p.label && !p.square ? <span>{p.label}</span> : null}
    </button>
  );
}

export function useOutsideKey(key: string, fn: () => void) {
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (e.key === key) fn();
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [key, fn]);
}
