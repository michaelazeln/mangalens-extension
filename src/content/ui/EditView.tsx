import { useState } from 'react';
import {
  LuAlignCenter,
  LuAlignLeft,
  LuAlignRight,
  LuBandage,
  LuCopyPlus,
  LuEraser,
  LuEye,
  LuEyeOff,
  LuImage,
  LuImagePlus,
  LuImages,
  LuLetterText,
  LuPaintRoller,
  LuRefreshCw,
  LuRotateCw,
  LuScanText,
  LuSquareDashedMousePointer,
  LuTrash2,
  LuType,
  LuWandSparkles,
  LuCaseSensitive,
  LuColumns2,
  LuRows2,
  LuMoveVertical,
  LuMoveHorizontal,
  LuBaseline,
  LuCircleDashed,
  LuSquareDashed,
  LuSquare,
  LuSun,
  LuBlend,
} from 'react-icons/lu';
import { FONTS, fontById } from '../../shared/fonts';
import type { TextObj, TextStyle } from '../../shared/types';
import type { PageJob } from '../live/pageJob';
import type { ToolId } from '../store';
import { useApp, useUi } from './App';
import { Collapsible, cx, Segmented, Select, Slider, Swatch, type SelectOption } from './controls';
import { bumpEditor, emitEditor, historyStep } from './editorBus';
import { applyStyleTo, effectiveSize, exportTexts, findMatches, replaceAll, retranslateText, type FindOptions } from './editorOps';

const TOOLS: { id: ToolId; icon: any; title: string; desc: string }[] = [
  { id: 'restore', icon: LuEraser, title: 'Restore brush', desc: 'Paint to bring back the original page (undo cleaning in an area).' },
  { id: 'paint', icon: LuPaintRoller, title: 'Paint brush', desc: 'Paint flat colour — handy for white-out in bubbles.' },
  { id: 'inpaint', icon: LuBandage, title: 'Inpaint brush', desc: 'Paint over anything to erase it; the art behind is rebuilt.' },
  { id: 'ocr', icon: LuScanText, title: 'Read area', desc: 'Drag a box around text that was missed — it is read, translated and lettered.' },
  { id: 'text', icon: LuType, title: 'Text tools', desc: 'Edit, move, resize, copy, delete, add, or colour texts.' },
  { id: 'select', icon: LuSquareDashedMousePointer, title: 'Select', desc: 'Drag across the page to select several texts and style them together.' },
  { id: 'image', icon: LuImage, title: 'Images', desc: 'Insert an image or sticker (credits page, redrawn patch) and place it.' },
];

export function useEditorJob(): { job: PageJob | undefined; selected: TextObj[]; version: number } {
  const { ctl } = useApp();
  const pageId = useUi((s) => s.editor.pageId);
  const version = useUi((s) => s.editor.version);
  const selection = useUi((s) => s.editor.selection);
  const job = ctl.jobById(pageId);
  const selected = (job?.doc?.texts || []).filter((t) => selection.includes(t.id));
  return { job, selected, version };
}

