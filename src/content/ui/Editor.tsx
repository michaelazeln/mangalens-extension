import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { LuArrowLeft, LuArrowRight, LuCopyPlus, LuEye, LuLayers, LuMoveHorizontal, LuMoveVertical, LuPencil, LuTrash2, LuX, LuZoomIn, LuZoomOut } from 'react-icons/lu';
import { computeLayout, drawTextObj, hitTest, objectCorners } from '../../engine/textRender';
import type { ImageObj, Rect, TextObj } from '../../shared/types';
import { formatTokens } from '../../shared/util';
import { ctx2d, makeCanvas } from '../live/canvasUtil';
import type { PageJob } from '../live/pageJob';
import { useApp, useUi } from './App';
import { cx } from './controls';
import { bumpEditor, editorBus, historyStep } from './editorBus';
import { applyInpaint, applyPaint, applyRestore, insertImage, newTextBox, ocrRegion, type Stroke } from './editorOps';

type Obj = { kind: 'text'; t: TextObj } | { kind: 'image'; t: ImageObj };

interface View {
  s: number;
  x: number;
  y: number;
}

type Gesture =
  | { type: 'move'; startX: number; startY: number; orig: Map<string, { x: number; y: number }>; moved: boolean }
  | { type: 'resize'; id: string; corner: number; anchor: { x: number; y: number }; rot: number; isImage: boolean }
  | { type: 'rotate'; id: string; cx: number; cy: number; isImage: boolean }
  | { type: 'pan'; startX: number; startY: number; vx: number; vy: number }
  | { type: 'marquee'; x0: number; y0: number; x1: number; y1: number; purpose: 'create' | 'select' | 'ocr' }
  | { type: 'brush'; stroke: Stroke }
  | { type: 'pinch'; d0: number; s0: number; cx0: number; cy0: number; vx: number; vy: number }
  | { type: 'pending'; startX: number; startY: number; timer: ReturnType<typeof setTimeout> | null; pointerType: string };

