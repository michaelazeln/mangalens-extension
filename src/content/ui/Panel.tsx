import { useEffect } from 'react';
import {
  LuCircleX,
  LuCopy,
  LuDownload,
  LuImage,
  LuImages,
  LuLanguages,
  LuMoon,
  LuPalette,
  LuRedo2,
  LuRefreshCw,
  LuSearch,
  LuSettings,
  LuSparkles,
  LuSquarePen,
  LuSun,
  LuUndo2,
  LuX,
} from 'react-icons/lu';
import { formatTokens } from '../../shared/util';
import { useApp, useUi } from './App';
import { Segmented, Switch } from './controls';
import { EditView, ExportMenu } from './EditView';
import { SettingsView } from './SettingsView';
import { LensMark } from './Tab';

export function Panel() {
  const { ctl, store } = useApp();
  const open = useUi((s) => s.panelOpen);
  const side = useUi((s) => s.settings.tabSide);
  const theme = useUi((s) => s.settings.theme);
  const mode = useUi((s) => s.mode);
  const live = useUi((s) => s.live);
  const host = useUi((s) => s.host);
  const editorOpen = useUi((s) => s.editor.open);
  const everywhere = useUi((s) => s.settings.liveEverywhere);

  useEffect(() => {
    if (open) {
      void ctl.refreshUsage();
      if (ctl.settings().apiKey && store.get().modelsState === 'idle') void ctl.loadModels();
    }
  }, [open]);

  return (
    <aside className={`panel ${side} ${open ? 'open' : ''}`} aria-label="MangaLens panel" aria-hidden={!open} data-open={open ? '1' : '0'}>
      <div className="panel-head">
        <div className="brand">
          <LensMark className="brand-mark" />
          MangaLens
        </div>
        <div className="head-spacer" />
        <button className="icon-btn" title={theme === 'dark' ? 'Light theme' : 'Dark theme'} aria-label="Toggle theme" onClick={() => ctl.updateSettings({ theme: theme === 'dark' ? 'light' : 'dark' })}>
          {theme === 'dark' ? <LuSun /> : <LuMoon />}
        </button>
        <button className="icon-btn" title="Close (Alt+Shift+M)" aria-label="Close panel" onClick={() => store.set({ panelOpen: false })}>
          <LuX />
        </button>
      </div>
      <div className="body">
        <div className={`live ${live ? 'on' : ''}`}>
          <div className="live-row">
            <div className="t">
              <b>Live translation</b>
              <span>{live ? `Translating pages on ${host} as you read` : `Off for ${host}`}</span>
            </div>
            <Switch on={live} onChange={(v) => ctl.setLive(v)} label="Live translation on this site" />
          </div>
          <label className="live-all">
            <input type="checkbox" checked={everywhere} onChange={(e: Event) => void ctl.updateSettings({ liveEverywhere: (e.target as HTMLInputElement).checked })} />
            <span>On every manga site I open</span>
          </label>
        </div>
        <StatusLine />
        <div className="section">
          <div className="h">Mode</div>
          <Segmented
            value={mode}
            ariaLabel="Mode"
            onChange={(m) => {
              store.set({ mode: m });
              if (m === 'edit' && !editorOpen) {
                const cur = ctl.currentJob();
                if (cur?.doc) store.set((s) => ({ editor: { ...s.editor, open: true, pageId: cur.id, selection: [] } }));
              }
            }}
            options={[
              { value: 'settings', label: 'Settings', icon: LuSettings },
              { value: 'edit', label: 'Edit', icon: LuSquarePen },
            ]}
          />
        </div>
        <div className="divider" />
        {mode === 'settings' ? <SettingsView /> : <EditView />}
      </div>
      <Footer />
    </aside>
  );
}

const BUSY = ['loading', 'analyzing', 'cleaning', 'redrawing', 'queued'];

