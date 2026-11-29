export const CSS = /* css */ `
:host { all: initial; }
* { box-sizing: border-box; }
.ml {
  --bg: #1c1e21; --bg-2: #24272b; --bg-3: #2d3135; --bg-4: #363b40; --line: #363a3f; --line-2: #464c52;
  --text: #eceff1; --muted: #a0a8ae; --faint: #6f777e;
  --accent: #127e97; --accent-hi: #1ea3c2; --accent-soft: rgba(30,163,194,.16); --accent-ink: #f2fdff;
  --primary: #2d6bff; --primary-hi: #4a80ff;
  --ok: #3ddc84; --warn: #ffb547; --err: #ff6b6b; --select: #ff9a3c;
  --shadow: 0 12px 40px rgba(0,0,0,.45), 0 2px 8px rgba(0,0,0,.3);
  --r: 12px; --r-sm: 9px;
  font: 400 14px/1.4 ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
  color: var(--text);
  -webkit-font-smoothing: antialiased;
  -webkit-tap-highlight-color: transparent;
}
.ml.light {
  --bg: #f5f6f7; --bg-2: #ffffff; --bg-3: #eceef0; --bg-4: #e2e5e8; --line: #d7dbde; --line-2: #c4c9cd;
  --text: #15191c; --muted: #5a636a; --faint: #8b9399;
  --accent: #0f7a92; --accent-hi: #138eaa; --accent-soft: rgba(19,142,170,.12); --accent-ink: #ffffff;
  --primary: #2a63f0; --primary-hi: #3f74f5;
  --shadow: 0 12px 40px rgba(20,30,40,.18), 0 2px 8px rgba(20,30,40,.12);
}
button { font: inherit; color: inherit; }
button:focus-visible, input:focus-visible, textarea:focus-visible, select:focus-visible, [tabindex]:focus-visible {
  outline: 2px solid var(--accent-hi); outline-offset: 2px;
}
@media (prefers-reduced-motion: reduce) { .ml * { transition: none !important; animation: none !important; } }

/* ------------------------------------------------------------ corner tab (folded page corner) */
.tab {
  position: fixed; z-index: 3; width: 46px; height: 46px; border: 0; padding: 0; cursor: pointer;
  background: transparent; filter: drop-shadow(0 3px 8px rgba(0,0,0,.35));
  transition: transform .18s ease, opacity .2s;
}
.tab.right { right: 0; } .tab.left { left: 0; }
.tab .fold { position: absolute; inset: 0; }
.tab svg.corner { width: 100%; height: 100%; display: block; }
.tab .lens { position: absolute; width: 18px; height: 18px; top: 7px; color: #0d1114; }
.tab.right .lens { right: 7px; } .tab.left .lens { left: 7px; }
.tab .dot { position: absolute; top: 5px; width: 9px; height: 9px; border-radius: 50%; border: 2px solid #fff; }
.tab.right .dot { right: 4px; } .tab.left .dot { left: 4px; }
.tab .dot.dot-live { background: var(--ok); } .tab .dot.dot-busy { background: var(--accent-hi); animation: pulse 1s ease-in-out infinite; }
.tab:hover { transform: scale(1.06); }
.tab.dragging { transition: none; }
@keyframes pulse { 0%,100% { opacity: 1 } 50% { opacity: .35 } }

/* ------------------------------------------------------------ panel */
.panel {
  position: fixed; top: 0; bottom: 0; z-index: 4; width: min(384px, 92vw);
  display: flex; flex-direction: column; background: var(--bg); box-shadow: var(--shadow);
  transition: transform .26s cubic-bezier(.2,.8,.2,1);
}
.panel.right { right: 0; border-left: 1px solid var(--line); transform: translateX(105%); }
.panel.left { left: 0; border-right: 1px solid var(--line); transform: translateX(-105%); }
/* no transform at all once open: a transformed panel would make the dropdown lists (fixed
   position) open relative to the panel instead of the window, i.e. off screen on the right */
.panel.open { transform: none; }
.panel-head { display: flex; align-items: center; gap: 8px; padding: 12px 14px 10px; border-bottom: 1px solid var(--line); }
.brand { font: 400 24px/1 "ML Bangers", Impact, sans-serif; letter-spacing: .03em; color: var(--text); display: flex; align-items: center; gap: 7px; }
.brand-mark { width: 22px; height: 22px; color: var(--accent-hi); }
.head-spacer { flex: 1; }
.icon-btn {
  width: 34px; height: 34px; border-radius: 10px; border: 1px solid transparent; background: transparent; color: var(--muted);
  display: inline-grid; place-items: center; cursor: pointer; flex: none;
}
.icon-btn:hover { background: var(--bg-3); color: var(--text); }
.icon-btn.active { background: var(--accent); color: var(--accent-ink); }
.icon-btn svg { width: 18px; height: 18px; }
.body { flex: 1; overflow-y: auto; overscroll-behavior: contain; padding: 14px 16px 20px; scrollbar-width: thin; }
.body::-webkit-scrollbar { width: 8px; } .body::-webkit-scrollbar-thumb { background: var(--bg-4); border-radius: 8px; }
.foot { border-top: 1px solid var(--line); padding: 12px 16px calc(14px + env(safe-area-inset-bottom)); background: var(--bg); }

.h { font-size: 12px; font-weight: 700; letter-spacing: .09em; text-transform: uppercase; color: var(--muted); margin: 0 0 9px; }
.sub { font-size: 13px; font-weight: 600; color: var(--muted); margin: 0 0 6px; }
.section { margin: 0 0 18px; }
.divider { height: 1px; background: var(--line); margin: 16px 0; }
.note { font-size: 12.5px; color: var(--muted); line-height: 1.45; }
.note a { color: var(--accent-hi); }
.grid2 { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
.grid2-wide { display: grid; grid-template-columns: 1.45fr 1fr; gap: 10px; }
.row { display: flex; align-items: center; gap: 8px; }
.row.between { justify-content: space-between; }
.stack { display: flex; flex-direction: column; gap: 10px; }
.field { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.label { font-size: 13px; font-weight: 600; color: var(--muted); }

/* live switch row */
.live { padding: 12px 14px 10px; border: 1px solid var(--line); border-radius: var(--r); background: var(--bg-2); margin-bottom: 16px; }
.live-row { display: flex; align-items: center; gap: 12px; }
.live-all { display: flex; align-items: center; gap: 8px; margin-top: 9px; padding-top: 9px; border-top: 1px dashed var(--line); font-size: 12.5px; color: var(--muted); cursor: pointer; user-select: none; }
.live-all input { width: 15px; height: 15px; margin: 0; accent-color: var(--ok); cursor: pointer; }
.live .t { flex: 1; min-width: 0; }
.live .t b { display: block; font-size: 14px; font-weight: 650; }
.live .t span { display: block; font-size: 12px; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.live.on { border-color: color-mix(in srgb, var(--ok) 45%, var(--line)); }

/* segmented */
.seg { display: flex; gap: 4px; padding: 4px; border-radius: 13px; background: var(--bg-2); border: 1px solid var(--line); }
.seg button {
  flex: 1; display: inline-flex; align-items: center; justify-content: center; gap: 8px; min-height: 38px; border: 0; border-radius: 10px;
  background: transparent; color: var(--muted); cursor: pointer; font-size: 13px; font-weight: 700; letter-spacing: .07em; text-transform: uppercase;
}
.seg button svg { width: 17px; height: 17px; }
.seg button:hover { color: var(--text); }
.seg button.on { background: var(--accent); color: var(--accent-ink); }
.seg.small button { min-height: 32px; font-size: 12px; letter-spacing: .04em; text-transform: none; font-weight: 600; }
.seg.icons button { min-height: 36px; }

/* select */
.sel { position: relative; min-width: 0; }
.sel-btn {
  width: 100%; display: flex; align-items: center; gap: 9px; min-height: 46px; padding: 0 12px; border-radius: var(--r);
  border: 1px solid var(--line-2); background: var(--bg); cursor: pointer; text-align: left;
}
.sel-btn:hover { border-color: var(--faint); }
.sel-btn .ic { color: var(--text); flex: none; display: grid; place-items: center; }
.sel-btn .ic svg { width: 19px; height: 19px; }
.sel-btn .v { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-size: 15.5px; }
.sel-btn .chev { color: var(--muted); flex: none; width: 16px; height: 16px; }
.menu {
  position: fixed; z-index: 50; min-width: 220px; max-width: min(360px, 92vw); max-height: min(420px, 60vh); overflow-y: auto;
  background: var(--bg-2); border: 1px solid var(--line-2); border-radius: var(--r); box-shadow: var(--shadow); padding: 6px;
}
.menu .search { width: 100%; margin: 0 0 6px; }
.menu-item { width: 100%; display: flex; align-items: center; gap: 10px; padding: 9px 10px; border: 0; background: transparent; border-radius: 8px; cursor: pointer; text-align: left; }
.menu-item:hover, .menu-item.kb { background: var(--bg-3); }
.menu-item.on { color: var(--accent-hi); }
.menu-item .mi-main { flex: 1; min-width: 0; }
.menu-item .mi-sub { display: block; font-size: 11.5px; color: var(--muted); }
.menu-group { font-size: 11px; font-weight: 700; color: var(--faint); letter-spacing: .08em; text-transform: uppercase; padding: 8px 10px 4px; }
.menu-item svg.check { width: 16px; height: 16px; flex: none; }

/* inputs */
.input, .textarea {
  width: 100%; min-height: 40px; padding: 9px 11px; border-radius: var(--r-sm); border: 1px solid var(--line-2); background: var(--bg); color: var(--text);
  font: inherit; font-size: 14px;
}
.textarea { min-height: 88px; resize: vertical; line-height: 1.45; }
.input::placeholder, .textarea::placeholder { color: var(--faint); }
.input.mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 13px; }

/* toggle */
.switch { position: relative; width: 44px; height: 26px; flex: none; border-radius: 99px; border: 0; background: var(--bg-4); cursor: pointer; transition: background .15s; padding: 0; }
.switch::after { content: ""; position: absolute; top: 3px; left: 3px; width: 20px; height: 20px; border-radius: 50%; background: #fff; transition: transform .18s; box-shadow: 0 1px 3px rgba(0,0,0,.3); }
.switch.on { background: var(--ok); }
.switch.on::after { transform: translateX(18px); }
.toggle-row { display: flex; align-items: center; gap: 12px; padding: 8px 0; }
.toggle-row .tr-t { flex: 1; min-width: 0; }
.toggle-row .tr-t b { display: block; font-size: 14px; font-weight: 600; }
.toggle-row .tr-t span { display: block; font-size: 12px; color: var(--muted); }

/* chips (more options / whitelist) */
.chips { display: flex; flex-wrap: wrap; gap: 8px; }
.chip {
  display: inline-flex; align-items: center; gap: 7px; min-height: 38px; padding: 0 12px; border-radius: 11px; border: 1px solid var(--line-2);
  background: var(--bg); cursor: pointer; font-size: 13px; font-weight: 600; color: var(--muted);
}
.chip svg { width: 17px; height: 17px; }
.chip.on { border-color: var(--accent-hi); color: var(--text); background: var(--accent-soft); }
.chip.square { width: 46px; height: 46px; padding: 0; justify-content: center; border-radius: 13px; }
.chip.square svg { width: 21px; height: 21px; }

/* collapsible rows */
.coll { border-top: 1px solid var(--line); }
.coll:last-child { border-bottom: 1px solid var(--line); }
.coll-h { width: 100%; display: flex; align-items: center; gap: 10px; padding: 17px 2px; border: 0; background: transparent; cursor: pointer; text-align: left; }
.coll-h .ct { flex: 1; font-size: 13.5px; font-weight: 800; letter-spacing: .09em; text-transform: uppercase; }
.coll-h .cs { font-size: 12px; color: var(--muted); font-weight: 500; letter-spacing: 0; text-transform: none; margin-left: 6px; }
.coll-h svg { width: 18px; height: 18px; color: var(--muted); transition: transform .18s; }
.coll.open > .coll-h svg { transform: rotate(90deg); }
.coll-b { padding: 0 2px 18px; }
.link { border: 0; background: none; padding: 0; color: var(--accent-hi); cursor: pointer; font: inherit; text-decoration: underline; text-underline-offset: 2px; }
.link-row { display: inline-flex; align-items: center; gap: 8px; border: 0; background: transparent; color: var(--muted); font-size: 15px; cursor: pointer; padding: 6px 0; }
.link-row svg { width: 17px; height: 17px; transition: transform .18s; }
.link-row.open svg { transform: rotate(90deg); }

/* sliders */
.slider { display: flex; align-items: center; gap: 10px; }
.slider .sic { color: var(--muted); flex: none; display: grid; place-items: center; }
.slider .sic svg { width: 20px; height: 20px; }
.slider input[type=range] { flex: 1; min-width: 40px; -webkit-appearance: none; appearance: none; height: 6px; border-radius: 6px; background: var(--bg-4); outline-offset: 4px; }
.slider input[type=range]::-webkit-slider-thumb { -webkit-appearance: none; width: 20px; height: 20px; border-radius: 50%; background: var(--accent-hi); border: 3px solid #fff; box-shadow: 0 1px 4px rgba(0,0,0,.4); cursor: pointer; }
.slider input[type=range]::-moz-range-thumb { width: 16px; height: 16px; border-radius: 50%; background: var(--accent-hi); border: 3px solid #fff; cursor: pointer; }
.slider .num { width: 70px; flex: none; text-align: right; min-height: 34px; padding: 4px 9px; border-radius: 9px; border: 1px solid var(--line-2); background: var(--bg); color: var(--text); font: 600 14px/1 ui-sans-serif, system-ui, sans-serif; }

/* swatches */
.swatches { display: flex; gap: 10px; padding: 9px 11px; border: 1px solid var(--line-2); border-radius: var(--r); background: var(--bg); }
.sw { display: flex; flex-direction: column; gap: 5px; font-size: 12px; font-weight: 600; color: var(--muted); flex: 1; min-width: 0; }
.sw label { position: relative; display: block; height: 26px; border-radius: 7px; border: 2px solid var(--line-2); cursor: pointer; overflow: hidden; }
.sw input[type=color] { position: absolute; inset: -6px; width: calc(100% + 12px); height: calc(100% + 12px); opacity: 0; cursor: pointer; }

/* card groups in edit mode */
.card { background: var(--bg-2); border: 1px solid var(--line); border-radius: 16px; padding: 14px; margin-bottom: 14px; }
.card .h { margin-bottom: 12px; }

/* action buttons */
.actions { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
.btn {
  display: inline-flex; align-items: center; justify-content: center; gap: 9px; min-height: 46px; padding: 0 12px; border-radius: var(--r);
  border: 1px solid var(--line-2); background: var(--bg-2); color: var(--text); cursor: pointer; font-size: 15px; font-weight: 600; white-space: nowrap;
}
.btn svg { width: 19px; height: 19px; flex: none; }
.btn:hover { background: var(--bg-3); }
.btn:disabled { opacity: .45; cursor: default; }
.btn.primary { background: var(--primary); border-color: var(--primary-hi); color: #fff; }
.btn.primary:hover { background: var(--primary-hi); }
.btn.small { min-height: 36px; font-size: 13px; border-radius: 10px; }
.btn.ghost { background: transparent; }
.btn.danger { color: var(--err); }
.btn .c-inpaint { color: #3ddc84; } .btn .c-color { color: #ffc23d; } .btn .c-cancel { color: var(--err); } .btn .c-retry { color: #ff7a7a; }
.btn.wide { width: 100%; }

/* status summary */
.status { display: flex; align-items: center; gap: 10px; font-size: 12.5px; color: var(--muted); margin: 0 0 10px; min-height: 18px; }
.status .bar { flex: 1; height: 4px; border-radius: 4px; background: var(--bg-4); overflow: hidden; }
.status .bar i { display: block; height: 100%; background: var(--accent-hi); transition: width .3s; }

/* page list */
.pages { display: grid; grid-template-columns: repeat(auto-fill, minmax(96px, 1fr)); gap: 8px; }
.pg { position: relative; border: 1px solid var(--line); border-radius: 10px; background: var(--bg-2); padding: 8px; cursor: pointer; text-align: left; min-height: 64px; }
.pg:hover { border-color: var(--accent-hi); }
.pg b { display: block; font-size: 13px; }
.pg span { display: block; font-size: 11px; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.pg .st { position: absolute; top: 8px; right: 8px; width: 8px; height: 8px; border-radius: 50%; background: var(--faint); }
.pg .st.done { background: var(--ok); } .pg .st.error { background: var(--err); } .pg .st.busy { background: var(--accent-hi); animation: pulse 1s infinite; }
.pg.cur { border-color: var(--accent-hi); box-shadow: inset 0 0 0 1px var(--accent-hi); }

/* tools grid */
.tools { display: grid; grid-template-columns: repeat(7, 1fr); gap: 4px; padding: 5px; border: 1px solid var(--line-2); border-radius: 14px; background: var(--bg-2); }
.tool { height: 46px; border: 0; border-radius: 10px; background: transparent; color: var(--text); display: grid; place-items: center; cursor: pointer; }
.tool svg { width: 23px; height: 23px; }
.tool:hover { background: var(--bg-3); }
.tool.on { background: var(--accent); color: var(--accent-ink); }
.tool-desc { margin: 14px 2px 16px; }
.tool-desc b { display: block; font-size: 16px; font-weight: 600; margin-bottom: 3px; }
.tool-desc span { font-size: 13.5px; color: var(--muted); }

.fmt { display: grid; grid-template-columns: repeat(4, 1fr); gap: 2px; padding: 4px; border: 1px solid var(--line-2); border-radius: var(--r); background: var(--bg); }
.fmt button { height: 38px; border: 0; border-radius: 8px; background: transparent; cursor: pointer; font-weight: 800; font-size: 16px; color: var(--text); }
.fmt button.on { background: var(--accent); color: var(--accent-ink); }
.fmt button:hover:not(.on) { background: var(--bg-3); }

/* toasts */
.toasts { position: fixed; z-index: 60; left: 50%; bottom: calc(18px + env(safe-area-inset-bottom)); transform: translateX(-50%); display: flex; flex-direction: column; gap: 8px; align-items: center; width: min(460px, calc(100vw - 24px)); pointer-events: none; }
.toast { pointer-events: auto; display: flex; align-items: center; gap: 10px; padding: 11px 14px; border-radius: 12px; background: var(--bg-2); border: 1px solid var(--line-2); box-shadow: var(--shadow); font-size: 13.5px; width: 100%; animation: tin .22s ease; }
.toast .ti { width: 9px; height: 9px; border-radius: 50%; flex: none; background: var(--accent-hi); }
.toast.success .ti { background: var(--ok); } .toast.warn .ti { background: var(--warn); } .toast.error .ti { background: var(--err); }
.toast .tx { flex: 1; min-width: 0; }
.toast button { border: 0; background: transparent; color: var(--accent-hi); font-weight: 700; cursor: pointer; }
@keyframes tin { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: none; } }

/* key callout */
.callout { border: 1px solid color-mix(in srgb, var(--warn) 50%, var(--line)); background: color-mix(in srgb, var(--warn) 10%, var(--bg-2)); border-radius: var(--r); padding: 12px 13px; margin-bottom: 16px; }
.callout b { display: block; margin-bottom: 4px; }
.callout.err { border-color: color-mix(in srgb, var(--err) 55%, var(--line)); background: color-mix(in srgb, var(--err) 10%, var(--bg-2)); }
.usage { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; }
.usage div { background: var(--bg-2); border: 1px solid var(--line); border-radius: 10px; padding: 9px 10px; }
.usage b { display: block; font-size: 17px; font-weight: 700; }
.usage span { font-size: 11.5px; color: var(--muted); }

/* ------------------------------------------------------------ editor */
.editor { position: fixed; inset: 0; z-index: 2; background: color-mix(in srgb, var(--bg) 92%, #000); display: flex; flex-direction: column; }
.editor.with-panel.right { right: min(384px, 92vw); }
.editor.with-panel.left { left: min(384px, 92vw); }
.ed-top { display: flex; align-items: center; gap: 10px; padding: 10px 12px; border-bottom: 1px solid var(--line); background: var(--bg); }
.usage-pill { font-size: 12px; font-weight: 600; color: var(--muted); padding: 5px 10px; border: 1px solid var(--line); border-radius: 999px; white-space: nowrap; background: var(--bg-2); }
.ed-top .title { flex: 1; min-width: 0; text-align: right; color: var(--muted); font-size: 14px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.pill { display: inline-flex; align-items: center; gap: 8px; min-height: 36px; padding: 0 13px; border-radius: 10px; border: 1px solid var(--line-2); background: var(--bg-2); cursor: pointer; font-size: 14px; font-weight: 600; white-space: nowrap; }
.pill.on { background: var(--accent); color: var(--accent-ink); border-color: var(--accent-hi); }
.pill svg { width: 17px; height: 17px; }
.stage { position: relative; flex: 1; overflow: hidden; touch-action: none; background-image: radial-gradient(color-mix(in srgb, var(--line) 70%, transparent) 1px, transparent 1px); background-size: 18px 18px; }
.stage canvas.page { position: absolute; left: 0; top: 0; transform-origin: 0 0; box-shadow: 0 6px 30px rgba(0,0,0,.45); image-rendering: auto; }
.overlay { position: absolute; left: 0; top: 0; transform-origin: 0 0; pointer-events: none; }
.selbox { position: absolute; border: 2px dashed var(--select); pointer-events: none; }
.selbox.multi { border-style: dotted; }
.handle { position: absolute; width: 14px; height: 14px; margin: -7px 0 0 -7px; border-radius: 50%; background: #fff; border: 2px solid var(--select); pointer-events: auto; touch-action: none; }
.handle.rot { background: var(--select); }
.minibar { position: absolute; display: flex; gap: 2px; padding: 4px; border-radius: 12px; background: var(--bg-2); border: 1px solid var(--line-2); box-shadow: var(--shadow); pointer-events: auto; transform: translate(-50%, -100%); }
.minibar button { width: 38px; height: 38px; border: 0; border-radius: 9px; background: transparent; color: var(--text); display: grid; place-items: center; cursor: pointer; }
.minibar button:hover { background: var(--bg-3); }
.minibar button.del { color: var(--err); }
.minibar svg { width: 19px; height: 19px; }
.inline-edit { position: absolute; pointer-events: auto; min-width: 120px; padding: 8px; border-radius: 10px; border: 2px solid var(--select); background: var(--bg-2); color: var(--text); font: 600 15px/1.35 ui-sans-serif, system-ui, sans-serif; resize: both; box-shadow: var(--shadow); }
.brush-cursor { position: absolute; border: 1.5px solid #fff; border-radius: 50%; box-shadow: 0 0 0 1px rgba(0,0,0,.6); pointer-events: none; transform: translate(-50%, -50%); }
.marquee { position: absolute; border: 1.5px dashed var(--accent-hi); background: var(--accent-soft); pointer-events: none; }
.ed-bottom { display: flex; align-items: center; gap: 10px; padding: 10px 12px calc(10px + env(safe-area-inset-bottom)); border-top: 1px solid var(--line); background: var(--bg); }
.ed-bottom .zoom { color: var(--muted); font-weight: 600; min-width: 52px; }
.spacer { flex: 1; }
.empty { display: grid; place-items: center; height: 100%; color: var(--muted); text-align: center; padding: 24px; }
.mask-hint { position: absolute; left: 50%; top: 12px; transform: translateX(-50%); padding: 8px 12px; border-radius: 10px; background: var(--bg-2); border: 1px solid var(--line-2); font-size: 13px; box-shadow: var(--shadow); display: flex; gap: 8px; align-items: center; pointer-events: auto; }
.find { display: flex; flex-direction: column; gap: 8px; }
.kbd { font: 600 11px/1 ui-monospace, monospace; padding: 3px 5px; border-radius: 5px; background: var(--bg-3); border: 1px solid var(--line-2); color: var(--muted); }
.drag-handle { cursor: grab; }

@media (max-width: 640px) {
  .editor.with-panel.right, .editor.with-panel.left { right: 0; left: 0; }
  .panel { width: min(400px, 88vw); }
  .tools { grid-template-columns: repeat(7, 1fr); }
  .tool { height: 42px; }
  .usage-pill { display: none; }
}
/* phones and short screens: keep the action footer small so settings stay usable */
@media (max-width: 640px), (max-height: 680px) {
  .foot { padding: 8px 12px calc(8px + env(safe-area-inset-bottom)); }
  .foot > .h { display: none; }
  .foot .seg button { min-height: 30px; font-size: 11.5px; letter-spacing: .04em; }
  .foot .seg button svg { width: 15px; height: 15px; }
  .foot .target { margin-bottom: 8px !important; }
  .foot .actions { grid-template-columns: repeat(3, 1fr); gap: 6px; }
  .foot .btn { flex-direction: column; gap: 3px; min-height: 50px; padding: 4px 4px; font-size: 11.5px; border-radius: 10px; }
  .foot .btn svg { width: 17px; height: 17px; }
  .panel-head { padding: 8px 12px 7px; }
  .body { padding: 12px 14px 16px; }
}
`;
