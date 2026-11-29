import { useEffect, useRef, useState } from 'react';
import {
  LuBrain,
  LuCaseUpper,
  LuChevronRight,
  LuEye,
  LuEyeOff,
  LuGlobe,
  LuKeyRound,
  LuLanguages,
  LuLightbulb,
  LuMessageCircle,
  LuPlus,
  LuRefreshCw,
  LuSparkles,
  LuStickyNote,
  LuTrash2,
  LuType,
  LuUpload,
  LuUserRound, LuZap } from 'react-icons/lu';
import { FONTS, fontById } from '../../shared/fonts';
import { SOURCE_LANGUAGES, sourceLangName, TARGET_LANGUAGES } from '../../shared/languages';
import type { Settings } from '../../shared/settings';
import { arrayBufferToBase64, formatTokens, uid } from '../../shared/util';
import { useApp, useUi } from './App';
import { Chip, Collapsible, cx, Segmented, Select, Slider, ToggleRow, type SelectOption } from './controls';

const PROMPT_PRESETS: { label: string; text: string }[] = [
  { label: 'Natural', text: 'Prefer natural, flowing English over literal phrasing. Keep jokes and tone intact.' },
  { label: 'Faithful', text: 'Stay close to the original meaning and sentence structure; do not embellish.' },
  { label: 'Casual', text: 'Use casual, modern slang where it fits the characters.' },
  { label: 'Formal / historical', text: 'Use a slightly formal register suited to historical or fantasy settings; avoid modern slang.' },
];

