import type { Store, UiState } from '../store';
import type { PageJob } from '../live/pageJob';

/** Tiny event bus between the edit panel and the canvas editor. */
export const editorBus = new EventTarget();

export function emitEditor(type: 'apply-inpaint' | 'clear-strokes' | 'fit' | 'focus-text' | 'insert-image', detail?: unknown) {
  editorBus.dispatchEvent(new CustomEvent(type, { detail }));
}

/** Notify the UI that the open document changed. */
export function bumpEditor(store: Store<UiState>, job: PageJob | undefined, opts: { render?: boolean; save?: boolean } = { render: true, save: true }) {
  store.set((s) => ({
    editor: { ...s.editor, version: s.editor.version + 1, canUndo: !!job?.history.length, canRedo: !!job?.future.length },
  }));
  if (job && opts.render !== false) job.scheduleRender(120);
  if (job?.doc?.texts.some((t) => t.link)) (window as unknown as { __mangalens?: { ctl: { syncLinks(j: PageJob): void } } }).__mangalens?.ctl.syncLinks(job);
  if (job && opts.save !== false) {
    if (job.doc) {
      job.doc.edited = true;
      job.doc.updatedAt = Date.now();
    }
    job.scheduleSave();
  }
}

const lastPush = new WeakMap<PageJob, { at: number; key: string }>();

/** Push an undo step, merging rapid changes to the same thing (slider drags, typing). */
export function historyStep(job: PageJob, key: string) {
  const prev = lastPush.get(job);
  const now = Date.now();
  if (prev && prev.key === key && now - prev.at < 900) {
    prev.at = now;
    return;
  }
  job.pushHistory();
  lastPush.set(job, { at: now, key });
}
