// bench/tabWalk.ts: press Tab in the running app and record where focus goes.
//
//   bun bench/tabWalk.ts --base <app url> --scenario <name> [--presses 20] [--click <label>]
//
// Scenarios: graph, note, note-readonly, chat, book, palette, base-settings, toolbar-click.
// Every press prints one line: the focused element and its region (chrome / home / scope / body).
// The summary line is `chrome-stops: N  left-scope: N  left-editor: N`; exit 1 when any is non-zero,
// or when a scenario-specific check fails (printed as `check: ...`), or when the page logs a console
// error. Regions are classified by attributes only: `data-tab-home`, `data-tab-scope`,
// `role="dialog"`, never a class name.
//
// Drives its own headless Chrome (chromeSession.ts); it never opens a tab on the desktop and it
// leaves the vault as it found it (`note` indents a body line, then puts the whole text back). `note-readonly` simulates a read-only note by clearing the editor's
// `contenteditable`, because the app has no note a person can open read-only.
import { launchChrome } from './chromeSession'

const SCENARIOS = ['graph', 'note', 'note-readonly', 'chat', 'book', 'palette', 'base-settings', 'toolbar-click'] as const
type Scenario = (typeof SCENARIOS)[number]

function arg(name: string): string | undefined {
    const i = process.argv.indexOf(`--${name}`)
    return i >= 0 ? process.argv[i + 1] : undefined
}
const BASE = arg('base')
const SCEN = arg('scenario') as Scenario | undefined
const PRESSES = Number(arg('presses') ?? 20)
if (!BASE || !SCEN || !SCENARIOS.includes(SCEN)) {
    console.error(`usage: bun bench/tabWalk.ts --base <app url> --scenario <${SCENARIOS.join('|')}> [--presses 20]`)
    process.exit(2)
}
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

