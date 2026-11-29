import { useApp, useUi } from './App';

export function Toasts() {
  const toasts = useUi((s) => s.toasts);
  const { store } = useApp();
  if (!toasts.length) return null;
  return (
    <div className="toasts" role="status" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`toast ${t.kind}`}>
          <span className="ti" />
          <span className="tx">{t.text}</span>
          {t.action ? (
            <button
              onClick={() => {
                t.action!.run();
                store.set((s) => ({ toasts: s.toasts.filter((x) => x.id !== t.id) }));
              }}
            >
              {t.action.label}
            </button>
          ) : null}
        </div>
      ))}
    </div>
  );
}
