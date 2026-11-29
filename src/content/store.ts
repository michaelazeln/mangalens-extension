/** Minimal observable store shared by the live controller and the React UI. */
import { useCallback, useRef, useSyncExternalStore } from 'react';
import type { UsageStats } from '../core/services';
import { DEFAULT_SETTINGS, type Settings } from '../shared/settings';
import type { ModelInfo, PageStatus } from '../shared/types';

export type ToolId = 'restore' | 'paint' | 'inpaint' | 'ocr' | 'text' | 'select' | 'image';

export interface PageSummary {
  id: string;
  index: number;
  name: string;
  status: PageStatus;
  progress: number;
  stage: string;
  error?: string;
  regions: number;
  width: number;
  height: number;
  showingOriginal: boolean;
  thumb?: string;
  redraws?: number;
}

/** Pages of a reader embedded in an iframe (translated by that frame's own MangaLens). */
export interface FrameStat {
  total: number;
  done: number;
  busy: number;
  failed: number;
}

export interface Toast {
  id: number;
  kind: 'info' | 'success' | 'warn' | 'error';
  text: string;
  action?: { label: string; run: () => void };
  ttl?: number;
}

export interface EditorState {
  open: boolean;
  pageId: string | null;
  tool: ToolId;
  selection: string[];
  brushSize: number;
  brushHardness: number;
  paintColor: string;
  zoom: number;
  fit: 'width' | 'height' | 'page' | 'none';
  showOriginal: boolean;
  /** bumped whenever the document changes (forces canvas redraw) */
  version: number;
  canUndo: boolean;
  canRedo: boolean;
  inpaintEngine: 'local' | 'ai';
  editingTextId: string | null;
  findOpen: boolean;
}

export interface UiState {
  settings: Settings;
  host: string;
  panelOpen: boolean;
  mode: 'settings' | 'edit';
  target: 'this' | 'all';
  live: boolean;
  tabVisible: boolean;
  pages: PageSummary[];
  /** page counts reported by iframes, keyed by their instance id */
  frames: Record<string, FrameStat>;
  /** language detected (and locked) for this site, '' while unknown */
  detectedLang: string;
  currentPageId: string | null;
  editor: EditorState;
  toasts: Toast[];
  usage: UsageStats | null;
  models: ModelInfo[];
  modelsState: 'idle' | 'loading' | 'ok' | 'error';
  modelsError: string;
  resolved: { text: string; image: string } | null;
  keyState: 'missing' | 'unknown' | 'ok' | 'invalid';
  engineMode: string;
  section: string | null;
}

export class Store<S extends object> {
  private listeners = new Set<() => void>();
  constructor(private state: S) {}
  get = (): S => this.state;
  set = (patch: Partial<S> | ((s: S) => Partial<S>)) => {
    const p = typeof patch === 'function' ? patch(this.state) : patch;
    this.state = { ...this.state, ...p };
    this.listeners.forEach((l) => l());
  };
  subscribe = (l: () => void) => {
    this.listeners.add(l);
    return () => {
      this.listeners.delete(l);
    };
  };
}

export function initialUiState(host: string): UiState {
  return {
    settings: DEFAULT_SETTINGS,
    host,
    panelOpen: false,
    mode: 'settings',
    target: 'all',
    live: false,
    tabVisible: false,
    pages: [],
    frames: {},
    detectedLang: '',
    currentPageId: null,
    editor: {
      open: false,
      pageId: null,
      tool: 'text',
      selection: [],
      brushSize: 28,
      brushHardness: 0.8,
      paintColor: '#ffffff',
      zoom: 1,
      fit: 'page',
      showOriginal: false,
      version: 0,
      canUndo: false,
      canRedo: false,
      inpaintEngine: 'local',
      editingTextId: null,
      findOpen: false,
    },
    toasts: [],
    usage: null,
    models: [],
    modelsState: 'idle',
    modelsError: '',
    resolved: null,
    keyState: 'unknown',
    engineMode: 'idle',
    section: null,
  };
}

function shallowEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a as object), kb = Object.keys(b as object);
  if (ka.length !== kb.length) return false;
  for (const k of ka) if (!Object.is((a as any)[k], (b as any)[k])) return false;
  return true;
}

/** Subscribe to a slice of the store; re-renders only when the slice changes (shallow). */
export function useStore<S extends object, T>(store: Store<S>, selector: (s: S) => T): T {
  const last = useRef<{ v: T } | null>(null);
  const getSnap = useCallback(() => {
    const v = selector(store.get());
    if (last.current && shallowEqual(last.current.v, v)) return last.current.v;
    last.current = { v };
    return v;
  }, [store, selector]);
  return useSyncExternalStore(store.subscribe, getSnap);
}