const s = await launchChrome({ label: 'tabwalk', width: 1600, height: 1000 })
const p = s.page
const ev = async (expression: string) => {
    const r = await p('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    return r.result.value
}

const consoleErrors: string[] = []
s.ws.addEventListener('message', (m: MessageEvent) => {
    try {
        const d = JSON.parse(String(m.data))
        if (d.method === 'Runtime.exceptionThrown') consoleErrors.push(d.params.exceptionDetails.exception?.description ?? d.params.exceptionDetails.text)
        if (d.method === 'Runtime.consoleAPICalled' && d.params.type === 'error')
            consoleErrors.push(d.params.args.map((a: any) => a.value ?? a.description).join(' '))
    } catch {}
})

/** Key dispatch through CDP: a real trusted key event, so the app's window listeners and the
 *  browser's own default Tab handling both run. */
const key = async (k: string, vk: number, code: string, mods = 0, text?: string) => {
    await p('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk, modifiers: mods, ...(text ? { text } : {}) })
    await p('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk, modifiers: mods })
}
const tab = (shift = false) => key('Tab', 9, 'Tab', shift ? 8 : 0)
const SHIFT_META = 8 | 4

/** In-page helper source: the tab stops of the topmost dialog, else the first open scope. */
const STOPS_FN = `const scopeStops = () => {
  const dialogs = [...document.querySelectorAll('[role="dialog"][aria-modal="true"]')]
  const root = dialogs[dialogs.length - 1] || document.querySelector('[data-tab-scope]')
  if (!root) return []
  // Same selector and filters as tabStopsIn in app/src/ui/focusStops.ts; keep them in step.
  const sel = 'a[href],button,input,select,textarea,summary,[contenteditable]:not([contenteditable="false"]),[tabindex]'
  return [...root.querySelectorAll(sel)].filter(e => e.tabIndex >= 0 && !e.disabled && !(e instanceof HTMLInputElement && e.type === 'hidden') && !e.closest('[inert]') && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden')
}`

/** In-page: the focused element, described, with its region by attributes. */
const DESCRIBE = `(() => {
  ${STOPS_FN}
  const e = document.activeElement
  if (!e || e === document.body || e === document.documentElement) return { region: 'body', text: 'BODY' }
  const dialog = e.closest('[role="dialog"][aria-modal="true"]')
  const region = e.closest('[data-tab-scope]') || dialog ? 'scope' : e.closest('[data-tab-home]') ? 'home' : 'chrome'
  const lab = e.getAttribute('aria-label') || e.getAttribute('title') || e.getAttribute('placeholder') || (e.textContent || '').trim().slice(0, 30)
  const text = e.tagName.toLowerCase() + (e.getAttribute('role') ? '[' + e.getAttribute('role') + ']' : '') + ' "' + lab.replace(/\\s+/g, ' ') + '"'
  return { region, text, id: scopeStops().indexOf(e) + '|' + lab }
})()`

/** In-page: every tab stop of the topmost dialog or open scope, as `index|label`. */
const SCOPE_STOPS = `(() => {
  ${STOPS_FN}
  return scopeStops().map((e, i) => i + '|' + (e.getAttribute('aria-label') || e.getAttribute('title') || e.getAttribute('placeholder') || (e.textContent || '').trim().slice(0, 30)))
})()`

const VIEW = `(() => { const c = document.querySelector('.cm-content'); const t = c && (c.cmTile || c.cmView); return t && t.view })()`
const DOC = `(() => { const c = document.querySelector('.cm-content'); const t = c && (c.cmTile || c.cmView); const v = t && t.view; return v ? v.state.doc.toString() : (c ? c.innerText : null) })()`

/** 1-based line number of the first plain paragraph line after any frontmatter, or 0. */
function bodyLineOf(doc: string | null): number {
    const lines = (doc ?? '').split('\n')
    let i = 0
    if (lines[0]?.trim() === '---') {
        i = lines.findIndex((l, n) => n > 0 && l.trim() === '---') + 1
        if (i === 0) return 0
    }
    for (; i < lines.length; i++) if (/^[A-Za-z]/.test(lines[i])) return i + 1
    return 0
}

async function openFile(path: string) {
    const parts = path.split('/')
    for (let i = 1; i < parts.length; i++) {
        const dir = parts.slice(0, i).join('/')
        await ev(`(() => { const r = document.querySelector('[role="treeitem"][data-ft-path="${dir}"]'); if (r && r.getAttribute('aria-expanded') !== 'true') r.click() })()`)
        await sleep(600)
    }
    const ok = await ev(`(() => { const r = document.querySelector('[role="treeitem"][data-ft-path="${path}"]'); r && r.click(); return !!r })()`)
    if (!ok) throw new Error(`file tree has no row for ${path}`)
    await sleep(1500)
}
const blur = () => ev(`document.activeElement && document.activeElement.blur && document.activeElement.blur()`)
const focusHome = () => ev(`(() => { const h = [...document.querySelectorAll('[data-tab-home]')].find(e => e.getClientRects().length > 0); h && h.focus(); return !!h })()`)

await p('Page.navigate', { url: BASE })
for (let i = 0; i < 60; i++) {
    await sleep(500)
    if (await ev(`!!document.querySelector('[data-pane-leaf]')`)) break
}
await sleep(1500)

// Scenario start states. `expectScope` marks a scenario whose Tab walk must stay inside a scope.
let expectScope = false
let expectHome = false
let docBefore: string | null = null
let bodyLine = 0
const checks: string[] = []

switch (SCEN) {
    case 'graph':
        await blur()
        break
    case 'note':
    case 'note-readonly':
        await openFile('Welcome.md')
        await focusHome()
        if (SCEN === 'note-readonly') await ev(`document.querySelector('.cm-content').setAttribute('contenteditable', 'false'); document.activeElement.blur()`)
        else expectHome = true
        docBefore = await ev(DOC)
        if (SCEN === 'note') {
            // Put the caret on the first plain paragraph line after the frontmatter, so the indent
            // lands on body text and never on the `---` fence.
            bodyLine = bodyLineOf(docBefore)
            if (!(await ev(`!!${VIEW}`))) throw new Error('cannot reach the CodeMirror view from .cm-content')
            if (!bodyLine) throw new Error('the note has no plain body line to indent')
            await ev(`(() => { const v = ${VIEW}; const l = v.state.doc.line(${bodyLine}); v.dispatch({ selection: { anchor: l.to } }); v.focus() })()`)
        }
        break
    case 'chat':
        await key('C', 67, 'KeyC', SHIFT_META)
        await sleep(2000)
        await blur()
        break
    case 'book': {
        const pdf = await ev(`(() => { const r = [...document.querySelectorAll('[role="treeitem"]')].find(e => /\\.pdf$/i.test(e.dataset.ftPath || '')); return r ? r.dataset.ftPath : null })()`)
        if (!pdf) {
            console.log('SKIP book: the vault has no PDF row in the file tree')
            s.close()
            process.exit(0)
        }
        await openFile(pdf)
        await blur()
        break
    }
    case 'palette':
        await key('p', 80, 'KeyP', 4)
        await sleep(1000)
        expectScope = true
        break
    case 'base-settings':
        await openFile('reading/Reading Table.md')
        await ev(`(() => { const b = [...document.querySelectorAll('[data-pane-leaf] button')].find(b => b.getAttribute('aria-label') === 'Settings' || b.title === 'Settings'); b && b.click(); return !!b })()`)
        await sleep(1000)
        expectScope = true
        break
    case 'toolbar-click':
        await openFile('Welcome.md')
    {
        // A real mouse click on a toolbar button (`--click <label>`; default: the first visible
        // button that is not destructive and does not change a persisted layout setting). A note
        // pane renders no ViewBar of its own, so the candidates are the toolbars around it: any
        // `data-viewbar`, the sidebar toolbar and the tab rail.
        const want = JSON.stringify(arg('click') ?? '')
        const at = await ev(`(() => { const label = b => b.getAttribute('aria-label') || b.title || b.textContent || ''; const all = [...document.querySelectorAll('[data-viewbar] button, [data-sidebar-toolbar] button, [data-tab-rail] button, [data-pane-leaf] button')].filter(b => b.getClientRects().length > 0 && !b.disabled); const b = ${want} ? all.find(b => label(b).includes(${want})) : all.find(b => !/close|delete|remove|pin|hide|create|new|open|3d|brain|cluster|local/i.test(label(b))); if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, label: label(b).trim() } })()`)
        if (!at) throw new Error('no toolbar button to click')
        for (const type of ['mousePressed', 'mouseReleased'])
            await p('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: 'left', clickCount: 1 })
        await sleep(500)
        console.log(`clicked toolbar button "${at.label}"`)
        break
    }
}

const start = await ev(DESCRIBE)
console.log(`scenario: ${SCEN}  base: ${BASE}  presses: ${PRESSES}`)
console.log(`start: ${start.region} ${start.text}`)
const scopeStops: string[] = expectScope ? await ev(SCOPE_STOPS) : []
if (expectScope) console.log(`scope stops (${scopeStops.length}): ${scopeStops.join(' / ')}`)

const presses = expectScope ? Math.max(PRESSES, scopeStops.length + 2) : PRESSES
let chromeStops = 0
let leftScope = 0
let leftEditor = 0
const visited: string[] = []
for (let i = 1; i <= presses; i++) {
    await tab()
    await sleep(80)
    const d = await ev(DESCRIBE)
    visited.push(d.id ?? 'BODY')
    const flags: string[] = []
    if (d.region === 'chrome') {
        chromeStops++
        flags.push('CHROME-STOP')
    }
    if (expectScope && d.region !== 'scope') {
        leftScope++
        flags.push('LEFT-SCOPE')
    }
    if (expectHome && d.region !== 'home') {
        leftEditor++
        flags.push('LEFT-EDITOR')
    }
    console.log(`${String(i).padStart(2)} ${d.region.padEnd(6)} ${d.text}${flags.length ? '  <- ' + flags.join(' ') : ''}`)
    if (i === 1 && (SCEN === 'toolbar-click' || SCEN === 'graph') && d.region !== 'home' && d.region !== 'body') checks.push('first press did not land on the pane home or stay on the body')
    if (i === 1 && (SCEN === 'chat' || SCEN === 'book') && d.region !== 'home') checks.push(`first press from the body did not land on the ${SCEN} pane home`)
    if (i === 1 && SCEN === 'toolbar-click' && d.region !== 'home') checks.push('first press after a toolbar click did not land on the note home')
}

if (SCEN === 'note') {
    const after = await ev(DOC)
    const line = (t: string | null) => (t ?? '').split('\n')[bodyLine - 1] ?? ''
    if (after === docBefore || !/^\s/.test(line(after)) || line(after).trim() !== line(docBefore).trim())
        checks.push(`note line ${bodyLine} was not indented by leading whitespace (before ${JSON.stringify(line(docBefore))}, after ${JSON.stringify(line(after))})`)
    // Put the original text back through the editor so the vault note is as it was.
    await ev(`(() => { const v = ${VIEW}; v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: ${JSON.stringify(docBefore)} } }) })()`)
    await sleep(1500)
    if ((await ev(DOC)) !== docBefore) checks.push('could not restore the note text')
}
if (SCEN === 'note-readonly') {
    const after = await ev(DOC)
    if (after !== docBefore) checks.push('read-only note text changed')
}
if (expectScope) {
    const n = scopeStops.length
    if (n === 0) checks.push('no tab stops found in the scope')
    else {
        const lap = visited.slice(0, n)
        const missing = scopeStops.filter(x => !lap.includes(x))
        const dup = lap.filter((x, i) => lap.indexOf(x) !== i)
        if (missing.length > 0 || dup.length > 0)
            checks.push(`first ${n} presses did not visit every stop once (missing ${JSON.stringify(missing)}, repeated ${JSON.stringify(dup)})`)
    }
}
if (consoleErrors.length) checks.push(`console errors: ${consoleErrors.slice(0, 3).join(' | ')}`)

const homes = await ev(`[...document.querySelectorAll('[data-tab-home]')].filter(e => e.getClientRects().length > 0).length`)
if (!homes) console.log('note: no visible [data-tab-home] in the window, so Tab has no pane home to land on')
for (const c of checks) console.log(`check: ${c}`)
console.log(`chrome-stops: ${chromeStops}  left-scope: ${leftScope}  left-editor: ${leftEditor}`)
s.close()
process.exit(chromeStops || leftScope || leftEditor || checks.length ? 1 : 0)