export function SettingsView() {
  const { ctl, store } = useApp();
  const s = useUi((st) => st.settings);
  const section = useUi((st) => st.section);
  const keyState = useUi((st) => st.keyState);
  const models = useUi((st) => st.models);
  const modelsState = useUi((st) => st.modelsState);
  const resolved = useUi((st) => st.resolved);
  const detected = useUi((st) => st.detectedLang);
  const host = useUi((st) => st.host);
  const [advanced, setAdvanced] = useState(false);
  const set = (patch: Partial<Settings>) => void ctl.updateSettings(patch);
  const toggleSection = (id: string) => store.set((st) => ({ section: st.section === id ? null : id }));
  const keyRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (section === 'key') keyRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [section]);

  const textModels: SelectOption[] = [
    { value: '', label: resolved?.text ? `Auto · ${pretty(resolved.text)}` : 'Auto (newest Flash)', sub: 'Picks the fastest current model for your key' },
    ...models
      .filter((m) => m.kind === 'text')
      .sort((a, b) => b.id.localeCompare(a.id, undefined, { numeric: true }))
      .map((m) => ({ value: m.id, label: m.label || pretty(m.id), sub: m.id })),
  ];
  if (s.model && !textModels.some((o) => o.value === s.model)) textModels.push({ value: s.model, label: pretty(s.model), sub: s.model });
  const imageModels: SelectOption[] = [
    { value: '', label: resolved?.image ? `Auto · ${pretty(resolved.image)}` : 'Auto (newest Flash Image)' },
    ...models.filter((m) => m.kind === 'image').map((m) => ({ value: m.id, label: m.label || pretty(m.id), sub: m.id })),
  ];
  if (s.imageModel && !imageModels.some((o) => o.value === s.imageModel)) imageModels.push({ value: s.imageModel, label: pretty(s.imageModel), sub: s.imageModel });

  const fontOptions: SelectOption[] = [
    ...FONTS.filter((f) => f.category === 'dialogue').map((f) => ({ value: f.id, label: f.label, sub: f.note, group: 'Lettering', style: { fontFamily: `"${f.family}", sans-serif`, fontWeight: f.baseWeight } })),
    ...s.customFonts.map((c) => ({ value: c.id, label: c.label, group: 'Your fonts', style: { fontFamily: `"${c.family}", sans-serif` } })),
    ...FONTS.filter((f) => f.category === 'sfx').map((f) => ({ value: f.id, label: f.label, group: 'Display / SFX', style: { fontFamily: `"${f.family}", sans-serif` } })),
  ];
  const sfxFontOptions: SelectOption[] = [
    ...FONTS.filter((f) => f.category === 'sfx').map((f) => ({ value: f.id, label: f.label, style: { fontFamily: `"${f.family}", sans-serif` } })),
    ...s.customFonts.map((c) => ({ value: c.id, label: c.label, group: 'Your fonts', style: { fontFamily: `"${c.family}", sans-serif` } })),
  ];
  const preloadFonts = () => {
    for (const f of FONTS) void ctl.fonts.ensure(f.id, false, false);
    for (const c of s.customFonts) void ctl.fonts.ensure(c.id, false, false);
  };

  return (
    <div>
      {keyState === 'missing' || keyState === 'invalid' ? (
        <div className={cx('callout', keyState === 'invalid' && 'err')}>
          <b>{keyState === 'missing' ? 'Add your Gemini API key' : 'Your Gemini API key was rejected'}</b>
          <div className="note">
            MangaLens runs on your own Google Gemini key — free to create, and you only pay Google for what you use.{' '}
            <a href="#" onClick={(e: Event) => { e.preventDefault(); store.set({ section: 'key' }); }}>
              Open key settings
            </a>
          </div>
        </div>
      ) : null}

      <div className="section">
        <div className="h">Translation settings</div>
        <div className="stack">
          <div className="grid2-wide">
            <div className="field">
              <span className="label">Model</span>
              <Select
                icon={LuSparkles}
                value={s.model}
                options={textModels}
                onChange={(v) => set({ model: v })}
                display={s.model ? pretty(s.model) : resolved?.text ? pretty(resolved.text) : 'Auto'}
                onOpen={() => {
                  if (modelsState === 'idle' || modelsState === 'error') void ctl.loadModels();
                }}
                ariaLabel="Model"
                footer={
                  <button className="menu-item" onClick={() => void ctl.loadModels(true)}>
                    <span className="mi-main">{modelsState === 'loading' ? 'Loading models…' : 'Refresh model list'}</span>
                    <LuRefreshCw className="check" />
                  </button>
                }
              />
            </div>
            <div className="field">
              <span className="label">Reasoning effort</span>
              <Select
                icon={LuLightbulb}
                value={s.reasoning}
                ariaLabel="Reasoning effort"
                onChange={(v) => set({ reasoning: v as Settings['reasoning'] })}
                options={[
                  { value: 'none', label: 'None', sub: 'Fastest — best for live reading' },
                  { value: 'low', label: 'Low' },
                  { value: 'medium', label: 'Medium' },
                  { value: 'high', label: 'High', sub: 'Slowest, for tricky wordplay' },
                ]}
              />
            </div>
          </div>
          <div className="grid2">
            <div className="field">
              <span className="label">Font</span>
              <Select icon={LuType} value={s.font} options={fontOptions} onChange={(v) => set({ font: v })} display={fontById(s.font, s.customFonts).label} onOpen={preloadFonts} ariaLabel="Font" />
            </div>
            <div className="field">
              <span className="label">Target language</span>
              <Select
                icon={LuGlobe}
                value={s.targetLang}
                searchable
                ariaLabel="Target language"
                options={TARGET_LANGUAGES.map((l) => ({ value: l.code, label: l.name, sub: l.native !== l.name ? l.native : undefined }))}
                onChange={(v) => set({ targetLang: v })}
              />
            </div>
          </div>
          <div className="field">
            <span className="label">Source language</span>
            <Select
              icon={LuLanguages}
              value={s.detectLanguage ? 'auto' : s.sourceLangs.length === 1 ? s.sourceLangs[0] : 'multi'}
              searchable
              ariaLabel="Source language"
              display={s.detectLanguage ? (detected ? `Detect · ${sourceLangName(detected)}` : 'Detect automatically') : s.sourceLangs.length === 1 ? sourceLangName(s.sourceLangs[0]) : `${s.sourceLangs.length} languages`}
              options={[
                { value: 'auto', label: 'Detect automatically', sub: detected ? `Found ${sourceLangName(detected)} on ${host}` : 'Reads the first page, then sticks with that language' },
                ...(s.detectLanguage || s.sourceLangs.length === 1 ? [] : [{ value: 'multi', label: `${s.sourceLangs.length} languages`, sub: s.sourceLangs.map(sourceLangName).join(', ') }]),
                ...SOURCE_LANGUAGES.map((l) => ({ value: l.code, label: l.name, sub: l.native !== l.name ? l.native : undefined })),
              ]}
              onChange={(v) => {
                if (v === 'auto') set({ detectLanguage: true });
                else if (v !== 'multi') set({ detectLanguage: false, sourceLangs: [v] });
              }}
            />
            {s.detectLanguage && detected ? (
              <div className="note" style={{ marginTop: 6 }}>
                Translating from {sourceLangName(detected)} on {host}.{' '}
                <button className="link" onClick={() => void ctl.redetectLanguage()}>
                  Detect again
                </button>
              </div>
            ) : null}
          </div>
          <div className="field">
            <span className="label">More options</span>
            <div className="chips">
              <Chip on={s.translateSfx} onClick={() => set({ translateSfx: !s.translateSfx })} icon={LuMessageCircle} label="Translate SFX" />
              <Chip on={s.uppercase} onClick={() => set({ uppercase: !s.uppercase })} icon={LuCaseUpper} label="All caps" />
              <Chip on={s.honorifics === 'keep'} onClick={() => set({ honorifics: s.honorifics === 'keep' ? 'localize' : 'keep' })} icon={LuUserRound} label="Keep honorifics" />
              <Chip on={s.translatorNotes} onClick={() => set({ translatorNotes: !s.translatorNotes })} icon={LuStickyNote} label="TL notes" />
              <Chip on={s.speed === 'fast'} onClick={() => set({ speed: s.speed === 'fast' ? 'balanced' : 'fast' })} icon={LuZap} label="Fast mode" />
            </div>
            {s.speed === 'fast' ? <div className="note">Fast mode: a lighter model and shorter answers, so pages finish sooner. Very small text may be read a little less accurately.</div> : null}
          </div>
          <button className={cx('link-row', advanced && 'open')} onClick={() => setAdvanced(!advanced)} aria-expanded={advanced}>
            Advanced options <LuChevronRight />
          </button>
          {advanced ? <Advanced /> : null}
        </div>
      </div>

      <div style={{ marginTop: 6 }}>
        <Collapsible title="Custom translation prompt" sub={s.customPrompt ? 'on' : ''} open={section === 'prompt'} onToggle={() => toggleSection('prompt')}>
          <div className="stack">
            <textarea
              className="textarea"
              placeholder="Extra instructions for the translator, e.g. “The captain speaks formally; keep the name ‘Kaito’ as is.”"
              value={s.customPrompt}
              onChange={(e: any) => set({ customPrompt: e.currentTarget.value })}
            />
            <div className="chips">
              {PROMPT_PRESETS.map((p) => (
                <Chip key={p.label} on={s.customPrompt.includes(p.text)} label={p.label} onClick={() => set({ customPrompt: s.customPrompt.includes(p.text) ? s.customPrompt.replace(p.text, '').trim() : `${s.customPrompt}\n${p.text}`.trim() })} />
              ))}
            </div>
            <Glossary />
          </div>
        </Collapsible>
        <div ref={keyRef}>
          <Collapsible title="Bring your own key" sub={keyState === 'ok' ? 'connected' : keyState === 'invalid' ? 'invalid' : s.apiKey ? '' : 'required'} open={section === 'key'} onToggle={() => toggleSection('key')}>
            <KeySection />
          </Collapsible>
        </div>
        <Collapsible title="Source language" sub={s.detectLanguage ? (detected ? `auto · ${sourceLangName(detected)}` : 'auto') : s.sourceLangs.length ? s.sourceLangs.join(', ') : 'any'} open={section === 'langs'} onToggle={() => toggleSection('langs')}>
          <ToggleRow
            title="Detect the language"
            desc="Reads the first page to find the comic's language, then sticks with it on this site. Anything not already in your target language gets translated."
            on={s.detectLanguage}
            onChange={(v) => set({ detectLanguage: v })}
          />
          {s.detectLanguage ? (
            <div className="row between" style={{ marginTop: 6 }}>
              <span className="note">{detected ? `Detected on ${host}: ${sourceLangName(detected)}` : `Not detected on ${host} yet — the next translated page decides.`}</span>
              {detected ? (
                <button className="btn small" onClick={() => void ctl.redetectLanguage()}>
                  <LuRefreshCw /> Detect again
                </button>
              ) : null}
            </div>
          ) : (
            <>
              <div className="note" style={{ margin: '6px 0 10px' }}>
                Only text written in these languages is translated. Text already in your target language is always left alone.
              </div>
              <div className="chips">
                {SOURCE_LANGUAGES.map((l) => {
                  const on = s.sourceLangs.includes(l.code);
                  return <Chip key={l.code} on={on} label={l.name} onClick={() => set({ sourceLangs: on ? s.sourceLangs.filter((c) => c !== l.code) : [...s.sourceLangs, l.code] })} />;
                })}
              </div>
            </>
          )}
        </Collapsible>
        <Collapsible title="Site & display" open={section === 'site'} onToggle={() => toggleSection('site')}>
          <SiteSection />
        </Collapsible>
        <Collapsible title="Fonts" sub={s.customFonts.length ? `${s.customFonts.length} uploaded` : ''} open={section === 'fonts'} onToggle={() => toggleSection('fonts')}>
          <FontsSection />
        </Collapsible>
      </div>
    </div>
  );
}

