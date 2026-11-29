# MangaLens — live manga translator

MangaLens translates manga, manhwa and manhua into English (or 30+ other languages) **on the page, while you read**. Pages are cleaned and re-lettered like a scanlation: speech bubbles are wiped and refilled with fitted comic lettering, text over artwork is inpainted, and sound effects are redrawn by Google's image model. It runs on your own Google Gemini API key.

A small folded page corner sits at the edge of every reader. Tap it to open the panel with every setting, the page editor, and actions like Translate, Inpaint, Colorize and Download.

---

## Install

| Device | Recommended way | File |
| --- | --- | --- |
| Windows / Mac / Linux — Chrome, Edge, Brave, Opera, Vivaldi | Browser extension | `mangalens-chrome-1.3.0.zip` |
| Firefox (desktop) | Browser extension (temporary) or the userscript | `mangalens-firefox-1.3.0.zip` / `mangalens.user.js` |
| Android | Firefox for Android + Violentmonkey or Tampermonkey | `mangalens.user.js` |
| iPhone / iPad | Safari + the free **Userscripts** app | `mangalens.user.js` |

### Chrome, Edge, Brave, Opera, Vivaldi

1. Unzip `mangalens-chrome-1.3.0.zip` into a folder you will keep (the browser loads it from there).
2. Open the extensions page: `chrome://extensions` (Edge: `edge://extensions`, Brave: `brave://extensions`).
3. Turn on **Developer mode**.
4. Click **Load unpacked** and pick the unzipped folder.
5. Pin MangaLens to the toolbar if you like, then open any manga site.

### Firefox (desktop)

Firefox only installs signed add-ons permanently, so there are two options:

- **Userscript (permanent):** install [Violentmonkey](https://addons.mozilla.org/firefox/addon/violentmonkey/) or Tampermonkey. Then either open a web link to `mangalens.user.js` and confirm the install page, or open the manager's dashboard, create a new script, paste the whole file and save.
- **Extension (until Firefox restarts):** open `about:debugging#/runtime/this-firefox`, click **Load Temporary Add-on…**, and pick `manifest.json` inside the unzipped `mangalens-firefox-1.3.0.zip`. If Firefox asks, allow MangaLens to access all websites (Add-ons → MangaLens → Permissions).

### Android

1. Install **Firefox** from the Play Store.
2. In Firefox, open **Menu → Extensions** and add **Violentmonkey** (or **Tampermonkey**).
3. Open a web link to `mangalens.user.js` in Firefox — for example upload the file to a GitHub Gist and open its **Raw** link — and confirm the install page Violentmonkey shows. (Or: Violentmonkey dashboard → **+** → **New**, paste the whole file, save.)

### iPhone and iPad

1. Install **Userscripts** (free, by Justin Wasack) from the App Store and open it once.
2. Go to **Settings → Apps → Safari → Extensions → Userscripts** (older iOS: **Settings → Safari → Extensions**), turn it on and set **All Websites → Allow**.
3. Either save `mangalens.user.js` into the **Userscripts** folder with the Files app (AirDrop it to the phone, then *Save to Files*), or open a web link to the file in Safari — the address must end in `.user.js` — then tap the **Userscripts** button in the address bar and tap **Install**.

[Orion](https://kagi.com/orion/) can also install browser extensions from a file on iPhone and iPad (its extension support is still in beta), so the Chrome or Firefox zip may work there too.

### Updating from an earlier version

- **Chrome, Edge, Brave and other Chromium browsers:** unzip the new version over the folder you loaded before, replacing its files. Then press the reload button (↻) on MangaLens's card on the extensions page and reload open comic tabs. Keeping the same folder keeps your key and settings. A new folder counts as a new extension, so you would have to enter the key again.
- **Userscript (Android, iPhone, iPad, Firefox):** install the new `mangalens.user.js` the same way as before, under the same file name. It replaces the old script and normally keeps your settings; if the key is missing afterwards, paste it again.
- **Firefox temporary add-on:** load the new `manifest.json` again from `about:debugging`.

---

## Set up your Gemini key

1. Go to **[Google AI Studio → API keys](https://aistudio.google.com/apikey)** and create a key.
2. Open any comic page, tap the folded corner, and expand **Bring your own key**.
3. Paste the key and press **Save & check**.

The key is stored only in your browser (extension storage or your userscript manager) and is sent only to Google's Gemini API. Google applies its own rate limits and terms to your key; on the free tier Google may use what you send to improve its products, so check its terms if that matters to you.

---

## Using it

- **Live translation:** turn it on for the current site in the panel (or `Alt+Shift+T`). Pages are translated in reading order, starting with the one on screen, and a couple of screens ahead so they are ready when you get there.
- **Every manga site:** tick *On every manga site I open* (panel or toolbar popup) and MangaLens switches itself on whenever a page looks like a comic reader. You can still switch it off for single sites.
- **Original ↔ translation:** tap the small badge on a page, press `Alt+Shift+O`, or use the toolbar popup.
- **Panel:** `Alt+Shift+M` or tap the folded corner. Drag the corner up or down to move it.
- **Right-click an image** (desktop): translate it, open it in the editor, or show the original.

### Source language (Detect the language)

*Detect the language* is on by default (panel → **Source language**). The first translated page on a site tells MangaLens what language the comic is in. That can be Japanese, Korean, Chinese, Spanish, Indonesian, Thai or any other language Gemini can read. MangaLens then sticks with that language instead of re-checking every page, and still translates the odd line in another language.

- **It switches by itself** only when two or more pages in a row are clearly in another language. That happens when you open a different series on the same site, and a short message tells you.
- **Detect again** (under Source language) forgets the site's language, so the next page decides.
- **Comics already in your reading language** are skipped in live mode, which saves your API quota. A message offers **Translate anyway**, which translates only the foreign text on those pages, such as untranslated sound effects. One page of each new chapter is still read, so MangaLens notices when the site shows a series in another language.
- **Turn detection off** to choose the source languages yourself. Only text in the languages you pick is translated.

### Settings (Settings mode)

Model and reasoning effort, dialogue font with previews, target language, plus *More options* (uppercase lettering, SFX translation, honorifics, translator notes, keep context between pages). **Advanced options** cover SFX handling (hybrid, AI redraw, local, keep), SFX and narration fonts, the image model, reading direction, detection quality, render scale, outlines, output format, speed, and the cache. There is a **custom translation prompt** with presets and a **glossary** for names and terms, the **source language** (detect automatically, or pick languages), and per-site display options.

**AI redraw of sound effects is checked before it touches the page.** The image model sometimes returns a blank patch, wipes artwork, or sends back a slightly zoomed or shifted picture. MangaLens lines zoomed or shifted results up with the page. It refuses results that would erase art and cleans that spot locally instead. It also confirms that the model really drew the English text. If it didn't, MangaLens keeps its own lettering and local cleanup, so nothing half-drawn reaches the page and an effect never just disappears.

**Custom lettering keeps its style** (*Match the original lettering*, on by default in Advanced options). This covers titles, captions, signs and sound effects drawn over the art, whether glowing, coloured, outlined, blurred, brush or serif.

- The original is removed completely, including its glow, blur and soft edges, so no ghost letters or blotches are left behind.
- The translation is lettered in the original's colours, outline, glow and size, in the closest bundled typeface (rounded, condensed, brush, horror, serif and more).
- In Hybrid and AI redraw modes, the image model then re-letters styled titles in their original style. MangaLens checks that the English words really appear before using that version.
- Speech bubbles keep your dialogue font.

**No original text is left under the translation.** Google's model sometimes marks only part of a text block, such as one column of a two-column speech, or the first characters of a sign or caption. MangaLens finds the rest of the letters itself and erases them too:

- the other columns or lines in the same speech bubble;
- the remaining characters along the same line on plain backgrounds;
- in coloured titles, more letters in the same colours.

Artwork, drawings and other bubbles next to the text are left alone. When two translations share one bubble, each gets its own part of it. A big sound effect is lettered a little smaller rather than covering a smaller one next to it.

**Outlined lettering stays readable.** Text drawn over artwork with an edge around it (white letters with a black edge, or the reverse) is lettered the same way. The letters and their edge are never the same colour.

### Editor (Edit mode)

Seven tools: **Restore brush**, **Paint brush**, **Inpaint brush** (local or AI redraw), **Read area** (draw a box around missed text to read, translate and letter it), **Text tools**, **Select** (style many texts at once), and **Images** (insert stickers or credits). Text has typography, appearance (colour, stroke, double stroke, box), advanced effects (shadow, glow, rotation, skew, arc), and global editing across the page. Undo/redo, export texts, find & replace, the *Original* toggle, zoom, and previous/next page are in the top and bottom bars.

### Actions

Target **This image** or **All images**, then **Translate**, **Inpaint** (remove text without translating), **Colorize**, **Download** (one image, or a zip of all), **Cancel**, or **Retry failed**.

---

## Works with every kind of reader

MangaLens finds pages however a site shows them:

- normal `<img>` pages, including `srcset` / `<picture>` and `blob:` images (MangaDex style);
- lazy loading — native `loading="lazy"` and script loaders using `data-src`, `data-url` and similar (it translates those pages *before* the site loads them);
- single-image readers that swap the picture on Next/Previous;
- pages drawn on a `<canvas>` (it notices page flips);
- pages shown as CSS background images;
- readers inside iframes (the browser extension starts inside the frame by itself; the userscript offers to open the embedded reader directly);
- images inside web components (shadow DOM);
- long webtoon strips cut into slices: speech bubbles split across two slices are joined and lettered once;
- strict Content-Security-Policy sites: if a site forbids `blob:` images, translated pages are drawn on overlays instead.

Results are cached, so going back to a page (or re-opening a chapter) shows the translation instantly.

---

## Speed

Most of a page's time is spent waiting for Gemini to read it. MangaLens keeps everything else out of the way:

- **Pages ahead are translated first.** The next couple of screens are translated before you reach them, so they are usually ready when you scroll there.
- **Bubbles appear as they arrive.** Each bubble is lettered as soon as Gemini sends it, and the page is finished the moment the last text block arrives.
- **Setup overlaps the wait.** The page goes to Gemini first, at a size Gemini can fully use. The cleaning engine and fonts get ready while it reads.
- **Slow requests get a backup.** If Google hasn't started answering a page well past the usual time, a second request is sent and whichever answers first wins. This only happens with reasoning at its default, *none*, and never while you are rate-limited.
- **Other sites stay untouched.** On pages without comics MangaLens only watches for comic pages. Its cleaning engine starts when a comic page is about to be translated, so ordinary browsing costs no extra memory or battery.

- **Fast mode** (More options) uses a lighter model and asks for shorter answers, so pages finish sooner. Very small text may be read a little less accurately.
- **Translate the whole chapter ahead** (Advanced options) keeps going down the chapter in the background, so every page is ready when you reach it. It uses your key for pages you may not read.
- **Rate limits are handled quietly.** When Google says the key is sending too fast, MangaLens sends fewer pages at once and waits as long as Google asks, then speeds back up. Pages finish instead of failing.

For the fastest results:

- Turn on **Fast mode**.

- Keep **Reasoning** at its default, *none*.
- Use a Flash model.
- On slow mobile data, set **Text detection** to *Fast* (Advanced options).
- To translate more pages at once, raise **Parallel pages** (Advanced options). Free-tier keys hit Google's rate limit sooner.

---

## Privacy

- Your key and settings never leave your device except to call Google's API.
- Page images are sent to Google's Gemini API for reading, translation and redrawing. Nothing is sent anywhere else.
- Translations are cached in your browser (IndexedDB). *Clear cache* in Advanced options removes them.

---

## Troubleshooting

- **The corner tab doesn't appear:** the page may not look like a reader yet. Open the toolbar popup → **Open panel** (or press `Alt+Shift+M`), or set *Show the corner tab* to *Everywhere* under **Site & display**.
- **"Add your Gemini API key":** see *Set up your Gemini key* above; **Save & check** reports invalid keys and quota problems.
- **Nothing happens on a page:** reload it once after installing or updating the extension.
- **Protected canvas readers:** the extension can still translate pages that are fully visible on screen (it takes a screenshot of the page area); the userscript cannot.
- **An error on `chrome://extensions` about creating a worker and a Content Security Policy:** some sites forbid the background helpers (web workers) MangaLens cleans pages with. Version 1.2.0 started them on every site, so pages like Google AI Studio reported this; since 1.2.1 they only start on comic pages being translated. On a comic site that forbids them, MangaLens cleans on the page itself instead and remembers the site, so Chrome reports the refusal at most once a month for that site. Translation works either way. Press **Clear all** on the Errors page to remove old entries.

---

## Building from source

Requirements: Node 20+.

```sh
npm install
npm run build        # dist/chrome, dist/firefox, dist/userscript and the zips
npm run typecheck
```

The bundled fonts were subset from the Google Fonts repository with `tools/build_fonts.py` (needs Python 3 and fontTools); their licenses are in `static/fonts/licenses`.

MangaLens is released under the MIT license (see `LICENSE.txt`); bundled fonts and libraries keep their own licenses (see `THIRD_PARTY_NOTICES.txt`).