export function EditView() {
  const { ctl, store } = useApp();
  const ed = useUi((s) => s.editor);
  const pages = useUi((s) => s.pages);
  const { job, selected } = useEditorJob();

  if (!ed.open || !job) {
    return (
      <div>
        <div className="h">Pages on this site</div>
        {pages.length ? (
          <div className="pages">
            {pages.map((p) => (
              <button
                key={p.id}
                className={cx('pg', p.id === store.get().currentPageId && 'cur')}
                onClick={() => {
                  const j = ctl.jobById(p.id);
                  if (!j) return;
                  if (!j.doc) {
                    ctl.enqueue(j, 'translate', false, true);
                    ctl.toast('info', 'Translating this page first — the editor opens when it is ready.');
                    const off = store.subscribe(() => {
                      const pg = store.get().pages.find((x) => x.id === p.id);
                      if (pg?.status === 'done') {
                        off();
                        store.set((s) => ({ editor: { ...s.editor, open: true, pageId: p.id, selection: [] } }));
                      } else if (pg?.status === 'error') off();
                    });
                    return;
                  }
                  store.set((s) => ({ editor: { ...s.editor, open: true, pageId: p.id, selection: [] } }));
                }}
              >
                <span className={cx('st', p.status === 'done' && 'done', p.status === 'error' && 'error', ['loading', 'analyzing', 'cleaning', 'redrawing'].includes(p.status) && 'busy')} />
                <b>Image {p.index + 1}</b>
                <span>{p.status === 'done' ? `${p.regions} texts` : p.status === 'idle' ? 'Not translated' : p.stage || p.status}</span>
              </button>
            ))}
          </div>
        ) : (
          <div className="note">No comic pages found here yet. Scroll the reader so images load, or use “Translate” from the Settings tab.</div>
        )}
        <div className="note" style={{ marginTop: 12 }}>
          Pick a page to open the editor. You can also right-click an image → “MangaLens: open in editor”.
        </div>
      </div>
    );
  }

  const tool = TOOLS.find((t) => t.id === ed.tool) || TOOLS[4];
  const setTool = (id: ToolId) => store.set((s) => ({ editor: { ...s.editor, tool: id, selection: id === 'text' || id === 'select' ? s.editor.selection : [] } }));
  return (
    <div>
      {ed.findOpen ? <FindReplace job={job} /> : null}
      <div className="h">Tools</div>
      <div className="tools" role="toolbar" aria-label="Editor tools">
        {TOOLS.map((t) => (
          <button key={t.id} className={cx('tool', t.id === ed.tool && 'on')} title={t.title} aria-label={t.title} aria-pressed={t.id === ed.tool} onClick={() => setTool(t.id)}>
            <t.icon />
          </button>
        ))}
      </div>
      <div className="tool-desc">
        <b>{tool.title}</b>
        <span>{tool.desc}</span>
      </div>
      <div className="divider" />
      {ed.tool === 'text' || ed.tool === 'select' ? <TextProps job={job} selected={selected} /> : null}
      {ed.tool === 'restore' || ed.tool === 'paint' || ed.tool === 'inpaint' ? <BrushProps /> : null}
      {ed.tool === 'ocr' ? (
        <div className="note">Drag a box over the page. Works for missed bubbles, signs and SFX — the area is cleaned and re-lettered automatically.</div>
      ) : null}
      {ed.tool === 'image' ? <ImageProps job={job} /> : null}
    </div>
  );
}

function BrushProps() {
  const { store } = useApp();
  const ed = useUi((s) => s.editor);
  const set = (p: Partial<typeof ed>) => store.set((s) => ({ editor: { ...s.editor, ...p } }));
  return (
    <div className="card">
      <div className="h">Brush</div>
      <div className="stack">
        <div className="field">
          <span className="label">Size</span>
          <Slider value={ed.brushSize} min={2} max={200} onChange={(v) => set({ brushSize: v })} unit="px" ariaLabel="Brush size" />
        </div>
        <div className="field">
          <span className="label">Hardness</span>
          <Slider value={Math.round(ed.brushHardness * 100)} min={0} max={100} onChange={(v) => set({ brushHardness: v / 100 })} unit="%" ariaLabel="Brush hardness" />
        </div>
        {ed.tool === 'paint' ? (
          <div className="field">
            <span className="label">Colour</span>
            <div className="row">
              <div className="swatches" style={{ flex: 1 }}>
                <Swatch label="Paint" value={ed.paintColor} onChange={(v) => set({ paintColor: v })} />
              </div>
              {['#ffffff', '#000000'].map((c) => (
                <button key={c} className="chip square" aria-label={c === '#ffffff' ? 'White' : 'Black'} style={{ background: c }} onClick={() => set({ paintColor: c })} />
              ))}
            </div>
          </div>
        ) : null}
        {ed.tool === 'inpaint' ? (
          <>
            <div className="field">
              <span className="label">Engine</span>
              <Segmented small value={ed.inpaintEngine} onChange={(v) => set({ inpaintEngine: v })} options={[{ value: 'local', label: 'Local (instant)' }, { value: 'ai', label: 'AI redraw' }]} />
            </div>
            <div className="row">
              <button className="btn small primary" style={{ flex: 1 }} onClick={() => emitEditor('apply-inpaint')}>
                <LuWandSparkles /> Erase painted area
              </button>
              <button className="btn small" onClick={() => emitEditor('clear-strokes')}>
                Clear
              </button>
            </div>
          </>
        ) : null}
      </div>
    </div>
  );
}