export function Editor() {
  const { ctl, store } = useApp();
  const ed = useUi((s) => s.editor);
  const panelOpen = useUi((s) => s.panelOpen);
  const side = useUi((s) => s.settings.tabSide);
  const pages = useUi((s) => s.pages);
  const usage = useUi((s) => s.usage);
  useEffect(() => {
    void ctl.refreshUsage();
  }, [ed.pageId]);
  const job = ctl.jobById(ed.pageId);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const previewRef = useRef<HTMLCanvasElement | null>(null);
  const baseRef = useRef<{ sig: string; canvas: HTMLCanvasElement | null; scale: number; pending?: boolean }>({ sig: '', canvas: null, scale: 1 });
  const [view, setView] = useState<View>({ s: 1, x: 0, y: 0 });
  const viewRef = useRef(view);
  viewRef.current = view;
  const [stageSize, setStageSize] = useState({ w: 0, h: 0 });
  const gesture = useRef<Gesture | null>(null);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const [marquee, setMarquee] = useState<Rect | null>(null);
  const [cursor, setCursor] = useState<{ x: number; y: number } | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [busy, setBusy] = useState('');
  const strokes = useRef<Stroke[]>([]);
  const [strokeCount, setStrokeCount] = useState(0);
  const [, force] = useState(0);
  const W = job?.natural.w || 1, H = job?.natural.h || 1;

  const setEd = useCallback((p: Partial<typeof ed>) => store.set((s) => ({ editor: { ...s.editor, ...p } })), [store]);

  // ---------------------------------------------------------------- stage size & fitting
  useLayoutEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setStageSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    setStageSize({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, []);

  const fit = useCallback(
    (mode: 'page' | 'width' | 'height' = ed.fit === 'none' ? 'page' : ed.fit) => {
      const sw = stageSize.w, sh = stageSize.h;
      if (!sw || !sh) return;
      const pad = 24;
      let s = Math.min((sw - pad * 2) / W, (sh - pad * 2) / H);
      if (mode === 'width') s = (sw - pad * 2) / W;
      if (mode === 'height') s = (sh - pad * 2) / H;
      s = Math.max(0.05, s);
      const x = (sw - W * s) / 2;
      const y = mode === 'width' && H * s > sh ? pad : (sh - H * s) / 2;
      setView({ s, x, y });
      setEd({ fit: mode, zoom: s });
    },
    [stageSize.w, stageSize.h, W, H, ed.fit, setEd],
  );

  useEffect(() => {
    fit(ed.fit === 'none' ? 'page' : ed.fit);
  }, [stageSize.w, stageSize.h, job?.id]);

  // ---------------------------------------------------------------- base + render
  const patchSig = (j: PageJob) =>
    (j.doc?.patches || []).map((p) => p.id + (p.off ? '0' : '1')).join(',') + '|' + (j.doc?.images || []).map((i) => `${i.id}:${i.x | 0},${i.y | 0},${i.w | 0},${i.h | 0},${i.rotation},${i.opacity}`).join(',');

  const draw = useCallback(async () => {
    const c = canvasRef.current;
    if (!c || !job || !job.doc) return;
    const rs = Math.min(2, Math.max(1, job.chooseScale()));
    const sig = patchSig(job) + '|' + rs;
    const base = baseRef.current;
    if (base.sig !== sig && !base.pending) {
      base.pending = true;
      try {
        const bc = await job.compose(rs, false);
        if (base.canvas) base.canvas.width = base.canvas.height = 0;
        baseRef.current = { sig, canvas: bc, scale: rs };
      } finally {
        baseRef.current.pending = false;
      }
    }
    const b = baseRef.current;
    if (!b.canvas) return;
    if (c.width !== b.canvas.width || c.height !== b.canvas.height) {
      c.width = b.canvas.width;
      c.height = b.canvas.height;
    }
    const ctx = ctx2d(c);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, c.width, c.height);
    if (store.get().editor.showOriginal) {
      const bmp = await job.ensureBitmap();
      ctx.drawImage(bmp, 0, 0, c.width, c.height);
      return;
    }
    ctx.drawImage(b.canvas, 0, 0);
    if (!job.hideText) {
      await ctl.fonts.ensureStyles(job.doc.texts.map((t) => t.style));
      const s = ctl.settings();
      for (const t of job.doc.texts) drawTextObj(ctx, t, { scale: b.scale, lc: { custom: s.customFonts, lang: s.targetLang } });
    }
  }, [job, ctl, store]);

  const rafRef = useRef(0);
  const requestDraw = useCallback(() => {
    if (rafRef.current) return;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = 0;
      void draw();
    });
  }, [draw]);

  useEffect(() => {
    requestDraw();
  }, [ed.version, ed.showOriginal, job?.id, requestDraw]);

  useEffect(() => {
    // the page may still be redrawing / colorizing in the background
    const un = store.subscribe(() => requestDraw());
    return un;
  }, [store, requestDraw]);

  useEffect(() => () => {
    if (baseRef.current.canvas) baseRef.current.canvas.width = 0;
  }, []);

  // ---------------------------------------------------------------- geometry helpers
  const toImage = (sx: number, sy: number) => {
    const v = viewRef.current;
    return { x: (sx - v.x) / v.s, y: (sy - v.y) / v.s };
  };
  const toScreen = (ix: number, iy: number) => {
    const v = viewRef.current;
    return { x: v.x + ix * v.s, y: v.y + iy * v.s };
  };
  const stagePoint = (e: PointerEvent | MouseEvent | WheelEvent) => {
    const r = stageRef.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  const objects = (): Obj[] => {
    if (!job?.doc) return [];
    const out: Obj[] = [];
    if (ed.tool === 'image') for (const i of job.doc.images) out.push({ kind: 'image', t: i });
    else for (const t of job.doc.texts) out.push({ kind: 'text', t });
    return out;
  };

  const hitObject = (ix: number, iy: number): Obj | null => {
    const list = objects();
    const pad = 4 / viewRef.current.s;
    for (let i = list.length - 1; i >= 0; i--) {
      const o = list[i];
      const rot = o.kind === 'image' ? { rotation: o.t.rotation } : o.t.style;
      if (hitTest({ x: o.t.x, y: o.t.y, w: o.t.w, h: o.t.h, style: rot }, ix, iy, pad)) return o;
    }
    return null;
  };

  const findObj = (id: string): Obj | null => {
    const t = job?.doc?.texts.find((x) => x.id === id);
    if (t) return { kind: 'text', t };
    const i = job?.doc?.images.find((x) => x.id === id);
    if (i) return { kind: 'image', t: i };
    return null;
  };

  // ---------------------------------------------------------------- bus events
  useEffect(() => {
    const onApply = async () => {
      if (!job || !strokes.current.length) return;
      setBusy(ed.inpaintEngine === 'ai' ? 'Redrawing with the image model…' : 'Erasing…');
      try {
        await applyInpaint(ctl, job, strokes.current, ed.inpaintEngine);
        strokes.current = [];
        setStrokeCount(0);
        bumpEditor(store, job);
      } catch (e) {
        ctl.toast('error', `Inpaint failed: ${(e as Error).message}`);
      } finally {
        setBusy('');
      }
    };
    const onClear = () => {
      strokes.current = [];
      setStrokeCount(0);
      drawPreview();
    };
    const onFocus = (e: Event) => {
      const id = (e as CustomEvent).detail as string;
      const o = findObj(id);
      if (!o) return;
      const v = viewRef.current;
      const cx = o.t.x + o.t.w / 2, cy = o.t.y + o.t.h / 2;
      if (stageSize.w) setView({ ...v, x: stageSize.w / 2 - cx * v.s, y: stageSize.h / 2 - cy * v.s });
    };
    const onInsert = () => pickImage();
    editorBus.addEventListener('apply-inpaint', onApply);
    editorBus.addEventListener('clear-strokes', onClear);
    editorBus.addEventListener('focus-text', onFocus);
    editorBus.addEventListener('insert-image', onInsert);
    return () => {
      editorBus.removeEventListener('apply-inpaint', onApply);
      editorBus.removeEventListener('clear-strokes', onClear);
      editorBus.removeEventListener('focus-text', onFocus);
      editorBus.removeEventListener('insert-image', onInsert);
    };
  });

  const pickImage = () => {
    const inp = document.createElement('input');
    inp.type = 'file';
    inp.accept = 'image/*';
    inp.onchange = async () => {
      const f = inp.files?.[0];
      if (!f || !job) return;
      const obj = await insertImage(job, f);
      setEd({ tool: 'image', selection: [obj.id] });
      bumpEditor(store, job);
    };
    inp.click();
  };

  // paste images
  useEffect(() => {
    const onPaste = async (e: ClipboardEvent) => {
      if (!job) return;
      const item = Array.from(e.clipboardData?.items || []).find((i) => i.type.startsWith('image/'));
      if (!item) return;
      const f = item.getAsFile();
      if (!f) return;
      e.preventDefault();
      const obj = await insertImage(job, f);
      setEd({ tool: 'image', selection: [obj.id] });
      bumpEditor(store, job);
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [job]);

  // ---------------------------------------------------------------- keyboard
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.composedPath()[0] as HTMLElement | undefined;
      const typing = target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);
      if (!job?.doc) return;
      const mod = e.ctrlKey || e.metaKey;
      if (mod && (e.key === 'z' || e.key === 'Z') && !typing) {
        e.preventDefault();
        if (e.shiftKey ? job.redo() : job.undo()) bumpEditor(store, job);
        return;
      }
      if (mod && (e.key === 'y' || e.key === 'Y') && !typing) {
        e.preventDefault();
        if (job.redo()) bumpEditor(store, job);
        return;
      }
      if (typing) return;
      const sel = store.get().editor.selection;
      if ((e.key === 'Delete' || e.key === 'Backspace') && sel.length) {
        e.preventDefault();
        deleteSelection();
        return;
      }
      if (e.key === 'Escape') {
        if (sel.length) setEd({ selection: [] });
        else closeEditor();
        return;
      }
      if (mod && (e.key === 'd' || e.key === 'D') && sel.length) {
        e.preventDefault();
        duplicateSelection();
        return;
      }
      if (sel.length && e.key.startsWith('Arrow')) {
        e.preventDefault();
        const d = e.shiftKey ? 10 : 1;
        historyStep(job, 'nudge');
        for (const id of sel) {
          const o = findObj(id);
          if (!o) continue;
          if (e.key === 'ArrowLeft') o.t.x -= d;
          if (e.key === 'ArrowRight') o.t.x += d;
          if (e.key === 'ArrowUp') o.t.y -= d;
          if (e.key === 'ArrowDown') o.t.y += d;
          if (o.kind === 'text') o.t.userEdited = true;
        }
        bumpEditor(store, job);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });

  const deleteSelection = () => {
    if (!job?.doc) return;
    const sel = new Set(store.get().editor.selection);
    job.pushHistory();
    job.doc.texts = job.doc.texts.filter((t) => !sel.has(t.id));
    job.doc.images = job.doc.images.filter((t) => !sel.has(t.id));
    setEd({ selection: [] });
    bumpEditor(store, job);
  };

  const duplicateSelection = () => {
    if (!job?.doc) return;
    const sel = store.get().editor.selection;
    job.pushHistory();
    const ids: string[] = [];
    for (const id of sel) {
      const t = job.doc.texts.find((x) => x.id === id);
      if (t) {
        const c: TextObj = JSON.parse(JSON.stringify(t));
        c.id = `${t.id}_${Math.random().toString(36).slice(2, 6)}`;
        c.regionId = undefined;
        c.x += 14;
        c.y += 14;
        c.userEdited = true;
        job.doc.texts.push(c);
        ids.push(c.id);
      }
    }
    setEd({ selection: ids });
    bumpEditor(store, job);
  };

  const bringToFront = () => {
    if (!job?.doc) return;
    const sel = new Set(store.get().editor.selection);
    job.pushHistory();
    job.doc.texts = [...job.doc.texts.filter((t) => !sel.has(t.id)), ...job.doc.texts.filter((t) => sel.has(t.id))];
    bumpEditor(store, job);
  };

  const closeEditor = () => {
    const el = job?.el;
    setEd({ open: false, selection: [], editingTextId: null, findOpen: false });
    if (el?.isConnected) el.scrollIntoView({ block: 'center' });
  };

  // ---------------------------------------------------------------- pointer handling
  const isBrush = ed.tool === 'restore' || ed.tool === 'paint' || ed.tool === 'inpaint';

  const onWheel = (e: WheelEvent) => {
    e.preventDefault();
    const p = stagePoint(e);
    const v = viewRef.current;
    if (e.ctrlKey || e.metaKey) {
      const k = Math.exp(-e.deltaY * 0.0022);
      zoomAt(p.x, p.y, v.s * k);
    } else {
      setView({ ...v, x: v.x - e.deltaX, y: v.y - e.deltaY });
      setEd({ fit: 'none' });
    }
  };

  const zoomAt = (sx: number, sy: number, s: number) => {
    const v = viewRef.current;
    const ns = Math.max(0.05, Math.min(8, s));
    const ix = (sx - v.x) / v.s, iy = (sy - v.y) / v.s;
    setView({ s: ns, x: sx - ix * ns, y: sy - iy * ns });
    setEd({ fit: 'none', zoom: ns });
  };

  const onDown = (e: PointerEvent) => {
    if (!job?.doc) return;
    const target = e.target as HTMLElement;
    if (target.closest('.minibar') || target.closest('.inline-edit')) return;
    stageRef.current?.setPointerCapture(e.pointerId);
    const p = stagePoint(e);
    pointers.current.set(e.pointerId, p);
    if (pointers.current.size === 2) {
      // second finger: pinch / pan
      const g = gesture.current;
      if (g?.type === 'pending' && g.timer) clearTimeout(g.timer);
      const [a, b] = [...pointers.current.values()];
      const v = viewRef.current;
      gesture.current = { type: 'pinch', d0: Math.hypot(a.x - b.x, a.y - b.y), s0: v.s, cx0: (a.x + b.x) / 2, cy0: (a.y + b.y) / 2, vx: v.x, vy: v.y };
      setMarquee(null);
      return;
    }
    if (e.button === 1 || (e.button === 0 && e.altKey)) {
      const v = viewRef.current;
      gesture.current = { type: 'pan', startX: p.x, startY: p.y, vx: v.x, vy: v.y };
      return;
    }
    const ip = toImage(p.x, p.y);
    const handle = target.getAttribute('data-handle');
    const hid = target.getAttribute('data-id');
    if (handle && hid) {
      const o = findObj(hid);
      if (!o) return;
      job.pushHistory();
      const rot = ((o.kind === 'image' ? o.t.rotation : o.t.style.rotation) * Math.PI) / 180;
      if (handle === 'rot') {
        gesture.current = { type: 'rotate', id: hid, cx: o.t.x + o.t.w / 2, cy: o.t.y + o.t.h / 2, isImage: o.kind === 'image' };
      } else {
        const corner = +handle;
        const corners = objectCorners({ x: o.t.x, y: o.t.y, w: o.t.w, h: o.t.h, style: { rotation: (rot * 180) / Math.PI } });
        gesture.current = { type: 'resize', id: hid, corner, anchor: corners[(corner + 2) % 4], rot, isImage: o.kind === 'image' };
      }
      return;
    }
    if (isBrush) {
      const st: Stroke = { points: [ip], size: ed.brushSize, hardness: ed.brushHardness };
      gesture.current = { type: 'brush', stroke: st };
      drawPreview(st);
      return;
    }
    if (ed.tool === 'ocr') {
      gesture.current = { type: 'marquee', x0: ip.x, y0: ip.y, x1: ip.x, y1: ip.y, purpose: 'ocr' };
      return;
    }
    const hit = hitObject(ip.x, ip.y);
    if (hit) {
      const sel = store.get().editor.selection;
      let next = sel;
      if (e.shiftKey) next = sel.includes(hit.t.id) ? sel.filter((x) => x !== hit.t.id) : [...sel, hit.t.id];
      else if (!sel.includes(hit.t.id)) next = [hit.t.id];
      setEd({ selection: next });
      const orig = new Map<string, { x: number; y: number }>();
      for (const id of next) {
        const o = findObj(id);
        if (o) orig.set(id, { x: o.t.x, y: o.t.y });
      }
      gesture.current = { type: 'move', startX: ip.x, startY: ip.y, orig, moved: false };
      return;
    }
    if (ed.tool === 'select') {
      gesture.current = { type: 'marquee', x0: ip.x, y0: ip.y, x1: ip.x, y1: ip.y, purpose: 'select' };
      setEd({ selection: e.shiftKey ? store.get().editor.selection : [] });
      return;
    }
    // text / image tool on empty space: deselect; mouse drag creates a text box, touch pans (long-press creates)
    setEd({ selection: [] });
    if (ed.tool === 'text' && e.pointerType === 'mouse') {
      gesture.current = { type: 'marquee', x0: ip.x, y0: ip.y, x1: ip.x, y1: ip.y, purpose: 'create' };
      return;
    }
    const v = viewRef.current;
    const pend: Gesture = { type: 'pending', startX: p.x, startY: p.y, timer: null, pointerType: e.pointerType };
    if (ed.tool === 'text')
      pend.timer = setTimeout(() => {
        if (gesture.current === pend) {
          gesture.current = { type: 'marquee', x0: ip.x, y0: ip.y, x1: ip.x, y1: ip.y, purpose: 'create' };
          setMarquee({ x: ip.x, y: ip.y, w: 0, h: 0 });
        }
      }, 450);
    gesture.current = pend;
    void v;
  };

  const onMove = (e: PointerEvent) => {
    const p = stagePoint(e);
    if (pointers.current.has(e.pointerId)) pointers.current.set(e.pointerId, p);
    const ip = toImage(p.x, p.y);
    if (isBrush) setCursor(p);
    const g = gesture.current;
    if (!g || !job?.doc) return;
    switch (g.type) {
      case 'pinch': {
        const pts = [...pointers.current.values()];
        if (pts.length < 2) return;
        const [a, b] = pts;
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        const cx = (a.x + b.x) / 2, cy = (a.y + b.y) / 2;
        const ns = Math.max(0.05, Math.min(8, g.s0 * (d / Math.max(1, g.d0))));
        const ix = (g.cx0 - g.vx) / g.s0, iy = (g.cy0 - g.vy) / g.s0;
        setView({ s: ns, x: cx - ix * ns, y: cy - iy * ns });
        setEd({ fit: 'none', zoom: ns });
        return;
      }
      case 'pending': {
        if (Math.hypot(p.x - g.startX, p.y - g.startY) > 6) {
          if (g.timer) clearTimeout(g.timer);
          const v = viewRef.current;
          gesture.current = { type: 'pan', startX: g.startX, startY: g.startY, vx: v.x, vy: v.y };
        }
        return;
      }
      case 'pan':
        setView({ ...viewRef.current, x: g.vx + (p.x - g.startX), y: g.vy + (p.y - g.startY) });
        setEd({ fit: 'none' });
        return;
      case 'move': {
        const dx = ip.x - g.startX, dy = ip.y - g.startY;
        if (!g.moved && Math.hypot(dx, dy) * viewRef.current.s < 3) return;
        if (!g.moved) {
          g.moved = true;
          job.pushHistory();
        }
        for (const [id, o0] of g.orig) {
          const o = findObj(id);
          if (!o) continue;
          o.t.x = o0.x + dx;
          o.t.y = o0.y + dy;
          if (o.kind === 'text') o.t.userEdited = true;
        }
        requestDraw();
        force((n) => n + 1);
        return;
      }
      case 'resize': {
        const o = findObj(g.id);
        if (!o) return;
        const c = Math.cos(-g.rot), s = Math.sin(-g.rot);
        const dx = ip.x - g.anchor.x, dy = ip.y - g.anchor.y;
        let lx = dx * c - dy * s, ly = dx * s + dy * c;
        // corners: 0 nw, 1 ne, 2 se, 3 sw (anchor is the opposite one)
        const sxn = g.corner === 1 || g.corner === 2 ? 1 : -1;
        const syn = g.corner === 2 || g.corner === 3 ? 1 : -1;
        let w = Math.max(12, lx * sxn), h = Math.max(12, ly * syn);
        if (o.kind === 'image' && !e.shiftKey) {
          const ar = o.t.w / o.t.h;
          if (w / h > ar) w = h * ar;
          else h = w / ar;
        }
        lx = (w / 2) * sxn;
        ly = (h / 2) * syn;
        const cc = Math.cos(g.rot), ss = Math.sin(g.rot);
        const cx = g.anchor.x + lx * cc - ly * ss, cy = g.anchor.y + lx * ss + ly * cc;
        o.t.w = w;
        o.t.h = h;
        o.t.x = cx - w / 2;
        o.t.y = cy - h / 2;
        if (o.kind === 'text') {
          o.t.shape = null;
          o.t.userEdited = true;
        }
        requestDraw();
        force((n) => n + 1);
        return;
      }
      case 'rotate': {
        let a = (Math.atan2(ip.y - g.cy, ip.x - g.cx) * 180) / Math.PI + 90;
        if (a > 180) a -= 360;
        if (e.shiftKey) a = Math.round(a / 15) * 15;
        else for (const snap of [0, 90, -90, 180, -180]) if (Math.abs(a - snap) < 4) a = snap;
        const o = findObj(g.id);
        if (!o) return;
        if (o.kind === 'image') o.t.rotation = a;
        else {
          o.t.style.rotation = a;
          o.t.userEdited = true;
        }
        requestDraw();
        force((n) => n + 1);
        return;
      }
      case 'marquee':
        g.x1 = ip.x;
        g.y1 = ip.y;
        setMarquee({ x: Math.min(g.x0, g.x1), y: Math.min(g.y0, g.y1), w: Math.abs(g.x1 - g.x0), h: Math.abs(g.y1 - g.y0) });
        return;
      case 'brush':
        g.stroke.points.push(ip);
        drawPreview(g.stroke);
        return;
    }
  };

  const onUp = async (e: PointerEvent) => {
    pointers.current.delete(e.pointerId);
    const g = gesture.current;
    if (g?.type === 'pinch') {
      if (pointers.current.size === 0) gesture.current = null;
      return;
    }
    gesture.current = null;
    if (!g || !job?.doc) return;
    if (g.type === 'pending' && g.timer) clearTimeout(g.timer);
    if (g.type === 'move' || g.type === 'resize' || g.type === 'rotate') {
      if (g.type !== 'move' || g.moved) bumpEditor(store, job);
      return;
    }
    if (g.type === 'marquee') {
      setMarquee(null);
      const r = { x: Math.min(g.x0, g.x1), y: Math.min(g.y0, g.y1), w: Math.abs(g.x1 - g.x0), h: Math.abs(g.y1 - g.y0) };
      if (g.purpose === 'select') {
        const ids = job.doc.texts.filter((t) => t.x < r.x + r.w && t.x + t.w > r.x && t.y < r.y + r.h && t.y + t.h > r.y).map((t) => t.id);
        setEd({ selection: e.shiftKey ? [...new Set([...store.get().editor.selection, ...ids])] : ids });
        return;
      }
      if (r.w * viewRef.current.s < 10 || r.h * viewRef.current.s < 10) return;
      if (g.purpose === 'create') {
        job.pushHistory();
        const t = newTextBox(job, r, ctl);
        job.doc.texts.push(t);
        setEd({ selection: [t.id] });
        setEditing(t.id);
        bumpEditor(store, job);
        return;
      }
      if (g.purpose === 'ocr') {
        setBusy('Reading and translating the selected area…');
        try {
          const n = await ocrRegion(ctl, job, r);
          ctl.toast(n ? 'success' : 'info', n ? `Added ${n} text block${n === 1 ? '' : 's'}.` : 'No text found in that area.');
          bumpEditor(store, job);
        } catch (err) {
          ctl.toast('error', `Could not read that area: ${(err as Error).message}`);
        } finally {
          setBusy('');
        }
      }
      return;
    }
    if (g.type === 'brush') {
      if (ed.tool === 'inpaint') {
        strokes.current.push(g.stroke);
        setStrokeCount(strokes.current.length);
        drawPreview();
        return;
      }
      setBusy(ed.tool === 'restore' ? 'Restoring…' : 'Painting…');
      try {
        if (ed.tool === 'restore') await applyRestore(job, [g.stroke]);
        else await applyPaint(job, [g.stroke], ed.paintColor);
        bumpEditor(store, job);
      } finally {
        setBusy('');
        drawPreview();
      }
    }
  };

  const onDouble = (e: MouseEvent) => {
    if (ed.tool !== 'text' && ed.tool !== 'select') return;
    const p = stagePoint(e);
    const ip = toImage(p.x, p.y);
    const hit = hitObject(ip.x, ip.y);
    if (hit?.kind === 'text') {
      setEd({ selection: [hit.t.id] });
      setEditing(hit.t.id);
    }
  };

  // ---------------------------------------------------------------- brush preview (screen space)
  const drawPreview = (live?: Stroke) => {
    const c = previewRef.current;
    if (!c) return;
    const dpr = window.devicePixelRatio || 1;
    if (c.width !== Math.round(stageSize.w * dpr) || c.height !== Math.round(stageSize.h * dpr)) {
      c.width = Math.round(stageSize.w * dpr);
      c.height = Math.round(stageSize.h * dpr);
    }
    const ctx = ctx2d(c);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, stageSize.w, stageSize.h);
    const v = viewRef.current;
    const list = [...strokes.current, ...(live ? [live] : [])];
    const color = ed.tool === 'paint' ? ed.paintColor : ed.tool === 'restore' ? 'rgba(80,200,255,0.55)' : 'rgba(255,59,48,0.5)';
    ctx.globalAlpha = ed.tool === 'paint' ? 0.85 : 1;
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const st of list) {
      ctx.lineWidth = st.size * v.s;
      ctx.beginPath();
      st.points.forEach((pt, i) => {
        const sx = v.x + pt.x * v.s, sy = v.y + pt.y * v.s;
        if (i === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      });
      if (st.points.length === 1) {
        const pt = st.points[0];
        ctx.arc(v.x + pt.x * v.s, v.y + pt.y * v.s, (st.size * v.s) / 2, 0, Math.PI * 2);
        ctx.fill();
      } else ctx.stroke();
    }
  };
  useEffect(() => {
    drawPreview();
  }, [view, stageSize, ed.tool, strokeCount]);

  // ---------------------------------------------------------------- page navigation
  const idx = pages.findIndex((p) => p.id === ed.pageId);
  const go = (dir: number) => {
    const target = pages[idx + dir];
    if (!target) return;
    const j = ctl.jobById(target.id);
    if (!j) return;
    if (!j.doc) {
      if (j.status !== 'loading' && j.status !== 'analyzing') ctl.enqueue(j, 'translate', false, true);
      ctl.toast('info', `Image ${target.index + 1} is being translated…`);
    }
    strokes.current = [];
    setStrokeCount(0);
    setEditing(null);
    baseRef.current = { sig: '', canvas: null, scale: 1 };
    setEd({ pageId: target.id, selection: [], canUndo: !!j.history.length, canRedo: !!j.future.length });
  };

  // ---------------------------------------------------------------- overlay rendering
  const sel = ed.selection.map(findObj).filter(Boolean) as Obj[];
  const showHandles = (ed.tool === 'text' || ed.tool === 'select' || ed.tool === 'image') && !ed.showOriginal;
  const editingObj = editing ? findObj(editing) : null;

  const box = (o: Obj) => {
    const rot = o.kind === 'image' ? o.t.rotation : o.t.style.rotation;
    const c = toScreen(o.t.x + o.t.w / 2, o.t.y + o.t.h / 2);
    const w = o.t.w * view.s, h = o.t.h * view.s;
    const corners = objectCorners({ x: o.t.x, y: o.t.y, w: o.t.w, h: o.t.h, style: { rotation: rot } }).map((p) => toScreen(p.x, p.y));
    const r = (rot * Math.PI) / 180;
    const top = { x: c.x + Math.sin(r) * (h / 2 + 26), y: c.y - Math.cos(r) * (h / 2 + 26) };
    return { c, w, h, rot, corners, top };
  };

  const textState = job?.doc ? (
    <>
      {showHandles
        ? sel.map((o) => {
            const b = box(o);
            return (
              <div key={o.t.id}>
                <div className={cx('selbox', sel.length > 1 && 'multi')} style={{ left: b.c.x - b.w / 2, top: b.c.y - b.h / 2, width: b.w, height: b.h, transform: `rotate(${b.rot}deg)` }} />
                {sel.length === 1 ? (
                  <>
                    {b.corners.map((p, i) => (
                      <div key={i} className="handle" data-handle={String(i)} data-id={o.t.id} style={{ left: p.x, top: p.y, cursor: i % 2 ? 'nesw-resize' : 'nwse-resize' }} />
                    ))}
                    <div className="handle rot" data-handle="rot" data-id={o.t.id} style={{ left: b.top.x, top: b.top.y, cursor: 'grab' }} />
                  </>
                ) : null}
              </div>
            );
          })
        : null}
      {showHandles && sel.length >= 1 && !editing ? (
        (() => {
          const b = box(sel[0]);
          const minY = Math.min(...b.corners.map((p) => p.y));
          return (
            <div className="minibar" style={{ left: b.c.x, top: Math.max(56, minY - 40) }}>
              {sel[0].kind === 'text' && sel.length === 1 ? (
                <button title="Edit text" aria-label="Edit text" onClick={() => setEditing(sel[0].t.id)}>
                  <LuPencil />
                </button>
              ) : null}
              <button title="Bring to front" aria-label="Bring to front" onClick={bringToFront}>
                <LuLayers />
              </button>
              <button title="Duplicate (Ctrl+D)" aria-label="Duplicate" onClick={duplicateSelection}>
                <LuCopyPlus />
              </button>
              <button className="del" title="Delete" aria-label="Delete" onClick={deleteSelection}>
                <LuTrash2 />
              </button>
            </div>
          );
        })()
      ) : null}
      {editingObj && editingObj.kind === 'text' ? (
        <InlineEditor
          key={editingObj.t.id}
          t={editingObj.t}
          rect={(() => {
            const b = box(editingObj);
            return { x: b.c.x - Math.max(140, b.w) / 2, y: b.c.y - Math.max(70, b.h) / 2, w: Math.max(140, b.w), h: Math.max(70, b.h) };
          })()}
          onDone={(text) => {
            setEditing(null);
            if (text !== null && job && text !== editingObj.t.text) {
              job.pushHistory();
              editingObj.t.text = text;
              editingObj.t.userEdited = true;
              bumpEditor(store, job);
            }
          }}
        />
      ) : null}
    </>
  ) : null;

  const pageName = pages[idx] ? `Image ${pages[idx].index + 1} of ${pages.length}${job?.name ? ` — ${job.name}` : ''}` : '';
  const canvasStyle = useMemo(() => {
    const rs = baseRef.current.scale || 1;
    return { transform: `translate(${view.x}px, ${view.y}px) scale(${view.s / rs})` };
  }, [view, ed.version, baseRef.current.scale]);

  return (
    <div className={cx('editor', panelOpen && 'with-panel', side)} role="dialog" aria-label="MangaLens editor">
      <div className="ed-top">
        <button className={cx('pill', ed.showOriginal && 'on')} aria-pressed={ed.showOriginal} onClick={() => setEd({ showOriginal: !ed.showOriginal })}>
          <LuEye /> Original
        </button>
        {usage ? (
          <span className="usage-pill" title={`Gemini use today on this device: ${usage.textCalls} text + ${usage.imageCalls} image calls`}>
            Today: {usage.pages} page{usage.pages === 1 ? '' : 's'} · {formatTokens(usage.prompt + usage.output + usage.thoughts)} tokens
          </span>
        ) : null}
        <span className="title">{pageName}</span>
        <button className="icon-btn" aria-label="Close editor (Esc)" title="Close editor (Esc)" onClick={closeEditor}>
          <LuX />
        </button>
      </div>
      <div
        ref={stageRef}
        className="stage"
        style={{ cursor: isBrush ? 'none' : ed.tool === 'ocr' || ed.tool === 'select' ? 'crosshair' : 'default' }}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
        onPointerLeave={() => setCursor(null)}
        onWheel={onWheel}
        onDoubleClick={onDouble}
        onContextMenu={(e: Event) => e.preventDefault()}
      >
        {job?.doc ? <canvas ref={canvasRef} className="page" style={canvasStyle} /> : <div className="empty">{job ? `${job.stage || 'Waiting for translation…'}` : 'Choose a page'}</div>}
        <canvas ref={previewRef} style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none' }} />
        <div className="overlay" style={{ width: '100%', height: '100%' }}>
          {textState}
          {marquee ? (
            <div
              className="marquee"
              style={{ left: view.x + marquee.x * view.s, top: view.y + marquee.y * view.s, width: marquee.w * view.s, height: marquee.h * view.s }}
            />
          ) : null}
          {isBrush && cursor ? <div className="brush-cursor" style={{ left: cursor.x, top: cursor.y, width: ed.brushSize * view.s, height: ed.brushSize * view.s }} /> : null}
          {busy ? <div className="mask-hint">{busy}</div> : null}
          {!busy && ed.tool === 'inpaint' && strokeCount ? (
            <div className="mask-hint">
              {strokeCount} stroke{strokeCount > 1 ? 's' : ''} marked — <b>Erase painted area</b> in the panel to remove
            </div>
          ) : null}
        </div>
      </div>
      <div className="ed-bottom">
        <button className={cx('icon-btn', ed.fit === 'width' && 'active')} title="Fit width" aria-label="Fit width" onClick={() => fit('width')}>
          <LuMoveHorizontal />
        </button>
        <button className={cx('icon-btn', ed.fit === 'height' && 'active')} title="Fit height" aria-label="Fit height" onClick={() => fit('height')}>
          <LuMoveVertical />
        </button>
        <button className="icon-btn" title="Zoom out" aria-label="Zoom out" onClick={() => zoomAt(stageSize.w / 2, stageSize.h / 2, view.s / 1.25)}>
          <LuZoomOut />
        </button>
        <button className="zoom pill" title="Fit page" onClick={() => fit('page')}>
          {Math.round(view.s * 100)}%
        </button>
        <button className="icon-btn" title="Zoom in" aria-label="Zoom in" onClick={() => zoomAt(stageSize.w / 2, stageSize.h / 2, view.s * 1.25)}>
          <LuZoomIn />
        </button>
        <span className="spacer" />
        <button className="pill" disabled={idx <= 0} onClick={() => go(-1)}>
          <LuArrowLeft /> Prev
        </button>
        <button className="pill" disabled={idx < 0 || idx >= pages.length - 1} onClick={() => go(1)}>
          <LuArrowRight /> Next
        </button>
      </div>
    </div>
  );
}

function InlineEditor(p: { t: TextObj; rect: Rect; onDone: (text: string | null) => void }) {
  const [v, setV] = useState(p.t.text);
  const ref = useRef<HTMLTextAreaElement | null>(null);
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  return (
    <textarea
      ref={ref}
      className="inline-edit"
      style={{ left: p.rect.x, top: p.rect.y, width: p.rect.w, height: p.rect.h }}
      value={v}
      aria-label="Edit text"
      onChange={(e: any) => setV(e.currentTarget.value)}
      onBlur={() => p.onDone(v)}
      onKeyDown={(e: any) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          p.onDone(null);
        }
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) p.onDone(v);
        e.stopPropagation();
      }}
      onPointerDown={(e: Event) => e.stopPropagation()}
    />
  );
}

export { computeLayout };