function StatusLine() {
  const pages = useUi((s) => s.pages);
  const frames = useUi((s) => s.frames);
  const usage = useUi((s) => s.usage);
  const fr = Object.values(frames);
  const total = pages.length + fr.reduce((a, f) => a + f.total, 0);
  if (!total) return <div className="status">No comic pages detected yet on this page.</div>;
  const done = pages.filter((p) => p.status === 'done').length + fr.reduce((a, f) => a + f.done, 0);
  const busy = pages.filter((p) => BUSY.includes(p.status)).length + fr.reduce((a, f) => a + f.busy, 0);
  const failed = pages.filter((p) => p.status === 'error').length + fr.reduce((a, f) => a + f.failed, 0);
  const pct = total ? done / total : 0;
  const inFrames = fr.reduce((a, f) => a + f.total, 0);
  return (
    <div className="status" title={usage ? `Today: ${usage.pages} pages, ${formatTokens(usage.prompt + usage.output + usage.thoughts)} tokens` : ''}>
      <span>
        {done}/{total} done{busy ? ` · ${busy} working` : ''}
        {failed ? ` · ${failed} failed` : ''}
        {inFrames ? ` · ${inFrames} in embedded reader` : ''}
      </span>
      <span className="bar">
        <i style={{ width: `${Math.round(pct * 100)}%` }} />
      </span>
    </div>
  );
}

function Footer() {
  const { ctl, store } = useApp();
  const mode = useUi((s) => s.mode);
  const target = useUi((s) => s.target);
  const editor = useUi((s) => ({ open: s.editor.open, canUndo: s.editor.canUndo, canRedo: s.editor.canRedo, pageId: s.editor.pageId }));
  const anyBusy = useUi((s) => s.pages.some((p) => BUSY.includes(p.status)) || Object.values(s.frames).some((f) => f.busy > 0));
  const anyFailed = useUi((s) => s.pages.some((p) => p.status === 'error' || p.status === 'cancelled') || Object.values(s.frames).some((f) => f.failed > 0));
  const all = target === 'all';
  if (mode === 'edit') {
    const job = ctl.jobById(editor.pageId);
    const bump = () => store.set((s) => ({ editor: { ...s.editor, version: s.editor.version + 1, canUndo: !!job?.history.length, canRedo: !!job?.future.length } }));
    return (
      <div className="foot">
        <div className="h">Actions</div>
        <div className="actions">
          <button
            className="btn"
            disabled={!editor.canUndo}
            onClick={() => {
              if (job?.undo()) {
                job.scheduleRender(30);
                job.scheduleSave();
                bump();
              }
            }}
          >
            <LuUndo2 /> Undo
          </button>
          <button
            className="btn"
            disabled={!editor.canRedo}
            onClick={() => {
              if (job?.redo()) {
                job.scheduleRender(30);
                job.scheduleSave();
                bump();
              }
            }}
          >
            <LuRedo2 /> Redo
          </button>
          <ExportMenu trigger={(open) => (
            <button className="btn" onClick={open}>
              <LuCopy /> Export texts
            </button>
          )} />
          <button className="btn" onClick={() => store.set((s) => ({ editor: { ...s.editor, findOpen: !s.editor.findOpen } }))}>
            <LuSearch /> Find &amp; replace
          </button>
        </div>
      </div>
    );
  }
  return (
    <div className="foot">
      <div className="h">Target</div>
      <div className="target" style={{ marginBottom: 12 }}>
        <Segmented
          value={target}
          ariaLabel="Target"
          onChange={(t) => store.set({ target: t })}
          options={[
            { value: 'this', label: 'This image', icon: LuImage },
            { value: 'all', label: 'All images', icon: LuImages },
          ]}
        />
      </div>
      <div className="h">Actions</div>
      <div className="actions">
        <button className="btn primary" onClick={() => ctl.translateTargets()}>
          <LuLanguages /> {all ? 'Translate all' : 'Translate'}
        </button>
        <button className="btn" onClick={() => ctl.inpaintTargets()} title="Remove the original text without adding a translation">
          <LuSparkles className="c-inpaint" /> {all ? 'Inpaint all' : 'Inpaint'}
        </button>
        <button className="btn" onClick={() => ctl.colorizeTargets()}>
          <LuPalette className="c-color" /> {all ? 'Colorize all' : 'Colorize'}
        </button>
        <button className="btn" onClick={() => ctl.downloadTargets()}>
          <LuDownload /> {all ? 'Download all' : 'Download'}
        </button>
        <button className="btn" disabled={!anyBusy} onClick={() => ctl.cancelAll()}>
          <LuCircleX className="c-cancel" /> {all ? 'Cancel all' : 'Cancel'}
        </button>
        <button className="btn" disabled={!anyFailed} onClick={() => ctl.retryFailed()}>
          <LuRefreshCw className="c-retry" /> Retry failed
        </button>
      </div>
    </div>
  );
}