function pretty(id: string) {
  return id
    .replace(/^models\//, '')
    .replace(/^gemini-/i, 'Gemini ')
    .replace(/-preview/i, ' Preview')
    .replace(/-lite/i, ' Lite')
    .replace(/-flash/i, ' Flash')
    .replace(/-pro/i, ' Pro')
    .replace(/-image/i, ' Image')
    .replace(/-/g, ' ');
}

function Advanced() {
  const { ctl } = useApp();
  const s = useUi((st) => st.settings);
  const models = useUi((st) => st.models);
  const resolved = useUi((st) => st.resolved);
  const set = (patch: Partial<Settings>) => void ctl.updateSettings(patch);
  const imageModels: SelectOption[] = [
    { value: '', label: resolved?.image ? `Auto · ${pretty(resolved.image)}` : 'Auto (newest Flash Image)' },
    ...models.filter((m) => m.kind === 'image').map((m) => ({ value: m.id, label: m.label || pretty(m.id), sub: m.id })),
  ];
  const sfxFonts: SelectOption[] = [
    ...FONTS.filter((f) => f.category === 'sfx').map((f) => ({ value: f.id, label: f.label, style: { fontFamily: `"${f.family}", sans-serif` } })),
    ...s.customFonts.map((c) => ({ value: c.id, label: c.label, style: { fontFamily: `"${c.family}", sans-serif` } })),
  ];
  const narrationFonts: SelectOption[] = [{ value: '', label: 'Same as dialogue' }, ...FONTS.filter((f) => f.category === 'dialogue').map((f) => ({ value: f.id, label: f.label, style: { fontFamily: `"${f.family}", sans-serif` } }))];
  return (
    <div className="stack" style={{ gap: 14, paddingTop: 4 }}>
      <div className="field">
        <span className="label">Sound effects & text on art</span>
        <Segmented
          small
          value={s.sfxMode}
          onChange={(v) => set({ sfxMode: v })}
          options={[
            { value: 'hybrid', label: 'Hybrid', title: 'Fast local cleanup first, then the image model repaints big SFX' },
            { value: 'ai', label: 'AI redraw', title: 'Image model repaints all text over art' },
            { value: 'local', label: 'Local', title: 'No image model; free' },
            { value: 'keep', label: 'Keep + note', title: 'Leave the original SFX and add a small translation' },
          ]}
        />
        <span className="note">
          {s.sfxMode === 'hybrid'
            ? 'Pages appear fast with local cleanup; the image model then repaints the art under large sound effects and re-letters styled titles in their original style.'
            : s.sfxMode === 'ai'
              ? 'Every piece of text drawn over artwork is repainted by the image model, and styled titles are re-lettered in their original style. Best look, more cost.'
              : s.sfxMode === 'local'
                ? 'Everything runs in your browser. Busy art under SFX may look smudged.'
                : 'Original sound effects stay; a small translated note is placed next to each.'}
        </span>
      </div>
      <ToggleRow
        title="Match the original lettering"
        desc="Text drawn over art keeps the original's colours, outline, glow, size and kind of typeface"
        on={s.matchStyle}
        onChange={(v) => set({ matchStyle: v })}
      />
      <div className="grid2">
        <div className="field">
          <span className="label">SFX lettering</span>
          <Segmented small value={s.sfxLettering} onChange={(v) => set({ sfxLettering: v })} options={[{ value: 'font', label: 'Font' }, { value: 'ai', label: 'AI drawn' }]} />
        </div>
        <div className="field">
          <span className="label">SFX font</span>
          <Select value={s.sfxFont} options={sfxFonts} onChange={(v) => set({ sfxFont: v })} display={fontById(s.sfxFont, s.customFonts).label} ariaLabel="SFX font" />
        </div>
      </div>
      <div className="grid2">
        <div className="field">
          <span className="label">Narration font</span>
          <Select value={s.narrationFont} options={narrationFonts} onChange={(v) => set({ narrationFont: v })} display={s.narrationFont ? fontById(s.narrationFont).label : 'Same as dialogue'} ariaLabel="Narration font" />
        </div>
        <div className="field">
          <span className="label">Image model</span>
          <Select icon={LuBrain} value={s.imageModel} options={imageModels} onChange={(v) => set({ imageModel: v })} display={s.imageModel ? pretty(s.imageModel) : 'Auto'} ariaLabel="Image model" />
        </div>
      </div>
      <div className="field">
        <span className="label">Reading direction</span>
        <Segmented
          small
          value={s.readingDirection}
          onChange={(v) => set({ readingDirection: v })}
          options={[
            { value: 'auto', label: 'Auto' },
            { value: 'rtl', label: 'Manga (R→L)' },
            { value: 'ltr', label: 'L→R' },
            { value: 'webtoon', label: 'Webtoon' },
          ]}
        />
      </div>
      <div className="grid2">
        <div className="field">
          <span className="label">Text detection</span>
          <Segmented small value={s.detectQuality} onChange={(v) => set({ detectQuality: v })} options={[{ value: 'standard', label: 'Fast' }, { value: 'high', label: 'High' }, { value: 'ultra', label: 'Ultra' }]} />
        </div>
        <div className="field">
          <span className="label">Render sharpness</span>
          <Segmented small value={s.renderScale} onChange={(v) => set({ renderScale: v })} options={[{ value: 'auto', label: 'Auto' }, { value: '1', label: '1×' }, { value: '2', label: '2×' }]} />
        </div>
      </div>
      <div className="grid2">
        <div className="field">
          <span className="label">Outline on art</span>
          <Segmented small value={s.textOutline} onChange={(v) => set({ textOutline: v })} options={[{ value: 'auto', label: 'Auto' }, { value: 'always', label: 'Always' }, { value: 'never', label: 'Never' }]} />
        </div>
        <div className="field">
          <span className="label">Image format</span>
          <Segmented small value={s.outputFormat} onChange={(v) => set({ outputFormat: v })} options={[{ value: 'auto', label: 'Auto' }, { value: 'jpeg', label: 'JPG' }, { value: 'png', label: 'PNG' }]} />
        </div>
      </div>
      <div className="field">
        <span className="label">Parallel pages ({s.concurrency})</span>
        <Slider value={s.concurrency} min={1} max={6} step={1} onChange={(v) => set({ concurrency: v })} format={(v) => `${v}`} ariaLabel="Parallel pages" />
      </div>
      <div className="field">
        <span className="label">Read ahead ({s.prefetchScreens} screens)</span>
        <Slider value={s.prefetchScreens} min={0} max={6} step={1} onChange={(v) => set({ prefetchScreens: v })} format={(v) => `${v}`} ariaLabel="Read ahead" />
      </div>
      <div>
        <ToggleRow title="Translate the whole chapter ahead" desc="Keeps going down the chapter in the background so every page is ready when you get there. Uses your key for pages you may not read." on={s.prefetchAll} onChange={(v) => set({ prefetchAll: v })} />
      </div>
      <div className="field">
        <span className="label">Ignore images smaller than</span>
        <Slider value={s.minImageSize} min={100} max={800} step={10} unit="px" onChange={(v) => set({ minImageSize: v })} ariaLabel="Minimum image size" />
      </div>
      <div>
        <ToggleRow title="Remember the story" desc="Feeds recent lines and names into the next page for consistent translations" on={s.keepContext} onChange={(v) => set({ keepContext: v })} />
        {s.keepContext ? (
          <button className="btn small ghost" onClick={() => { ctl.memory.reset(); ctl.toast('info', 'Story context cleared.'); }}>
            Reset story context
          </button>
        ) : null}
        <ToggleRow title="Join webtoon slices" desc="Treat stacked images as one strip so split bubbles read correctly" on={s.stitchWebtoons} onChange={(v) => set({ stitchWebtoons: v })} />
        <ToggleRow title="Colorize automatically" desc="Uses the image model on every translated page" on={s.autoColorize} onChange={(v) => set({ autoColorize: v })} />
        <ToggleRow title="Status badges" desc="Small progress pills on each image" on={s.showBadges} onChange={(v) => set({ showBadges: v })} />
        <ToggleRow title="Cache translations" desc="Reopening a chapter is instant and free" on={s.cacheResults} onChange={(v) => set({ cacheResults: v })} />
        <button
          className="btn small ghost"
          onClick={async () => {
            await ctl.platform.bridge.call('cache.clear', {});
            ctl.toast('success', 'Translation cache cleared.');
          }}
        >
          Clear cache
        </button>
      </div>
    </div>
  );
}

function Glossary() {
  const { ctl } = useApp();
  const s = useUi((st) => st.settings);
  const [src, setSrc] = useState('');
  const [tr, setTr] = useState('');
  const learned = ctl.memory.learnedNames();
  const add = () => {
    if (!src.trim() || !tr.trim()) return;
    void ctl.updateSettings({ glossary: [...s.glossary.filter((g) => g.src !== src.trim()), { src: src.trim(), tr: tr.trim() }] });
    setSrc('');
    setTr('');
  };
  return (
    <div className="stack" style={{ gap: 8 }}>
      <span className="label">Glossary (names & terms)</span>
      {s.glossary.map((g) => (
        <div key={g.src} className="row">
          <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {g.src} → <b>{g.tr}</b>
          </span>
          <button className="icon-btn" aria-label={`Remove ${g.src}`} onClick={() => void ctl.updateSettings({ glossary: s.glossary.filter((x) => x !== g) })}>
            <LuTrash2 />
          </button>
        </div>
      ))}
      <div className="row">
        <input className="input" placeholder="Original" value={src} onChange={(e: any) => setSrc(e.currentTarget.value)} />
        <input className="input" placeholder="Translation" value={tr} onChange={(e: any) => setTr(e.currentTarget.value)} onKeyDown={(e: any) => e.key === 'Enter' && add()} />
        <button className="icon-btn" aria-label="Add to glossary" onClick={add}>
          <LuPlus />
        </button>
      </div>
      {learned.length ? (
        <div className="note">
          Learned this session: {learned.slice(-8).map((n) => `${n.src} → ${n.tr}`).join(', ')}
        </div>
      ) : null}
    </div>
  );
}

function KeySection() {
  const { ctl } = useApp();
  const s = useUi((st) => st.settings);
  const usage = useUi((st) => st.usage);
  const keyState = useUi((st) => st.keyState);
  const [show, setShow] = useState(false);
  const [draft, setDraft] = useState(s.apiKey);
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [base, setBase] = useState(s.apiBase);
  useEffect(() => setDraft(s.apiKey), [s.apiKey]);
  const save = async () => {
    await ctl.updateSettings({ apiKey: draft.trim(), apiBase: base.trim() || 'https://generativelanguage.googleapis.com' });
    setTesting(true);
    setResult(null);
    try {
      setResult(await ctl.testKey());
    } catch (e) {
      setResult({ ok: false, message: (e as Error).message });
    } finally {
      setTesting(false);
    }
  };
  return (
    <div className="stack">
      <div className="field">
        <span className="label">Gemini API key</span>
        <div className="row">
          <input
            className="input mono"
            type={show ? 'text' : 'password'}
            autoComplete="off"
            spellCheck={false}
            placeholder="AIza…"
            value={draft}
            onChange={(e: any) => setDraft(e.currentTarget.value)}
            onKeyDown={(e: any) => e.key === 'Enter' && save()}
          />
          <button className="icon-btn" aria-label={show ? 'Hide key' : 'Show key'} onClick={() => setShow(!show)}>
            {show ? <LuEyeOff /> : <LuEye />}
          </button>
        </div>
        <span className="note">
          Get a free key at <a href="https://aistudio.google.com/apikey" target="_blank" rel="noreferrer">aistudio.google.com/apikey</a>. It is stored only in this browser and sent only to Google.
        </span>
      </div>
      <div className="row">
        <button className="btn small primary" disabled={testing || !draft.trim()} onClick={save}>
          <LuKeyRound /> {testing ? 'Checking…' : draft.trim() === s.apiKey && keyState === 'ok' ? 'Re-check key' : 'Save & check key'}
        </button>
        {s.apiKey ? (
          <button className="btn small ghost" onClick={() => { setDraft(''); void ctl.updateSettings({ apiKey: '' }); setResult(null); }}>
            Remove
          </button>
        ) : null}
      </div>
      {result ? <div className={cx('callout', !result.ok && 'err')} style={{ margin: 0 }}>{result.message}</div> : null}
      <div className="field">
        <span className="label">API endpoint</span>
        <input className="input mono" value={base} onChange={(e: any) => setBase(e.currentTarget.value)} onBlur={() => void ctl.updateSettings({ apiBase: base.trim() || 'https://generativelanguage.googleapis.com' })} />
        <span className="note">Leave as is unless you use a proxy that speaks the Gemini API.</span>
      </div>
      {usage ? (
        <div className="field">
          <span className="label">Today</span>
          <div className="usage">
            <div>
              <b>{usage.pages}</b>
              <span>pages</span>
            </div>
            <div>
              <b>{usage.textCalls + usage.imageCalls}</b>
              <span>API calls</span>
            </div>
            <div>
              <b>{formatTokens(usage.prompt + usage.output + usage.thoughts)}</b>
              <span>tokens</span>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function SiteSection() {
  const { ctl } = useApp();
  const s = useUi((st) => st.settings);
  const host = useUi((st) => st.host);
  const hidden = s.hiddenSites.includes(host);
  const set = (patch: Partial<Settings>) => void ctl.updateSettings(patch);
  return (
    <div className="stack" style={{ gap: 14 }}>
      <div className="field">
        <span className="label">Show the corner tab</span>
        <Segmented small value={s.showTab} onChange={(v) => set({ showTab: v })} options={[{ value: 'auto', label: 'On comic pages' }, { value: 'always', label: 'Everywhere' }, { value: 'enabled', label: 'Live sites only' }]} />
      </div>
      <div className="grid2">
        <div className="field">
          <span className="label">Tab side</span>
          <Segmented small value={s.tabSide} onChange={(v) => set({ tabSide: v })} options={[{ value: 'left', label: 'Left' }, { value: 'right', label: 'Right' }]} />
        </div>
        <div className="field">
          <span className="label">Theme</span>
          <Segmented small value={s.theme} onChange={(v) => set({ theme: v })} options={[{ value: 'dark', label: 'Dark' }, { value: 'light', label: 'Light' }]} />
        </div>
      </div>
      <ToggleRow title={`Hide on ${host}`} desc="The panel stays reachable from the toolbar button or Alt+Shift+M" on={hidden} onChange={(v) => set({ hiddenSites: v ? [...s.hiddenSites, host] : s.hiddenSites.filter((h) => h !== host) })} />
      {s.liveSites.length ? (
        <div className="field">
          <span className="label">Live translation is on for</span>
          <div className="chips">
            {s.liveSites.map((h) => (
              <Chip key={h} on label={h} title="Click to turn off" onClick={() => set({ liveSites: s.liveSites.filter((x) => x !== h) })} />
            ))}
          </div>
        </div>
      ) : null}
      <div className="note">
        Shortcuts: <span className="kbd">Alt</span>+<span className="kbd">Shift</span>+<span className="kbd">M</span> panel · <span className="kbd">Alt</span>+<span className="kbd">Shift</span>+<span className="kbd">T</span> live on/off ·{' '}
        <span className="kbd">Alt</span>+<span className="kbd">Shift</span>+<span className="kbd">O</span> original
      </div>
    </div>
  );
}

function FontsSection() {
  const { ctl } = useApp();
  const s = useUi((st) => st.settings);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const onFile = async (f: File | undefined) => {
    if (!f) return;
    if (f.size > 8 * 1024 * 1024) {
      ctl.toast('error', 'Font files must be under 8 MB.');
      return;
    }
    const id = uid('font');
    const label = f.name.replace(/\.(ttf|otf|woff2?|ttc)$/i, '');
    const family = `ML Custom ${id}`;
    const dataKey = `ml.font.${id}`;
    const buf = await f.arrayBuffer();
    try {
      const face = new FontFace(family, buf);
      await face.load();
      document.fonts.add(face);
    } catch {
      ctl.toast('error', 'That file is not a font the browser can read.');
      return;
    }
    await ctl.platform.storage.set(dataKey, arrayBufferToBase64(buf));
    await ctl.updateSettings({ customFonts: [...s.customFonts, { id, label, family, dataKey }] });
    ctl.toast('success', `Added font “${label}”. Pick it in the Font menu.`);
  };
  return (
    <div className="stack">
      <div className="note">
        Own a lettering font such as Wild Words or Anime Ace? Add it here and it appears in every font menu. Fonts stay in this browser.
      </div>
      {s.customFonts.map((c) => (
        <div className="row" key={c.id}>
          <span style={{ flex: 1, fontFamily: `"${c.family}", sans-serif`, fontSize: 18 }}>{c.label}</span>
          <button
            className="icon-btn"
            aria-label={`Remove ${c.label}`}
            onClick={async () => {
              await ctl.platform.storage.set(c.dataKey, null);
              await ctl.updateSettings({ customFonts: s.customFonts.filter((x) => x.id !== c.id), font: s.font === c.id ? 'comicneue' : s.font });
            }}
          >
            <LuTrash2 />
          </button>
        </div>
      ))}
      <input ref={fileRef} type="file" accept=".ttf,.otf,.woff,.woff2,font/*" style={{ display: 'none' }} onChange={(e: any) => onFile(e.currentTarget.files?.[0])} />
      <button className="btn small" onClick={() => fileRef.current?.click()}>
        <LuUpload /> Add a font file
      </button>
      <div className="note">Bundled fonts are open-licensed (SIL OFL / Apache 2.0) from Google Fonts.</div>
    </div>
  );
}
