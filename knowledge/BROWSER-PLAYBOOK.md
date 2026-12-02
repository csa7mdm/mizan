# Browser Automation & Interaction Playbook

Curated approaches for web research, UI testing, and browser automation — optimized for **minimum tokens without sacrificing quality**.

## 1. Choose the Right Tool (Token Cost Ladder)
- **Static docs, API references, general facts:** Use `search_web` or `curl` directly (~10x cheaper than launching a browser).
- **JS-rendered pages, authenticated web apps, visual QA, multi-step forms:** Delegate to the **Browser Subagent** on `flash` model (keep lead agent free for decisions).
- **Accessibility, Core Web Vitals (LCP), cookies/401/403, network/memory leaks:** Use Chrome DevTools MCP (`chrome-devtools`, `a11y-debugging`, `cookie-debugging`, `debug-optimize-lcp`, `memory-leak-debugging`).
- **Bulk repetitive UI work (50–200 items):** Execute in batches/scripts inside the browser subagent instead of 100 individual click turns.

## 2. Token-Optimal Browser Discipline
- **Page text & DOM first; screenshots ONLY for visual verification** (CSS alignment, BiDi/RTL layout, charts, final visual QA). Never poll with screenshots in a loop.
- **Verify against host facts:** Never trust unverified subagent claims; confirm URLs/outcomes against host facts or direct DOM state.
- **Never bypass CAPTCHAs / anti-bot gates:** Pause and let the user solve them directly in the visible browser pane.

## 3. Battle-Tested Lessons (Windows 11 / Arabic / Web Editors)
- **Medium image upload:** Patch `HTMLInputElement.prototype.click` to keep file input in DOM, upload from staged scratch copy.
- **Medium rich HTML paste:** Check converted HTML for stray `<em>` from `*` in code blocks; merge split code blocks cleanly.
- **Arabic + English BiDi in web UIs:** Always apply `unicode-bidi: plaintext` and wrap mixed dynamic values in `<bdi dir="auto">` so parentheses, backticks, and English terms never scramble.
- **Arabic rich clipboard on Windows:** Never use PowerShell 5.1 `Set-Clipboard -AsHtml` (corrupts Arabic to `?`); build UTF-8 `CF_HTML` via WinForms `DataObject` in `powershell.exe -STA`.
