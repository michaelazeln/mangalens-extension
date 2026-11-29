import { createContext, useContext, useEffect } from 'react';
import type { LiveController } from '../live/controller';
import { useStore, type Store, type UiState } from '../store';
import { Editor } from './Editor';
import { Panel } from './Panel';
import { CornerTab } from './Tab';
import { Toasts } from './Toasts';

export interface AppCtx {
  ctl: LiveController;
  store: Store<UiState>;
}

export const Ctx = createContext<AppCtx | null>(null);

export function useApp(): AppCtx {
  const c = useContext<AppCtx | null>(Ctx);
  if (!c) throw new Error('no app context');
  return c;
}

export function useUi<T>(sel: (s: UiState) => T): T {
  const { store } = useApp();
  return useStore(store, sel);
}

const selTheme = (s: UiState) => s.settings.theme;
const selVisible = (s: UiState) => s.tabVisible;
const selEditor = (s: UiState) => s.editor.open;

export function App(p: AppCtx) {
  return (
    <Ctx.Provider value={p}>
      <Root />
    </Ctx.Provider>
  );
}

function Root() {
  const theme = useUi(selTheme);
  const visible = useUi(selVisible);
  const editorOpen = useUi(selEditor);
  const { ctl, store } = useApp();
  useEffect(() => {
    // the extension registers Alt+Shift+M as a browser command; the userscript needs its own key handler
    if (__PLATFORM__ !== 'userscript') return;
    const onKey = (e: KeyboardEvent) => {
      if (e.altKey && e.shiftKey && (e.key === 'M' || e.key === 'm' || e.code === 'KeyM')) {
        e.preventDefault();
        store.set((s) => ({ panelOpen: !s.panelOpen, tabVisible: true }));
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [store]);
  void ctl;
  return (
    <div className={`ml ${theme === 'light' ? 'light' : ''}`}>
      {editorOpen ? <Editor /> : null}
      {visible || editorOpen ? <CornerTab /> : null}
      <Panel />
      <Toasts />
    </div>
  );
}
