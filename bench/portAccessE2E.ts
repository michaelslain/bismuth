// bench/portAccessE2E.ts — end-to-end proof that real clients still work behind core's access gate
// and that outside callers do not: core + Vite over a temp vault with one owner token, headless
// Chrome through chromeSession.ts, the CLI, a relay hook and plain HTTP from outside.
// Usage: bun bench/portAccessE2E.ts --port <core port> --vite <vite port> [--compiled] [--out <dir>]
//        [--watchdog <seconds>]
// It prints one PASS / FAIL / NOTE line as each check lands and exits 1 on any FAIL. `--compiled` also
// compiles core/src/server.ts the way app/scripts/build-core-sidecar.ts does (into a temp dir) and
// checks the binary serves with a token, refuses without one and spawns terminals with no token.
// Every process runs on temp BISMUTH_RUN_DIR / BISMUTH_HOME / BISMUTH_GCAL_DIR and is stopped by the
// pid this script started. It never touches :4321, :1420 or the real vault.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { createHmac } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { arg, has } from './args'
import { launchChrome } from './chromeSession'
import { pdfOfBars } from '../core/test/pdfFixtures'
import { sampleEpub } from '../core/test/epubFixture'
import { BACKEND_IDS } from '../core/src/agentBackends/catalog'
import { installedBackendIds } from '../core/src/freeAgent'
import { signaturePayload } from '../core/src/urlSignature'

