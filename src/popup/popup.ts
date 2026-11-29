/** Toolbar popup: quick status and switches for the current tab. */
import { normalizeSettings, SETTINGS_KEY } from '../shared/settings';
import { hostOf } from '../shared/util';

const $ = (id: string) => document.getElementById(id)!;

async function activeTab(): Promise<any> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

async function send(tabId: number, msg: unknown): Promise<any> {
  try {
    return await chrome.tabs.sendMessage(tabId, msg);
  } catch {
    return null;
  }
}

async function init() {
  const tab = await activeTab();
  const raw = (await chrome.storage.local.get(SETTINGS_KEY))[SETTINGS_KEY];
  const s = normalizeSettings(raw);
  const host = hostOf(tab?.url || '');
  $('host').textContent = host || 'this page';
  const keyEl = $('key');
  keyEl.textContent = s.apiKey ? 'Gemini key saved' : 'No Gemini key yet';
  keyEl.className = s.apiKey ? 'ok' : 'warn';
  const live = $('live') as HTMLButtonElement;
  const setLiveUi = (on: boolean) => {
    live.classList.toggle('on', on);
    live.setAttribute('aria-checked', String(on));
  };
  const status = tab?.id !== undefined ? await send(tab.id, { type: 'ml.status' }) : null;
  setLiveUi(status ? !!status.live : s.liveSites.includes(host));
  const every = $('everywhere') as HTMLButtonElement;
  const setEvery = (on: boolean) => {
    every.classList.toggle('on', on);
    every.setAttribute('aria-checked', String(on));
  };
  setEvery(s.liveEverywhere);
  every.onclick = async () => {
    const on = !every.classList.contains('on');
    setEvery(on);
    const cur = normalizeSettings((await chrome.storage.local.get(SETTINGS_KEY))[SETTINGS_KEY]);
    await chrome.storage.local.set({ [SETTINGS_KEY]: { ...cur, liveEverywhere: on } });
    if (tab?.id !== undefined) {
      const st = await send(tab.id, { type: 'ml.status' });
      if (st) setLiveUi(!!st.live);
    }
  };
  if (!status) {
    $('status').textContent = 'MangaLens cannot run on this page (browser pages, the web store, or the page needs a reload).';
    for (const id of ['live', 'open', 'translate']) ($(id) as HTMLButtonElement).disabled = true;
  } else {
    $('status').textContent = status.pages ? `${status.done}/${status.pages} images translated${status.busy ? ` · ${status.busy} working` : ''}` : 'No comic images detected yet.';
  }
  live.onclick = async () => {
    const on = !live.classList.contains('on');
    setLiveUi(on);
    if (tab?.id !== undefined) await send(tab.id, { type: 'ml.cmd', cmd: 'toggle-live' });
  };
  $('open').onclick = async () => {
    if (tab?.id !== undefined) await send(tab.id, { type: 'ml.cmd', cmd: 'open-panel' });
    window.close();
  };
  $('translate').onclick = async () => {
    if (tab?.id !== undefined) await send(tab.id, { type: 'ml.cmd', cmd: 'translate-all' });
    window.close();
  };
  $('getkey').onclick = () => chrome.tabs.create({ url: 'https://aistudio.google.com/apikey' });
}

void init();