function TextProps({ job, selected }: { job: PageJob; selected: TextObj[] }) {
  const { ctl, store } = useApp();
  const [fx, setFx] = useState(false);
  const s = useUi((st) => st.settings);
  if (!selected.length) {
    const texts = (job.doc?.texts || []).filter((t) => t.text);
    return (
      <div className="stack">
        <div className="note">Tap a text on the page to edit it. Drag on empty space to add a new text box (on touch screens, long-press).</div>
        <div className="row">
          <button
            className="btn small"
            onClick={() => {
              job.pushHistory();
              job.hideText = !job.hideText;
              bumpEditor(store, job);
            }}
          >
            {job.hideText ? <LuEye /> : <LuEyeOff />} {job.hideText ? 'Show all text' : 'Hide all text'}
          </button>
        </div>
        {texts.length ? <div className="h" style={{ marginTop: 6 }}>Texts on this page</div> : null}
        {texts.map((t) => (
          <button
            key={t.id}
            className="pg"
            style={{ minHeight: 0, opacity: t.hidden ? 0.5 : 1 }}
            onClick={() => {
              store.set((st) => ({ editor: { ...st.editor, selection: [t.id], tool: 'text' } }));
              emitEditor('focus-text', t.id);
            }}
          >
            <b style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{t.text || '(empty)'}</b>
            {t.src ? <span>{t.src}</span> : null}
          </button>
        ))}
      </div>
    );
  }
  const t = selected[0];
  const st = t.style;
  const multi = selected.length > 1;
  const upd = (patch: Partial<TextStyle>, key = Object.keys(patch).join(',')) => {
    historyStep(job, `style:${selected.map((x) => x.id).join(',')}:${key}`);
    for (const x of selected) {
      Object.assign(x.style, patch);
      x.userEdited = true;
    }
    bumpEditor(store, job);
  };
  const updObj = (patch: Partial<TextObj>, key = 'obj') => {
    historyStep(job, `obj:${t.id}:${key}`);
    Object.assign(t, patch);
    t.userEdited = true;
    bumpEditor(store, job);
  };
  const size = t.autoFit ? effectiveSize(ctl, t) : st.size;
  const fonts: SelectOption[] = [
    ...FONTS.map((f) => ({ value: f.id, label: f.label, group: f.category === 'sfx' ? 'Display / SFX' : 'Lettering', style: { fontFamily: `"${f.family}", sans-serif`, fontWeight: f.baseWeight } })),
    ...s.customFonts.map((c) => ({ value: c.id, label: c.label, group: 'Your fonts', style: { fontFamily: `"${c.family}", sans-serif` } })),
  ];
  return (
    <div>
      {!multi ? (
        <div className="card">
          <div className="h">Text</div>
          <div className="stack">
            <textarea
              className="textarea"
              value={t.text}
              aria-label="Translation"
              onChange={(e: any) => {
                historyStep(job, `text:${t.id}`);
                t.text = e.currentTarget.value;
                t.userEdited = true;
                bumpEditor(store, job);
              }}
            />
            {t.src ? <div className="note" title="Original text">{t.src}</div> : null}
            <div className="row" style={{ flexWrap: 'wrap' }}>
              <button
                className="btn small"
                title="Read and translate this bubble again"
                onClick={async () => {
                  try {
                    ctl.toast('info', 'Re-translating…');
                    await retranslateText(ctl, job, t);
                    store.set((x) => ({ editor: { ...x.editor, selection: [] } }));
                    bumpEditor(store, job);
                  } catch (e) {
                    ctl.toast('error', (e as Error).message);
                  }
                }}
              >
                <LuRefreshCw /> Re-translate
              </button>
              <button
                className="btn small"
                onClick={() => {
                  historyStep(job, `dup:${t.id}`);
                  const copy: TextObj = JSON.parse(JSON.stringify(t));
                  copy.id = `${t.id}_c${Date.now().toString(36)}`;
                  copy.regionId = undefined;
                  copy.x += 16;
                  copy.y += 16;
                  copy.userEdited = true;
                  job.doc!.texts.push(copy);
                  store.set((x) => ({ editor: { ...x.editor, selection: [copy.id] } }));
                  bumpEditor(store, job);
                }}
              >
                <LuCopyPlus /> Duplicate
              </button>
              <button
                className="btn small danger"
                onClick={() => {
                  job.pushHistory();
                  job.doc!.texts = job.doc!.texts.filter((x) => x.id !== t.id);
                  store.set((x) => ({ editor: { ...x.editor, selection: [] } }));
                  bumpEditor(store, job);
                }}
              >
                <LuTrash2 /> Delete
              </button>
            </div>
          </div>
        </div>
      ) : (
        <div className="card">
          <div className="row between">
            <b>{selected.length} texts selected</b>
            <button
              className="btn small danger"
              onClick={() => {
                job.pushHistory();
                const ids = new Set(selected.map((x) => x.id));
                job.doc!.texts = job.doc!.texts.filter((x) => !ids.has(x.id));
                store.set((x) => ({ editor: { ...x.editor, selection: [] } }));
                bumpEditor(store, job);
              }}
            >
              <LuTrash2 /> Delete
            </button>
          </div>
        </div>
      )}

      <div className="card">
        <div className="h">Typography</div>
        <div className="stack">
          <div className="grid2">
            <div className="field">
              <span className="label">Font</span>
              <Select icon={LuType} value={st.font} options={fonts} display={fontById(st.font, s.customFonts).label} onChange={(v) => upd({ font: v })} ariaLabel="Font" />
            </div>
            <div className="field">
              <span className="label">Formatting</span>
              <div className="fmt">
                <button className={cx(st.bold && 'on')} aria-pressed={st.bold} title="Bold" onClick={() => upd({ bold: !st.bold })}>
                  B
                </button>
                <button className={cx(st.italic && 'on')} aria-pressed={st.italic} title="Italic" style={{ fontStyle: 'italic', fontFamily: 'Georgia, serif' }} onClick={() => upd({ italic: !st.italic })}>
                  I
                </button>
                <button className={cx(st.caps === 'upper' && 'on')} aria-pressed={st.caps === 'upper'} title="Uppercase" onClick={() => upd({ caps: st.caps === 'upper' ? 'none' : 'upper' })}>
                  AG
                </button>
                <button className={cx(st.caps === 'lower' && 'on')} aria-pressed={st.caps === 'lower'} title="Lowercase" onClick={() => upd({ caps: st.caps === 'lower' ? 'none' : 'lower' })}>
                  ag
                </button>
              </div>
            </div>
          </div>
          <div className="grid2">
            <div className="field">
              <span className="label">Text alignment</span>
              <Segmented
                icons
                value={st.align}
                onChange={(v) => upd({ align: v })}
                options={[
                  { value: 'left', icon: LuAlignLeft, title: 'Left' },
                  { value: 'center', icon: LuAlignCenter, title: 'Centre' },
                  { value: 'right', icon: LuAlignRight, title: 'Right' },
                ]}
              />
            </div>
            <div className="field">
              <span className="label">Text layout</span>
              <Segmented
                icons
                value={st.vertical ? 'v' : 'h'}
                onChange={(v) => upd({ vertical: v === 'v' })}
                options={[
                  { value: 'h', icon: LuRows2, title: 'Horizontal' },
                  { value: 'v', icon: LuColumns2, title: 'Vertical' },
                ]}
              />
            </div>
          </div>
          <div className="field">
            <div className="row between">
              <span className="label">Font size</span>
              <button
                className={cx('chip', t.autoFit && 'on')}
                style={{ minHeight: 28, padding: '0 9px', fontSize: 12 }}
                title="Shrink to fit the bubble automatically"
                onClick={() => {
                  historyStep(job, `fit:${t.id}`);
                  for (const x of selected) x.autoFit = !t.autoFit;
                  bumpEditor(store, job);
                }}
              >
                Auto-fit
              </button>
            </div>
            <Slider
              icon={LuCaseSensitive}
              value={size}
              min={4}
              max={Math.max(160, Math.round(size * 1.5))}
              step={0.5}
              unit="px"
              ariaLabel="Font size"
              onChange={(v) => {
                historyStep(job, `size:${t.id}`);
                for (const x of selected) {
                  x.style.size = v;
                  x.autoFit = false;
                  x.userEdited = true;
                }
                bumpEditor(store, job);
              }}
            />
          </div>
          <div className="grid2">
            <div className="field">
              <span className="label">Line spacing</span>
              <Slider icon={LuMoveVertical} value={st.lineSpacing} min={-40} max={100} unit="%" onChange={(v) => upd({ lineSpacing: v })} ariaLabel="Line spacing" />
            </div>
            <div className="field">
              <span className="label">Letter spacing</span>
              <Slider icon={LuMoveHorizontal} value={st.letterSpacing} min={-20} max={60} unit="%" onChange={(v) => upd({ letterSpacing: v })} ariaLabel="Letter spacing" />
            </div>
          </div>
        </div>
      </div>

      <div className="card">
        <div className="h">Appearance</div>
        <div className="stack">
          <div className="grid2-wide">
            <div className="field">
              <span className="label">Colours</span>
              <div className="swatches">
                <Swatch label="Text" value={st.color} onChange={(v) => upd({ color: v })} />
                <Swatch label="Stroke" value={st.strokeColor} onChange={(v) => upd({ strokeColor: v })} />
                <Swatch label="Box" value={st.boxColor} onChange={(v) => upd({ boxColor: v })} />
              </div>
            </div>
            <div className="field">
              <span className="label">Box</span>
              <Segmented
                icons
                value={st.boxMode}
                onChange={(v) => upd({ boxMode: v })}
                options={[
                  { value: 'none', icon: LuCircleDashed, title: 'No box' },
                  { value: 'fill', icon: LuSquare, title: 'Filled box' },
                  { value: 'outline', icon: LuSquareDashed, title: 'Outlined box' },
                ]}
              />
            </div>
          </div>
          <div className="grid2">
            <div className="field">
              <span className="label">Stroke size</span>
              <Slider icon={LuBaseline} value={st.strokeWidth} min={0} max={40} step={0.5} unit="px" onChange={(v) => upd({ strokeWidth: v })} ariaLabel="Stroke size" />
            </div>
            <div className="field">
              <span className="label">Border padding</span>
              <Slider value={st.boxPadding} min={0} max={60} unit="px" onChange={(v) => upd({ boxPadding: v })} ariaLabel="Border padding" />
            </div>
          </div>
          <div className="grid2">
            <div className="field">
              <span className="label">Text opacity</span>
              <Slider icon={LuBlend} value={Math.round(st.opacity * 100)} min={0} max={100} unit="%" onChange={(v) => upd({ opacity: v / 100 })} ariaLabel="Text opacity" />
            </div>
            <div className="field">
              <span className="label">Border radius</span>
              <Slider value={st.boxRadius} min={0} max={50} unit="%" onChange={(v) => upd({ boxRadius: v })} ariaLabel="Border radius" />
            </div>
          </div>
        </div>
      </div>

      <Collapsible title="Advanced effects" open={fx} onToggle={() => setFx(!fx)}>
        <div className="stack">
          <div className="grid2">
            <div className="field">
              <span className="label">Rotation</span>
              <Slider icon={LuRotateCw} value={st.rotation} min={-180} max={180} unit="°" onChange={(v) => upd({ rotation: v })} ariaLabel="Rotation" />
            </div>
            <div className="field">
              <span className="label">Slant</span>
              <Slider value={st.skew} min={-40} max={40} unit="°" onChange={(v) => upd({ skew: v })} ariaLabel="Slant" />
            </div>
          </div>
          <div className="field">
            <span className="label">Arc</span>
            <Slider value={st.arc} min={-100} max={100} onChange={(v) => upd({ arc: v })} ariaLabel="Arc" />
          </div>
          <div className="field">
            <span className="label">Outer stroke</span>
            <div className="row">
              <div className="swatches" style={{ width: 92 }}>
                <Swatch label="Colour" value={st.outerStrokeColor} onChange={(v) => upd({ outerStrokeColor: v })} />
              </div>
              <div style={{ flex: 1 }}>
                <Slider value={st.outerStrokeWidth} min={0} max={40} step={0.5} unit="px" onChange={(v) => upd({ outerStrokeWidth: v })} ariaLabel="Outer stroke" />
              </div>
            </div>
          </div>
          <div className="field">
            <span className="label">Shadow</span>
            <div className="row">
              <div className="swatches" style={{ width: 92 }}>
                <Swatch label="Colour" value={st.shadowColor} onChange={(v) => upd({ shadowColor: v })} />
              </div>
              <div style={{ flex: 1 }} className="stack">
                <Slider value={st.shadowBlur} min={0} max={60} unit="px" onChange={(v) => upd({ shadowBlur: v })} ariaLabel="Shadow blur" />
                <div className="grid2">
                  <Slider value={st.shadowX} min={-30} max={30} onChange={(v) => upd({ shadowX: v })} ariaLabel="Shadow x" format={(v) => `x ${v}`} />
                  <Slider value={st.shadowY} min={-30} max={30} onChange={(v) => upd({ shadowY: v })} ariaLabel="Shadow y" format={(v) => `y ${v}`} />
                </div>
              </div>
            </div>
          </div>
          <div className="field">
            <span className="label">Glow</span>
            <div className="row">
              <div className="swatches" style={{ width: 92 }}>
                <Swatch label="Colour" value={st.glowColor} onChange={(v) => upd({ glowColor: v })} />
              </div>
              <div style={{ flex: 1 }}>
                <Slider icon={LuSun} value={st.glowSize} min={0} max={60} unit="px" onChange={(v) => upd({ glowSize: v })} ariaLabel="Glow size" />
              </div>
            </div>
          </div>
          {!multi ? (
            <button className="btn small" onClick={() => updObj({ hidden: !t.hidden }, 'hidden')}>
              {t.hidden ? <LuEye /> : <LuEyeOff />} {t.hidden ? 'Show this text' : 'Hide this text'}
            </button>
          ) : null}
        </div>
      </Collapsible>

      <div className="section" style={{ marginTop: 16 }}>
        <div className="h">Global editing</div>
        <div className="note" style={{ marginBottom: 8 }}>Copy this text's look to every {t.kind === 'sfx' ? 'sound effect' : 'text'} in:</div>
        <div className="seg">
          <button
            onClick={() => {
              const n = applyStyleTo(ctl, t, 'this', job);
              bumpEditor(store, job);
              ctl.toast('success', `Style applied to ${n} text${n === 1 ? '' : 's'} on this image.`);
            }}
          >
            <LuImage /> <span>This image</span>
          </button>
          <button
            onClick={() => {
              const n = applyStyleTo(ctl, t, 'all', job);
              bumpEditor(store, job);
              ctl.toast('success', `Style applied to ${n} text${n === 1 ? '' : 's'} on all images.`);
            }}
          >
            <LuImages /> <span>All images</span>
          </button>
        </div>
      </div>
    </div>
  );
}