const ROOT = join(import.meta.dir, '..')
const PORT = Number(arg('port', ''))
const VITE = Number(arg('vite', ''))
if (!PORT || !VITE) {
    console.error('usage: bun bench/portAccessE2E.ts --port <core port> --vite <vite port> [--compiled]')
    process.exit(2)
}
const COMPILED = has('compiled')
const WATCHDOG_S = Number(arg('watchdog', COMPILED ? '1500' : '600'))
const TMP = mkdtempSync(join(tmpdir(), 'bismuth-port-access-'))
const OUT = arg('out', join(TMP, 'out'))
const VAULT = join(TMP, 'vault')
const RUN_DIR = join(TMP, 'run')
const HOME = join(TMP, 'home')
const GCAL = join(TMP, 'gcal')
const MEMORY = join(VAULT, '.daemon', 'memory')
const hex = () => [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join('')
const TOKEN = hex()
const CORE = `http://localhost:${PORT}`
const IMAGE = 'Screenshot 2026-01-01 at 3.45 PM.png'
const results: { step: string; pass: boolean; note: string }[] = []
const line = (name: string, pass: boolean, note = '') => {
    results.push({ step: name, pass, note })
    console.log(`${pass ? 'PASS' : 'FAIL'} ${name}${note ? ` // ${note}` : ''}`)
}
const note = (name: string, text: string) => console.log(`NOTE ${name} // ${text}`)
const baseEnv = (token: string, extra: Record<string, string> = {}) => {
    const env: Record<string, string | undefined> = { ...process.env, BROWSER: 'none', BISMUTH_RUN_DIR: RUN_DIR, BISMUTH_HOME: HOME, BISMUTH_GCAL_DIR: GCAL, BISMUTH_OWNER_TOKEN: token, BISMUTH_VAULT: VAULT, BISMUTH_MEMORY: MEMORY, ...extra }
    // a client of the running app finds its core through the run record, never through these
    for (const k of ['BISMUTH_API', 'CLAUDE_RELAY_URL', 'BISMUTH_RUN_RECORD', 'VITE_OWNER_TOKEN']) delete env[k]
    return env as Record<string, string>
}
const procs: ChildProcess[] = []
const spawned = (cmd: string, args: string[], env: Record<string, string>, cwd = ROOT) => {
    // its own process group, so stopping the pid we started also stops what it started
    const p = spawn(cmd, args, { cwd, env, detached: true, stdio: ['ignore', 'ignore', 'inherit'] })
    procs.push(p)
    return p
}
const stop = async (p: ChildProcess) => {
    if (!p.pid || p.exitCode !== null) return
    try {
        process.kill(-p.pid, 'SIGTERM')
    } catch {}
    for (let i = 0; i < 40 && p.exitCode === null && p.signalCode === null; i++) await Bun.sleep(250)
    if (p.exitCode === null && p.signalCode === null)
        try {
            process.kill(-p.pid, 'SIGKILL')
        } catch {}
}
const waitFor = async <T>(fn: () => Promise<T> | T, ms = 30_000, every = 250): Promise<T | undefined> => {
    const end = Date.now() + ms
    while (Date.now() < end) {
        const v = await Promise.resolve(fn()).catch(() => undefined)
        if (v) return v
        await Bun.sleep(every)
    }
    return undefined
}
const up = (port: number, token: string) => waitFor(async () => (await fetch(`http://localhost:${port}/tree`, { headers: { 'X-Bismuth-Token': token } })).ok, 90_000, 500)
// a MISSING backend, so opening the chat never starts a real agent
const MISSING = BACKEND_IDS.find(id => !installedBackendIds().includes(id)) ?? ''
const sha = (f: string) => new Bun.CryptoHasher('sha256').update(readFileSync(f)).digest('hex')
const signed = (url: string, token: string) => {
    const u = new URL(url)
    u.searchParams.set('sig', createHmac('sha256', token).update(signaturePayload(u)).digest('hex'))
    return u.toString()
}
const startCore = (port: number, token: string, bin?: string) =>
    spawned(bin ?? 'bun', [...(bin ? [] : [join(ROOT, 'core/src/server.ts')]), '--port', String(port), '--vault', VAULT, '--memory', MEMORY], baseEnv(token))
const cli = (args: string[], extra: Record<string, string> = {}) =>
    spawnSync('bun', [join(ROOT, 'cli/src/index.ts'), ...args], { cwd: TMP, encoding: 'utf8', timeout: 60_000, env: { ...baseEnv(''), ...extra, BISMUTH_OWNER_TOKEN: '' } })
const runRecord = () => join(RUN_DIR, `${Buffer.from(VAULT).toString('base64url')}.json`)

/** Runs `command` in a terminal tab's shell over a signed socket and returns what it wrote to stdout
 *  (through a file, so the prompt's redraws cannot garble it). */
async function inTerminal(port: number, token: string, command: string): Promise<string> {
    const ws = new WebSocket(signed(`ws://localhost:${port}/terminal?cols=200&rows=24&termId=${crypto.randomUUID()}`, token))
    ws.binaryType = 'arraybuffer'
    await new Promise((res, rej) => {
        ws.onopen = () => res(null)
        ws.onerror = () => rej(new Error('terminal socket refused'))
    })
    await Bun.sleep(1500)
    const file = join(TMP, `term-${crypto.randomUUID()}.txt`)
    // client frames: a 0x00 tag byte, then the keystrokes
    ws.send(new Blob([new Uint8Array([0]), `(${command}) > ${file} ; echo done > ${file}.done\r`]))
    await waitFor(() => existsSync(`${file}.done`), 15_000)
    // 1000 ends the shell; a bare close() can arrive as 1005, which keeps it for the reattach grace
    ws.close(1000)
    return existsSync(file) ? readFileSync(file, 'utf8') : ''
}

async function compiledPhase() {
    const script = readFileSync(join(ROOT, 'app/scripts/build-core-sidecar.ts'), 'utf8')
    const outDir = join(TMP, 'compiled')
    const patched = script
        .replace(/const outDir = .*\n/, `const outDir = ${JSON.stringify(outDir)}\n`)
        .replace(/const ortOutDir = .*\n/, `const ortOutDir = ${JSON.stringify(join(TMP, 'ort'))}\n`)
    if (patched === script || !patched.includes(outDir)) return line('compiled: the build script writes to a temp dir', false, 'could not redirect its output')
    // the copy sits beside the original so its relative imports resolve; it is removed after the build
    const copy = join(ROOT, 'app/scripts', '.portAccessBuild.ts')
    writeFileSync(copy, patched)
    const t0 = Date.now()
    const built = spawnSync('bun', [copy], { cwd: ROOT, encoding: 'utf8', timeout: 600_000 })
    rmSync(copy, { force: true })
    const bin = existsSync(outDir) ? readdirSync(outDir).map(f => join(outDir, f)).find(f => f.includes('bismuth-core-')) : undefined
    line('compiled: core compiles', built.status === 0 && !!bin, `${Math.round((Date.now() - t0) / 1000)} s ${built.status === 0 ? '' : (built.stderr || built.stdout).slice(-300)}`)
    if (!bin) return
    const token = hex()
    const port = PORT + 2
    const p = startCore(port, token, bin)
    try {
        const ok = await up(port, token)
        line('compiled: serves with the token', !!ok)
        if (!ok) return
        const bare = await fetch(`http://localhost:${port}/tree`)
        line('compiled: refuses without it', bare.status === 401, `status ${bare.status}`)
        const out = await inTerminal(port, token, 'echo "A=[$BISMUTH_OWNER_TOKEN] B=[$VITE_OWNER_TOKEN] C=[$BISMUTH_RUN_RECORD]"').catch(e => String(e))
        line('compiled: a terminal it spawns has neither token', /A=\[\] B=\[\] C=\[\//.test(out), JSON.stringify(out.slice(-200)).replace(token, '<token>'))
    } finally {
        await stop(p)
    }
}

async function main() {
    const dog = setTimeout(async () => {
        console.log(`FAIL watchdog: no finish in ${WATCHDOG_S} s`)
        await Promise.all(procs.map(stop))
        process.exit(1)
    }, WATCHDOG_S * 1000)
    dog.unref()
    for (const d of [join(VAULT, 'media'), join(VAULT, 'docs'), RUN_DIR, HOME, GCAL, OUT, MEMORY]) mkdirSync(d, { recursive: true })
    copyFileSync(join(ROOT, 'core/test/fixtures/book/handwritten.png'), join(VAULT, 'media', IMAGE))
    writeFileSync(join(VAULT, 'docs', 'doc.pdf'), await pdfOfBars([1, 2, 3, 4, 5].map(id => ({ id }))))
    writeFileSync(join(VAULT, 'docs', 'book.epub'), sampleEpub())
    writeFileSync(join(VAULT, 'media', 'embed.html'), '<!doctype html><html><body style="background:#fff"><h1 id="x">embed ok</h1></body></html>')
    writeFileSync(join(VAULT, 'note.md'), `# Port access\n\nhello world\n\n![[${IMAGE}]]\n\n![[embed.html]]\n\nend\n`)
    writeFileSync(join(VAULT, '.settings'), `transcription:\n  auto: false\n${MISSING ? `chat:\n  provider: ${MISSING}\n` : ''}`)
    const note0 = sha(join(VAULT, 'note.md'))
    const image0 = sha(join(VAULT, 'media', IMAGE))
    const NOTE = join(VAULT, 'note.md')

    let core = startCore(PORT, TOKEN)
    procs.push(
        spawn('bun', ['x', 'vite', '--port', String(VITE), '--strictPort', '--host', 'localhost'], {
            cwd: join(ROOT, 'app'),
            env: { ...baseEnv(TOKEN), VITE_OWNER_TOKEN: TOKEN, VITE_API_BASE: CORE },
            detached: true,
            stdio: ['ignore', 'ignore', 'inherit'],
        }),
    )
    // spawn() above pushed nothing for vite's group: it is the last entry of procs
    const ready = await up(PORT, TOKEN)
    const viteUp = await waitFor(async () => (await fetch(`http://localhost:${VITE}/`)).ok, 90_000, 500)
    if (!ready || !viteUp) return line('0 core and vite start', false, `core ${!!ready} vite ${!!viteUp}`)

    const chrome = await launchChrome({ label: 'portAccessE2E', width: 1400, height: 900 })
    const cdp = chrome.page
    const net: { url: string; status: number; kind: string }[] = []
    const sockets = new Map<string, string>()
    chrome.ws.addEventListener('message', e => {
        const m = JSON.parse(String(e.data))
        if (m.method === 'Network.responseReceived') net.push({ url: m.params.response.url, status: m.params.response.status, kind: 'http' })
        else if (m.method === 'Network.webSocketCreated') sockets.set(m.params.requestId, m.params.url)
        else if (m.method === 'Network.webSocketHandshakeResponseReceived') net.push({ url: sockets.get(m.params.requestId) ?? '', status: m.params.response.status, kind: 'ws' })
    })
    await cdp('Network.enable')
    const ev = async (expression: string) => {
        const r = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
        if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 300))
        return r.result.value
    }
    const shot = async (name: string) => writeFileSync(join(OUT, `${name}.png`), Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
    const openTab = (content: string) =>
        fetch(`${CORE}/ui/command`, { method: 'POST', headers: { 'X-Bismuth-Token': TOKEN, 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'open-tab', args: { content, newTab: true } }) })
    const clickLabel = (re: string) => ev(`(() => { const el = [...document.querySelectorAll('*')].find(e => e.children.length === 0 && new RegExp(${JSON.stringify(re)}).test(e.textContent.trim())); if (!el) return false; el.click(); return true })()`)
    const present = (re: string) => ev(`[...document.querySelectorAll('*')].some(e => e.children.length === 0 && new RegExp(${JSON.stringify(re)}).test(e.textContent.trim()))`)
    // the tree folds again after a reload: open the folder only when the file is not showing
    const openFromDir = async (dir: string, file: string) => {
        if (!(await present(file))) await clickLabel(dir)
        await waitFor(() => present(file), 10_000)
        return clickLabel(file)
    }
    const editorText = () => ev(`document.querySelector('.cm-content')?.innerText ?? ''`) as Promise<string>
    const typeAtEnd = async (text: string) => {
        await ev(`document.querySelector('.cm-content').focus()`)
        const key = { key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40, modifiers: 4 }
        await cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...key })
        await cdp('Input.dispatchKeyEvent', { type: 'keyUp', ...key })
        await cdp('Input.insertText', { text })
    }
    const bad = () => net.filter(n => n.url.startsWith(CORE) || n.url.startsWith(`ws://localhost:${PORT}`)).filter(n => n.status === 401 || n.status === 403)
    // pixels that differ from the canvas's own top-left pixel: a painted page, in any theme
    const inked = (sel: string) =>
        ev(`(() => { const c = document.querySelector(${JSON.stringify(sel)}); if (!c || !c.width) return 0; const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 4; i < d.length; i += 4) if (d[i + 3] > 0 && (Math.abs(d[i] - d[0]) > 40 || Math.abs(d[i + 1] - d[1]) > 40 || Math.abs(d[i + 2] - d[2]) > 40)) n++; return n })()`) as Promise<number>

    // 1 boot + tree
    await cdp('Page.navigate', { url: `http://localhost:${VITE}/?api=${CORE}` })
    const booted = await waitFor(() => ev(`!document.getElementById('boot-splash') && !!document.querySelector('#root *')`), 60_000)
    line('1 the app boots', !!booted)
    await clickLabel('^media$')
    await clickLabel('^docs$')
    const tree = await waitFor(() => ev(`['note', 'doc', 'book'].every(n => [...document.querySelectorAll('*')].some(e => e.children.length === 0 && new RegExp('^' + n + '(\\\\.\\\\w+)?$').test(e.textContent.trim())))`), 30_000)
    line('2 the tree lists the vault', !!tree, JSON.stringify(await ev(`[...document.querySelectorAll('*')].filter(e => e.children.length === 0 && /^(note|embed|doc|book|media|docs|Screenshot.*)(\\.\\w+)?$/.test(e.textContent.trim())).map(e => e.textContent.trim())`)))
    // 3 note: open, edit lands on disk, reload keeps an edit
    const opened = await clickLabel('^note(\\.md)?$')
    line('3 a note opens', !!opened && !!(await waitFor(async () => (await editorText()).includes('hello world'))))
    await typeAtEnd('ALPHA')
    const t0 = Date.now()
    const alpha = await waitFor(() => readFileSync(NOTE, 'utf8').includes('ALPHA'), 4000, 100)
    line('4 an edit is on disk within 2 s', !!alpha && Date.now() - t0 < 2000, `${Date.now() - t0} ms`)
    await typeAtEnd('DELTA')
    await cdp('Page.reload')
    await Bun.sleep(1500)
    line('5 an edit followed at once by a reload is on disk', readFileSync(NOTE, 'utf8').includes('DELTA'))
    await waitFor(() => ev(`!document.getElementById('boot-splash') && !!document.querySelector('.cm-content')`), 30_000)
    // 6 SSE: a change on disk shows in the open note
    const before = readFileSync(NOTE, 'utf8')
    writeFileSync(NOTE, `${before.trimEnd()}\n\nFROM-DISK\n`)
    line('6 a change made on disk shows in the open app (events)', !!(await waitFor(async () => (await editorText()).includes('FROM-DISK'), 10_000)))
    // 7 image + html embed
    const img = await waitFor(() => ev(`[...document.querySelectorAll('.cm-content img')].some(i => i.complete && i.naturalWidth > 0)`), 20_000)
    line('7 the image (space and U+202F in its name) renders', !!img, net.filter(n => n.url.includes('/asset')).map(n => `${n.status} ${decodeURIComponent(n.url).slice(0, 90)}`).join(' | '))
    const frame = await waitFor(() => ev(`!!document.querySelector('.cm-content iframe')`), 20_000)
    const frameLoaded = await waitFor(() => net.some(n => /embed\.html/.test(decodeURIComponent(n.url)) && n.status === 200), 10_000)
    line('8 the html embed renders', !!frame && !!frameLoaded, `iframe ${!!frame}, asset 200 ${!!frameLoaded}`)
    await shot('1-note')
    // 9 pdf, 10 epub
    await openFromDir('^docs$', '^doc(\\.pdf)?$')
    const first = await waitFor(async () => ((await inked('[data-pdf-page="0"] canvas')) > 50 ? true : undefined), 30_000)
    // pages outside the scrolled range are not mounted: scroll the reader to its end
    await ev(`(() => { let el = document.querySelector('[data-pdf-page]'); while (el && el.scrollHeight <= el.clientHeight + 1) el = el.parentElement; if (el) el.scrollTop = el.scrollHeight })()`)
    const last = await waitFor(async () => ((await inked('[data-pdf-page="4"] canvas')) > 50 ? true : undefined), 30_000)
    line('9 the pdf paints page 1 and its last page', !!first && !!last, `page 1 ${!!first}, page 5 ${!!last}; ${await ev(`document.querySelectorAll('[data-pdf-page]').length + ' pages, ' + document.querySelectorAll('[data-pdf-page] canvas').length + ' canvases'`)}`)
    await shot('2-pdf')
    await openFromDir('^docs$', '^book(\\.epub)?$')
    const epub = await waitFor(() => ev(`document.body.innerText.includes('Alpha beta') || !!document.querySelector('iframe[src*="epub"], [data-epub]')`), 15_000)
    line('10 the epub opens', !!epub, `chapter text or its frame shown; body: ${String(await ev('document.body.innerText')).replace(/\s+/g, ' ').slice(0, 160)}`)
    // 12 chat socket (app control refuses to open a chat tab, so it is the keyboard shortcut)
    await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x: 700, y: 500, button: 'left', clickCount: 1 })
    await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 700, y: 500, button: 'left', clickCount: 1 })
    await cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'C', code: 'KeyC', windowsVirtualKeyCode: 67, modifiers: 12 })
    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'C', code: 'KeyC', windowsVirtualKeyCode: 67, modifiers: 12 })
    const chat = await waitFor(() => net.find(n => n.kind === 'ws' && new URL(n.url).pathname === '/chat'), 15_000)
    line('12 the chat socket opens', chat?.status === 101, chat ? `status ${chat.status}` : `no /chat handshake seen; sockets: ${net.filter(n => n.kind === 'ws').map(n => `${n.status} ${new URL(n.url).pathname}`).join(', ')}`)
    // 11 terminal
    await openTab(`::term:${crypto.randomUUID()}`)
    await waitFor(() => ev(`!!document.querySelector('.xterm')`), 20_000)
    await Bun.sleep(2500)
    await ev(`document.querySelector('.xterm-helper-textarea')?.focus()`)
    await cdp('Input.insertText', { text: 'echo PORTBENCH_$((6*7))' })
    await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' })
    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
    line('11 a terminal tab echoes a command', !!(await waitFor(() => ev(`document.querySelector('.xterm')?.innerText.includes('PORTBENCH_42')`), 15_000)))
    // 13 status + no refusals
    const lost = await ev(`/connection lost/.test(document.body.innerText)`)
    const seen = (p: string) => net.filter(n => new URL(n.url).pathname === p).map(n => n.status)
    line('13 the status is connected', !lost && seen('/events').includes(200) && net.some(n => n.kind === 'ws' && new URL(n.url).pathname === '/ui' && n.status === 101), `/events ${seen('/events')}`)
    line('14 no 401 or 403 from core in the page network log', bad().length === 0, `${net.length} responses ${bad().map(b => `${b.status} ${b.url.slice(0, 80)}`).join(' | ')}`)

    // outside callers
    const refusedWith = async (name: string, path: string, init: RequestInit = {}) => {
        const r = await fetch(`${CORE}${path}`, init)
        return { name, status: r.status }
    }
    const post = (body: object): RequestInit => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    const upgrade: RequestInit = { headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==' } }
    const outside = await Promise.all([
        refusedWith('GET /tree', '/tree'),
        refusedWith('GET /file', '/file?path=note.md'),
        refusedWith('POST /move', '/move', post({ from: 'note.md', to: 'moved.md' })),
        refusedWith('POST /delete', '/delete', post({ path: 'note.md' })),
        refusedWith('/terminal', '/terminal?cols=80&rows=24', upgrade),
        refusedWith('/chat', '/chat', upgrade),
        refusedWith('/ui', '/ui', upgrade),
    ])
    line('15 plain requests to a read route, /move, /delete and the three sockets are refused', outside.every(o => o.status === 401), outside.map(o => `${o.name} ${o.status}`).join(', '))
    line('16 the files are unchanged after those requests', existsSync(join(VAULT, 'media', IMAGE)) && sha(join(VAULT, 'media', IMAGE)) === image0 && !existsSync(join(VAULT, 'moved.md')) && existsSync(NOTE), `note ${sha(NOTE) === note0 ? 'as written' : 'holds this run\'s edits'}, image unchanged`)
    const foreign = await fetch(`${CORE}/tree`, { headers: { 'X-Bismuth-Token': TOKEN, Origin: 'http://other-host.example' } })
    line('17 a page from another hostname origin is refused even with the token', foreign.status === 403, `status ${foreign.status}`)
    const wrongHost = await fetch(`${CORE}/tree`, { headers: { 'X-Bismuth-Token': TOKEN, Host: 'other-host.example' } })
    line('18 a foreign Host is refused', wrongHost.status === 403, `status ${wrongHost.status}`)

    // CLI with no flag but the vault
    const tabs = cli(['app', 'tabs', '--vault', VAULT])
    line('19 cli: app tabs', tabs.status === 0 && /note/.test(tabs.stdout), (tabs.stdout || tabs.stderr).slice(0, 100).replace(/\s+/g, ' '))
    const open = cli(['app', 'open', 'note.md', '--vault', VAULT])
    line('20 cli: app open <note>', open.status === 0, (open.stdout || open.stderr).slice(0, 100).replace(/\s+/g, ' '))
    const search = cli(['search', 'hello', '--vault', VAULT])
    line('21 cli: search', search.status === 0 && /note/.test(search.stdout), (search.stdout || search.stderr).slice(0, 100).replace(/\s+/g, ' '))
    const tree2 = cli(['api', 'GET', '/tree', '--vault', VAULT])
    line('22 cli: api GET /tree', tree2.status === 0 && /note/.test(tree2.stdout), (tree2.stdout || tree2.stderr).slice(0, 100).replace(/\s+/g, ' '))
    // relay hook with the env a terminal tab gets
    const env = await inTerminal(PORT, TOKEN, 'echo "RR=[$BISMUTH_RUN_RECORD] RU=[$CLAUDE_RELAY_URL] T=[$BISMUTH_OWNER_TOKEN]"').catch(e => String(e))
    const tabEnv = env.match(/RR=\[(\/[^\]]*)\] RU=\[([^\]]*)\] T=\[([^\]]*)\]/)
    line('23 a terminal tab gets the run record path and no token', !!tabEnv && tabEnv[1] === runRecord() && tabEnv[3] === '', tabEnv ? `record ${tabEnv[1] === runRecord()}, token [${tabEnv[3]}]` : `got ${JSON.stringify(env.slice(-150))}`)
    const sid = `portbench-${crypto.randomUUID()}`
    const hook = spawnSync('bun', [join(ROOT, 'relay/bin/session-start-hook.ts')], {
        cwd: VAULT,
        input: JSON.stringify({ session_id: sid, cwd: VAULT, source: 'startup', hook_event_name: 'SessionStart' }),
        encoding: 'utf8',
        timeout: 30_000,
        env: { ...baseEnv(''), BISMUTH_OWNER_TOKEN: '', BISMUTH_API: CORE, CLAUDE_RELAY_URL: CORE, CLAUDE_TERMINAL_ID: `bench-${crypto.randomUUID()}`, BISMUTH_RUN_RECORD: runRecord() },
    })
    const listed = await waitFor(() => (cli(['relay', 'list', '--vault', VAULT]).stdout.includes(sid) ? true : undefined), 10_000)
    line('24 a relay session-start hook registers a session (relay list)', !!listed, `hook exit ${hook.status}`)
    // a second core on the same vault
    const token2 = hex()
    const core2 = startCore(PORT + 1, token2)
    await up(PORT + 1, token2)
    const viaFirst = cli(['api', 'GET', '/tree', '--api', CORE, '--vault', VAULT])
    const viaSecond = cli(['api', 'GET', '/tree', '--api', `http://localhost:${PORT + 1}`, '--vault', VAULT])
    line('25 a second core on the vault leaves the first reachable by the cli', viaFirst.status === 0 && viaSecond.status === 0 && /note/.test(viaFirst.stdout), `first ${viaFirst.status}, second ${viaSecond.status}`)
    await stop(core2)
    const back = cli(['app', 'tabs', '--vault', VAULT])
    line('26 after it exits the cli finds the first core again', back.status === 0 && /note/.test(back.stdout), (back.stdout || back.stderr).slice(0, 80).replace(/\s+/g, ' '))

    // a second core killed hard leaves no chance to restore the record
    const token3 = hex()
    const core3 = startCore(PORT + 1, token3)
    await up(PORT + 1, token3)
    if (core3.pid) process.kill(core3.pid, 'SIGKILL')
    await waitFor(() => core3.exitCode !== null || core3.signalCode !== null, 10_000, 100)
    const afterKill = cli(['api', 'GET', '/tree', '--vault', VAULT])
    line('26b a second core killed hard leaves the first reachable by the cli', afterKill.status === 0 && /note/.test(afterKill.stdout), (afterKill.stdout || afterKill.stderr).slice(0, 80).replace(/\s+/g, ' '))

    // saving never loses an edit
    await clickLabel('^note(\\.md)?$')
    await waitFor(() => ev(`!!document.querySelector('.cm-content')`))
    await Bun.sleep(1000)
    await typeAtEnd('SAVEONE')
    await waitFor(() => readFileSync(NOTE, 'utf8').includes('SAVEONE'), 4000, 100)
    await stop(core)
    core = startCore(PORT, TOKEN)
    await up(PORT, TOKEN)
    await Bun.sleep(3000)
    await typeAtEnd('SAVETWO')
    const both = await waitFor(() => /SAVEONE/.test(readFileSync(NOTE, 'utf8')) && /SAVETWO/.test(readFileSync(NOTE, 'utf8')), 8000, 200)
    line('27 a restart of core on the same port and token loses no edit', !!both, `disk has one ${/SAVEONE/.test(readFileSync(NOTE, 'utf8'))}, two ${/SAVETWO/.test(readFileSync(NOTE, 'utf8'))}`)
    const log0 = net.length
    await stop(core)
    core = startCore(PORT, hex())
    await waitFor(async () => (await fetch(`${CORE}/tree`)).status === 401, 60_000, 500)
    await Bun.sleep(1500)
    const bodyBefore = (await ev(`document.body.innerText`)) as string
    await typeAtEnd('SAVETHREE')
    await Bun.sleep(4000)
    const refused = net.slice(log0).filter(n => n.status === 401 || n.status === 403)
    line('28 with a different token the save is refused and the text stays in the editor', !/SAVETHREE/.test(readFileSync(NOTE, 'utf8')) && (await editorText()).includes('SAVETHREE') && refused.length > 0, `refused ${refused.map(r => `${r.status} ${new URL(r.url).pathname}`).slice(0, 4).join(', ')}`)
    const bodyAfter = (await ev(`document.body.innerText`)) as string
    const shown = (await ev(`[...document.querySelectorAll('[role=alert], [role=status], [data-toast], [data-save-error]')].map(e => e.innerText.trim()).filter(Boolean)`)) as string[]
    const newLines = bodyAfter.split('\n').filter(l => l.trim() && !bodyBefore.includes(l.trim()))
    await shot('3-refused-save')
    line('29 the page shows the failed save', newLines.some(l => /owner token required/i.test(l)), `alerts/status: ${JSON.stringify(shown)}; new text: ${JSON.stringify(newLines.slice(0, 8))}`)
    // webkit: no playwright in the repo
    const playwright = existsSync(join(ROOT, 'node_modules', 'playwright')) || existsSync(join(ROOT, 'node_modules', '@playwright'))
    note('webkit', playwright ? 'playwright is installed but this bench does not drive it' : 'playwright is not installed in the repo; the image, pdf and events checks ran in Chrome only')

    chrome.close()
    await stop(core)
    if (COMPILED) await compiledPhase()
    else note('compiled', 'not run (pass --compiled to compile core and check the binary)')
    writeFileSync(join(OUT, 'results.json'), JSON.stringify(results, null, 2))
    const failed = results.filter(r => !r.pass).length
    console.log(`\n${results.length - failed}/${results.length} passed; shots in ${OUT}`)
    process.exitCode = failed ? 1 : 0
}

try {
    await main()
} catch (e) {
    console.log(`FAIL bench threw: ${e instanceof Error ? e.message : e}`)
    process.exitCode = 1
} finally {
    for (const p of procs) await stop(p)
    rmSync(join(ROOT, 'app/scripts', '.portAccessBuild.ts'), { force: true })
    if (process.exitCode === 0) rmSync(TMP, { recursive: true, force: true })
    else console.log(`left for inspection: ${TMP}`)
}