function ImageProps({ job }: { job: PageJob }) {
  const { store } = useApp();
  const sel = useUi((s) => s.editor.selection);
  const im = job.doc?.images.find((i) => sel.includes(i.id));
  return (
    <div className="stack">
      <button className="btn small primary" onClick={() => emitEditor('insert-image')}>
        <LuImagePlus /> Insert image…
      </button>
      <div className="note">You can also paste an image (Ctrl/Cmd+V) while the editor is open.</div>
      {im ? (
        <div className="card">
          <div className="h">Selected image</div>
          <div className="stack">
            <div className="field">
              <span className="label">Opacity</span>
              <Slider value={Math.round(im.opacity * 100)} min={0} max={100} unit="%" onChange={(v) => { historyStep(job, `imo:${im.id}`); im.opacity = v / 100; bumpEditor(store, job); }} />
            </div>
            <div className="field">
              <span className="label">Rotation</span>
              <Slider value={im.rotation} min={-180} max={180} unit="°" onChange={(v) => { historyStep(job, `imr:${im.id}`); im.rotation = v; bumpEditor(store, job); }} />
            </div>
            <button
              className="btn small danger"
              onClick={() => {
                job.pushHistory();
                job.doc!.images = job.doc!.images.filter((x) => x !== im);
                store.set((s) => ({ editor: { ...s.editor, selection: [] } }));
                bumpEditor(store, job);
              }}
            >
              <LuTrash2 /> Remove image
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function FindReplace({ job }: { job: PageJob }) {
  const { ctl, store } = useApp();
  const [o, setO] = useState<FindOptions>({ find: '', replace: '', matchCase: false, wholeWord: false, scope: 'this' });
  const matches = o.find ? findMatches(ctl, job, o) : [];
  return (
    <div className="card find">
      <div className="row between">
        <div className="h" style={{ margin: 0 }}>Find &amp; replace</div>
        <button className="icon-btn" aria-label="Close find and replace" onClick={() => store.set((s) => ({ editor: { ...s.editor, findOpen: false } }))}>
          ×
        </button>
      </div>
      <input className="input" placeholder="Find" value={o.find} onChange={(e: any) => setO({ ...o, find: e.currentTarget.value })} />
      <input className="input" placeholder="Replace with" value={o.replace} onChange={(e: any) => setO({ ...o, replace: e.currentTarget.value })} />
      <div className="chips">
        <button className={cx('chip', o.matchCase && 'on')} onClick={() => setO({ ...o, matchCase: !o.matchCase })}>Match case</button>
        <button className={cx('chip', o.wholeWord && 'on')} onClick={() => setO({ ...o, wholeWord: !o.wholeWord })}>Whole word</button>
        <button className={cx('chip', o.scope === 'all' && 'on')} onClick={() => setO({ ...o, scope: o.scope === 'all' ? 'this' : 'all' })}>All images</button>
      </div>
      <div className="row between">
        <span className="note">{o.find ? `${matches.length} text${matches.length === 1 ? '' : 's'} match` : 'Type something to search'}</span>
        <div className="row">
          <button
            className="btn small"
            disabled={!matches.length}
            onClick={() => {
              const m = matches[0];
              if (m.job !== job) store.set((s) => ({ editor: { ...s.editor, pageId: m.job.id } }));
              store.set((s) => ({ editor: { ...s.editor, selection: [m.text.id], tool: 'text' } }));
              emitEditor('focus-text', m.text.id);
            }}
          >
            Show
          </button>
          <button
            className="btn small primary"
            disabled={!matches.length}
            onClick={() => {
              const n = replaceAll(ctl, job, o);
              bumpEditor(store, job);
              ctl.toast('success', `Replaced ${n} occurrence${n === 1 ? '' : 's'}.`);
            }}
          >
            Replace all
          </button>
        </div>
      </div>
    </div>
  );
}

export function ExportMenu({ trigger }: { trigger: (open: () => void) => any }) {
  const { ctl } = useApp();
  const [open, setOpen] = useState(false);
  const pageId = useUi((s) => s.editor.pageId);
  const job = ctl.jobById(pageId);
  const run = async (scope: 'this' | 'all', fmt: 'txt' | 'json' | 'copy') => {
    setOpen(false);
    const blob = exportTexts(ctl, scope, job, fmt === 'json' ? 'json' : 'txt');
    if (fmt === 'copy') {
      try {
        await navigator.clipboard.writeText(await blob.text());
        ctl.toast('success', 'Texts copied to the clipboard.');
      } catch {
        ctl.toast('error', 'Clipboard access was blocked by the page.');
      }
      return;
    }
    await ctl.platform.download(blob, `mangalens-texts-${ctl.host}.${fmt}`);
  };
  return (
    <div style={{ position: 'relative' }}>
      {trigger(() => setOpen(!open))}
      {open ? (
        <>
          <div style={{ position: 'fixed', inset: 0, zIndex: 49 }} onClick={() => setOpen(false)} />
          <div className="menu" style={{ position: 'absolute', bottom: '110%', left: 0, top: 'auto' }}>
            <button className="menu-item" disabled={!job} onClick={() => run('this', 'txt')}><LuLetterText /> <span className="mi-main">This image (.txt)</span></button>
            <button className="menu-item" onClick={() => run('all', 'txt')}><LuLetterText /> <span className="mi-main">All images (.txt)</span></button>
            <button className="menu-item" onClick={() => run('all', 'json')}><LuLetterText /> <span className="mi-main">All images (.json)</span></button>
            <button className="menu-item" disabled={!job} onClick={() => run('this', 'copy')}><LuLetterText /> <span className="mi-main">Copy this image's texts</span></button>
          </div>
        </>
      ) : null}
    </div>
  );
}
