// bench/modsE2E.ts: end-to-end probe for personal mods. Boots core + Vite on their own ports over a temp
// vault under .claude/, drives headless Chrome through the guide's five example mods (bench/mods/*) and a
// deliberately broken sixth, checks the CLI, toasts, palette, page, widget, hooks, faults, live reload and
// the mods page, then runs the CSP probe and an off-screen WKWebView probe over the production build.
// Usage: bun bench/modsE2E.ts [--core 6191] [--vite 6192] [--out <dir>] [--only 4,5]
// One PASS/FAIL line per step; exit 1 on any FAIL. A step that did not run is a FAIL.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { arg } from './args'
import { launchChrome } from './chromeSession'
import { effectivePolicy } from './cspProbe'
import { MOD_HANG_MS, MOD_PING_MS } from '../core/src/mods/types'

const ROOT = join(import.meta.dir, '..')
const CORE = Number(arg('core', '6191'))
const VITE = Number(arg('vite', '6192'))
const WEB = CORE + 2 // serves nothing: the WebKit probe uses a tauri:// scheme handler instead
void WEB
const OUT = arg('out', join(ROOT, '.claude', 'bust', 'personal-mods', 'e2e'))
const RUN = join(ROOT, '.claude', 'run')
const VAULT = join(ROOT, '.claude', 'run', 'mods-e2e-vault')
const FIX = join(ROOT, 'bench', 'mods')
const TOKEN = [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join('')
const API = `http://localhost:${CORE}`
const DAY = new Date().toISOString().slice(0, 10)
const WATCHDOG = join(process.env.HOME ?? '', '.claude/skills/execute/scripts/watchdog')

const results = new Map<string, { pass: boolean; note: string }>()
const step = (name: string, pass: boolean, note = '') => {
    results.set(name, { pass, note })
    console.log(`${pass ? 'PASS' : 'FAIL'} ${name} ${note}`)
}
const procs: ChildProcess[] = []
const baseEnv = { ...process.env, BROWSER: 'none', BISMUTH_OWNER_TOKEN: TOKEN, BISMUTH_API: API }
const cli = (...a: string[]) => {
    const r = spawnSync('bun', [join(ROOT, 'cli/src/index.ts'), ...a, '--vault', VAULT], { encoding: 'utf8', timeout: 60_000, env: baseEnv })
    return { code: r.status, out: (r.stdout ?? '') + (r.stderr ?? ''), stdout: r.stdout ?? '' }
}
const modList = (): any[] => {
    const r = cli('mod', 'list')
    try {
        const j = JSON.parse(r.stdout)
        return Array.isArray(j) ? j : (j.mods ?? [])
    } catch {
        return []
    }
}
const modOf = (id: string) => modList().find(m => m.id === id)
const ui = (action: string, args: object = {}) =>
    fetch(`${API}/ui/command`, { method: 'POST', headers: { 'X-Bismuth-Token': TOKEN, 'Content-Type': 'application/json' }, body: JSON.stringify({ action, args }) }).then(async r => `${r.status} ${(await r.text()).slice(0, 160)}`)
const run = (id: string) => ui('run-command', { id })
const read = (f: string) => (existsSync(join(VAULT, f)) ? readFileSync(join(VAULT, f), 'utf8') : '')
const waitFor = async <T>(fn: () => Promise<T> | T, ms = 15_000, every = 250): Promise<T | null> => {
    const end = Date.now() + ms
    while (Date.now() < end) {
        const v = await Promise.resolve(fn()).catch(() => null)
        if (v) return v
        await Bun.sleep(every)
    }
    return null
}
const only = arg('only')
const guard = async (name: string, fn: () => Promise<void>) => {
    if (only && !only.split(',').includes(name.split(' ')[0]!)) return
    try {
        await fn()
    } catch (e) {
        step(name, false, 'threw: ' + String(e).slice(0, 300))
    }
}

// ---- the off-screen WKWebView probe (step 11) ------------------------------------------------------
const SWIFT = String.raw`
import Cocoa
import WebKit

let dist = CommandLine.arguments[1], core = CommandLine.arguments[2], token = CommandLine.arguments[3], policy = CommandLine.arguments[4]
func out(_ o: [String: Any]) {
    if let d = try? JSONSerialization.data(withJSONObject: o), let s = String(data: d, encoding: .utf8) { print(s); fflush(stdout) }
}
final class Scheme: NSObject, WKURLSchemeHandler {
    func webView(_ w: WKWebView, start t: WKURLSchemeTask) {
        let url = t.request.url!
        var rel = url.path
        if rel == "" || rel == "/" { rel = "/index.html" }
        var path = dist + rel
        if !FileManager.default.fileExists(atPath: path) { path = dist + "/index.html" }
        guard let data = FileManager.default.contents(atPath: path) else { t.didFailWithError(NSError(domain: "probe", code: 404)); return }
        let mimes = ["html": "text/html", "js": "text/javascript", "css": "text/css", "json": "application/json", "svg": "image/svg+xml", "woff2": "font/woff2", "wasm": "application/wasm", "png": "image/png"]
        let mime = mimes[(path as NSString).pathExtension] ?? "application/octet-stream"
        let r = HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: ["Content-Type": mime, "Content-Length": "\(data.count)", "Content-Security-Policy": policy])!
        t.didReceive(r); t.didReceive(data); t.didFinish()
    }
    func webView(_ w: WKWebView, stop t: WKURLSchemeTask) {}
}
var frames: [String: WKFrameInfo] = [:]
var frameText: [String: String] = [:]
final class Msg: NSObject, WKScriptMessageHandler {
    func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage) {
        guard let b = m.body as? [String: Any] else { return }
        if b["log"] != nil { FileHandle.standardError.write(("[page] " + String(describing: b["log"]!) + "\n").data(using: .utf8)!); return }
        let key = String(describing: m.frameInfo.request.url?.absoluteString ?? "?") + "#" + String(b["n"] as? Int ?? 0)
        let fid = (b["fid"] as? String) ?? "?"
        frames[fid] = m.frameInfo
        frameText[fid] = (b["text"] as? String) ?? ""
        _ = key
    }
}
let app = NSApplication.shared
app.setActivationPolicy(.prohibited)
let cfg = WKWebViewConfiguration()
cfg.setURLSchemeHandler(Scheme(), forURLScheme: "tauri")
let ucc = cfg.userContentController
ucc.add(Msg(), name: "probe")
let top = "window.__BISMUTH_API__ = " + "\"" + core + "\"; window.__BISMUTH_OWNER_TOKEN__ = " + "\"" + token + "\"; window.__csp = []; document.addEventListener('securitypolicyviolation', function(e){ window.__csp.push(e.effectiveDirective + ' ' + e.blockedURI) }); var oe = console.error; console.error = function(){ try { window.webkit.messageHandlers.probe.postMessage({log: Array.prototype.join.call(arguments, ' ').slice(0, 300)}) } catch (x) {} oe.apply(console, arguments) };"
ucc.addUserScript(WKUserScript(source: top, injectionTime: .atDocumentStart, forMainFrameOnly: true))
let inFrame = "window.__fid = String(Math.random()); window.__v = []; document.addEventListener('securitypolicyviolation', function(e){ window.__v.push(e.effectiveDirective + ' ' + e.blockedURI) }); window.addEventListener('error', function(e){ window.__v.push('error ' + (e.filename || '') + ' ' + e.message) }, true); var post = function(){ try { window.webkit.messageHandlers.probe.postMessage({fid: window.__fid, text: (document.body ? document.body.innerText : '') + ' @@ ' + location.href + ' @@ ' + window.__v.join(' | ') + ' @@ ' + (document.documentElement ? document.documentElement.outerHTML.slice(0, 260) : '')}) } catch (x) {} }; setInterval(post, 200); window.__probeClick = function(sel){ var e = document.querySelector(sel); if (e) { e.click(); return true } return false }"
ucc.addUserScript(WKUserScript(source: inFrame, injectionTime: .atDocumentStart, forMainFrameOnly: false))
let win = NSWindow(contentRect: NSRect(x: -30000, y: -30000, width: 1400, height: 900), styleMask: [.titled], backing: .buffered, defer: false)
let web = WKWebView(frame: NSRect(x: 0, y: 0, width: 1400, height: 900), configuration: cfg)
win.contentView = web
win.orderBack(nil)
web.load(URLRequest(url: URL(string: "tauri://localhost/")!))

var ticks = 0, maxGap = 0.0, last = Date()
Timer.scheduledTimer(withTimeInterval: 0.05, repeats: true) { _ in
    let now = Date(); let g = now.timeIntervalSince(last) * 1000; if g > maxGap { maxGap = g }; last = now; ticks += 1
}
DispatchQueue.global().async {
    while let line = readLine() {
        guard let d = line.data(using: .utf8), let j = try? JSONSerialization.jsonObject(with: d) as? [String: Any], let id = j["id"] else { continue }
        DispatchQueue.main.async {
            let cmd = j["cmd"] as? String ?? "js"
            if cmd == "ticks" { out(["id": id, "result": ["ticks": ticks, "maxGapMs": maxGap]]); maxGap = 0; return }
            if cmd == "frame" {
                let match = j["match"] as? String ?? ""
                for (fid, t) in frameText where t.contains(match) { out(["id": id, "result": ["have": true, "text": t, "fid": fid]]); return }
                out(["id": id, "result": ["have": false, "text": frameText.values.joined(separator: " ### ")]]); return
            }
            let js = j["js"] as? String ?? "null"
            let target: WKFrameInfo? = cmd == "frameJs" ? frames[j["fid"] as? String ?? ""] : nil
            web.callAsyncJavaScript("return " + js, arguments: [:], in: target, in: target == nil ? .page : .page) { r in
                switch r {
                case .success(let v): out(["id": id, "result": v ?? NSNull()])
                case .failure(let e): out(["id": id, "error": String(describing: e)])
                }
            }
        }
    }
    exit(0)
}
app.run()
`

type Probe = { rpc: (o: object) => Promise<any>; stop: () => void }
async function startProbe(policy: string): Promise<Probe> {
    mkdirSync(RUN, { recursive: true })
    const src = join(RUN, 'modsWebKit.swift')
    const bin = join(RUN, 'modsWebKit')
    writeFileSync(src, SWIFT)
    const c = spawnSync('swiftc', ['-O', src, '-o', bin], { encoding: 'utf8', timeout: 280_000 })
    if (c.status !== 0) throw new Error('swiftc failed: ' + (c.stderr ?? '').slice(0, 600))
    const p = spawn(bin, [join(ROOT, 'app', 'dist'), API, TOKEN, policy], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, BROWSER: 'none' } })
    procs.push(p)
    const waiting = new Map<number, (v: any) => void>()
    let buf = ''
    p.stdout!.on('data', d => {
        buf += String(d)
        let i
        while ((i = buf.indexOf('\n')) >= 0) {
            const line = buf.slice(0, i)
            buf = buf.slice(i + 1)
            try {
                const j = JSON.parse(line)
                waiting.get(j.id)?.(j)
            } catch {}
        }
    })
    p.stderr!.on('data', d => console.log('[webkit]', String(d).trim().slice(0, 300)))
    let n = 0
    const rpc = (o: object) =>
        new Promise<any>(res => {
            const id = ++n
            waiting.set(id, res)
            p.stdin!.write(JSON.stringify({ id, ...o }) + '\n')
            setTimeout(() => res({ id, error: 'rpc timeout' }), 20_000)
        })
    return { rpc, stop: () => p.kill('SIGKILL') }
}

// ---- main ------------------------------------------------------------------------------------------
let closeChrome = () => {}
async function main() {
    rmSync(VAULT, { recursive: true, force: true })
    mkdirSync(join(VAULT, '.mods'), { recursive: true })
    mkdirSync(OUT, { recursive: true })
    writeFileSync(join(VAULT, 'Alpha.md'), `---\nupdated: ${DAY}\n---\n# Alpha\n\nalpha body words here\n`)
    writeFileSync(join(VAULT, 'Beta.md'), '# beta\n\nbeta body\n')
    writeFileSync(join(VAULT, 'Stamp.md'), '# stamp\n\nhello\n')
    for (const id of ['word-count', 'quick-capture', 'save-stamp', 'thrower', 'hanger']) cpSync(join(FIX, id), join(VAULT, '.mods', id), { recursive: true })
    // the sixth, deliberately broken: a bad permission, a bad command id, an unknown key
    mkdirSync(join(VAULT, '.mods', 'broken'), { recursive: true })
    writeFileSync(
        join(VAULT, '.mods', 'broken', 'mod.json'),
        JSON.stringify({ id: 'broken', name: 'Broken', description: 'Fails its check', version: '1', entry: 'index.js', permissions: ['fly'], adds: { commands: [{ id: 'Bad Id', label: 'x' }] }, extra: 1 }, null, 4),
    )
    writeFileSync(join(VAULT, '.mods', 'broken', 'index.js'), '')
    writeFileSync(join(VAULT, '.settings'), 'embeddings:\n  enabled: false\n')

    const env = { ...baseEnv, BISMUTH_VAULT: VAULT, BISMUTH_MEMORY: join(VAULT, '.daemon/memory') }
    procs.push(spawn('bun', [join(ROOT, 'core/src/server.ts'), '--port', String(CORE), '--vault', VAULT, '--memory', join(VAULT, '.daemon/memory')], { env, stdio: ['ignore', 'inherit', 'inherit'] }))
    procs.push(spawn('bun', ['x', 'vite', '--port', String(VITE), '--strictPort'], { cwd: join(ROOT, 'app'), env: { ...env, VITE_OWNER_TOKEN: TOKEN, VITE_API_BASE: API }, stdio: ['ignore', 'ignore', 'inherit'] }))
    for (let i = 0; i < 90; i++) {
        try {
            if ((await fetch(`${API}/tree`, { headers: { 'X-Bismuth-Token': TOKEN } })).ok && (await fetch(`http://localhost:${VITE}/`)).ok) break
        } catch {}
        await Bun.sleep(1000)
    }

    const chrome = await launchChrome({ label: 'modsE2E', width: 1400, height: 900 })
    closeChrome = () => chrome.close()
    const cdp = chrome.page
    const ev = async (expr: string) => {
        const r = await cdp('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true })
        if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 300))
        return r.result.value
    }
    const shot = async (name: string) => {
        const r = await cdp('Page.captureScreenshot', { format: 'png' })
        const f = join(OUT, `${name}.png`)
        writeFileSync(f, Buffer.from(r.data, 'base64'))
        return f
    }
    const mouse = async (x: number, y: number) => {
        await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
        await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 })
        await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 })
    }
    const center = (sel: string) => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height } })()`)
    const clickSel = async (sel: string) => {
        const c = await center(sel)
        if (!c) throw new Error('no element ' + sel)
        await mouse(c.x, c.y)
    }
    const key = async (k: string, code: number, modifiers = 0) => {
        await cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: k, code: k, windowsVirtualKeyCode: code, modifiers })
        await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code: k, windowsVirtualKeyCode: code, modifiers })
    }
    const body = () => ev('document.body.innerText') as Promise<string>
    /** The palette's rows for a query, then closed. */
    const palette = async (q: string) => {
        await key('p', 80, 4)
        await waitFor(() => ev(`!!document.querySelector('input[placeholder="commands"]')`), 5000)
        await cdp('Input.insertText', { text: q })
        await Bun.sleep(600)
        const t = await body()
        await key('Escape', 27)
        await Bun.sleep(300)
        return t
    }
    // frames: sandboxed, opaque origin; reach their DOM through an isolated world per frame
    // A sandboxed frame may live in its own process (an iframe target): then its frame id is its
    // target id, and commands go over a flattened session on the shared socket.
    const sessions = new Map<string, string>()
    let callId = 9_000_000
    const sessionCall = (sessionId: string, method: string, params: object = {}) =>
        new Promise<any>((res, rej) => {
            const id = ++callId
            const onMsg = (e: MessageEvent) => {
                const m = JSON.parse(String(e.data))
                if (m.id !== id) return
                chrome.ws.removeEventListener('message', onMsg)
                m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result)
            }
            chrome.ws.addEventListener('message', onMsg)
            chrome.ws.send(JSON.stringify({ id, sessionId, method, params }))
            setTimeout(() => rej(new Error('session call timeout')), 10_000)
        })
    const frameIds = async () => {
        const t = await cdp('Page.getFrameTree')
        const inProc = ((t.frameTree.childFrames ?? []) as any[]).map(f => f.frame.id as string)
        const targets = (await chrome.browser('Target.getTargets')).targetInfos as { targetId: string; type: string }[]
        return [...inProc, ...targets.filter(x => x.type === 'iframe').map(x => x.targetId)]
    }
    const inFrame = async (frameId: string, expr: string) => {
        const inTree = JSON.stringify((await cdp('Page.getFrameTree')).frameTree).includes(`"id":"${frameId}"`)
        if (inTree) {
            const w = await cdp('Page.createIsolatedWorld', { frameId, worldName: 'probe', grantUniveralAccess: true })
            const r = await cdp('Runtime.evaluate', { expression: expr, contextId: w.executionContextId, returnByValue: true, awaitPromise: true })
            if (r.exceptionDetails) throw new Error('frame: ' + JSON.stringify(r.exceptionDetails).slice(0, 200))
            return r.result.value
        }
        let sid = sessions.get(frameId)
        if (!sid) {
            sid = (await chrome.browser('Target.attachToTarget', { targetId: frameId, flatten: true })).sessionId as string
            sessions.set(frameId, sid)
        }
        const r = await sessionCall(sid, 'Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })
        if (r.exceptionDetails) throw new Error('frame: ' + JSON.stringify(r.exceptionDetails).slice(0, 200))
        return r.result.value
    }
    /** The frame whose text matches. */
    const findFrame = async (re: RegExp) => {
        for (const id of await frameIds()) {
            const t = await inFrame(id, 'document.body ? document.body.innerText : ""').catch(() => '')
            if (re.test(t)) return { id, text: t as string }
        }
        return null
    }
    const frameBox = async (frameId: string) => {
        await cdp('DOM.enable')
        await cdp('DOM.getDocument', { depth: 0 })
        const o = await cdp('DOM.getFrameOwner', { frameId })
        const b = await cdp('DOM.getBoxModel', { backendNodeId: o.backendNodeId })
        const q = b.model.content as number[]
        return { x: q[0]!, y: q[1]!, w: q[2]! - q[0]!, h: q[5]! - q[1]! }
    }
    const frameClick = async (frameId: string, sel: string) => {
        const r = await inFrame(frameId, `(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } })()`)
        if (!r) throw new Error('no element in frame ' + sel)
        const b = await frameBox(frameId)
        await mouse(b.x + r.x, b.y + r.y)
    }

    /** The palette command first (its own step, 4a); `open-tab ::mod:...` as the second path. */
    const openWordCount = async (record = false) => {
        const r = await run('mod:word-count:today')
        const viaPalette = await waitFor(() => findFrame(/edited today|changed today/), record ? 8000 : 3000)
        if (record) step('4a palette opens page', !!viaPalette, `run-command mod:word-count:today -> ${r}`)
        if (!viaPalette) await ui('open-tab', { content: '::mod:word-count:today', newTab: true })
        return r
    }

    await cdp('Page.enable')
    await cdp('Page.addScriptToEvaluateOnNewDocument', {
        source: `window.__toasts = new Set(); window.__loaded = Date.now(); setInterval(() => { for (const e of document.querySelectorAll('[class*="toast-pill"]')) window.__toasts.add(e.textContent.trim()) }, 50)`,
    })
    await cdp('Page.navigate', { url: `http://localhost:${VITE}/?api=${API}` })
    const booted = await waitFor(() => ev(`!document.getElementById('boot-splash') && !!document.querySelector('[data-shell-cell="main"]')`), 60_000, 500)
    console.log('[modsE2E] app booted:', !!booted, 'run-command reaches window:', await ui('run-command', { id: 'open-mods' }).catch(String))
    await Bun.sleep(1500)
    await ev(`document.querySelector('[data-shell-cell="main"]') ? 1 : 0`)

    // 1 + 2: the CLI, and the toasts of mods enabled while the page is open
    let listed: any[] = []
    await guard('1 cli', async () => {
        listed = modList()
        const ids = listed.map(m => m.id).sort()
        const broken = listed.find(m => m.id === 'broken')
        const five = ['hanger', 'quick-capture', 'save-stamp', 'thrower', 'word-count']
        const chk = cli('mod', 'check', 'broken')
        const enB = cli('mod', 'enable', 'broken')
        const enabled = five.map(id => ({ id, r: cli('mod', 'enable', id) }))
        const okAll = enabled.every(e => e.r.code === 0)
        const pass = ids.join() === ['broken', ...five].sort().join() && broken?.state === 'invalid' && (broken?.problems?.length ?? 0) > 0 && chk.code === 1 && enB.code === 1 && okAll && !listed.some(m => m.id !== 'broken' && m.state === 'invalid')
        step('1 cli', pass, `ids=${ids.join(',')} broken=${broken?.state}/${broken?.problems?.length} problems check=${chk.code} enable=${enB.code} five=${enabled.map(e => e.r.code).join('')} ${okAll ? '' : enabled.find(e => e.r.code !== 0)?.r.out.slice(0, 200)}`)
    })
    await guard('2 toasts', async () => {
        // one toast per mod, or a coalesced `N mods are on // a, b, c`: every mod's name (or id) appears across the toasts seen
        const mods: [string, string][] = [['Word count', 'word-count'], ['Quick capture', 'quick-capture'], ['Save stamp', 'save-stamp'], ['Thrower', 'thrower'], ['Hanger', 'hanger']]
        const norm = (t: string) => t.toLowerCase().replace(/-/g, ' ')
        const missingFrom = (got: string[]) => {
            const all = norm(got.filter(t => / (is|are) on\b/.test(t)).join(' | '))
            return mods.filter(([name]) => !all.includes(norm(name))).map(([name]) => name)
        }
        const seen = await waitFor(async () => {
            const got: string[] = await ev('[...window.__toasts]')
            return missingFrom(got).length === 0 ? got : null
        }, 20_000)
        const got: string[] = await ev('[...window.__toasts]')
        step('2 toasts', !!seen, seen ? `all five named across ${seen.length} toasts` : `missing: ${missingFrom(got).join(' | ')} | got: ${got.join(' | ').slice(0, 300)}`)
    })

    // 3: commands + toolbar
    await guard('3 commands', async () => {
        await waitFor(async () => ((await palette('quick capture')).toLowerCase().includes('quick capture: add') ? true : null), 20_000, 500)
        const inPalette = (await palette('quick capture')).toLowerCase().includes('quick capture: add')
        const lines0 = read('Inbox.md').split('\n').filter(Boolean).length
        const ctl = await waitFor(() => center('[aria-label="Add to inbox"], [title="Add to inbox"]'), 15_000)
        if (ctl) await mouse(ctl.x, ctl.y)
        const afterClick = await waitFor(() => (read('Inbox.md').split('\n').filter(Boolean).length > lines0 ? read('Inbox.md') : null), 15_000)
        const n1 = read('Inbox.md').split('\n').filter(Boolean).length
        const r = cli('app', 'run', 'mod:quick-capture:add')
        const afterCli = await waitFor(() => (read('Inbox.md').split('\n').filter(Boolean).length > n1 ? read('Inbox.md') : null), 15_000)
        step('3 commands', inPalette && !!ctl && !!afterClick && !!afterCli && /^- \d{4}-\d\d-\d\dT\d\d:\d\d captured$/m.test(read('Inbox.md')), `palette=${inPalette} control=${!!ctl} clickAppended=${!!afterClick} cliAppended=${!!afterCli} cliExit=${r.code} inbox=${JSON.stringify(read('Inbox.md').slice(0, 120))} ${r.code ? r.out.slice(0, 160) : ''}`)
    })

    // 4: page + widget
    await guard('4 page and widget', async () => {
        const pagePal = (await palette('word count')).toLowerCase().includes('word count: open today')
        const r = await openWordCount(true)
        const pageFrame = await waitFor(() => findFrame(/edited today/), 20_000)
        const tabTitled = await waitFor(() => ev(`[...document.querySelectorAll('*')].filter(e => e.children.length === 0 && e.textContent.trim() === 'today').length >= 2`), 5000)
        const widget = await waitFor(() => findFrame(/words in \d+ notes/), 20_000)
        const lists = !!pageFrame && /Alpha\.md/.test(pageFrame.text)
        const wbox = widget ? await frameBox(widget.id) : null
        const rowH = await ev(`(() => { const d = document.createElement('div'); d.style.cssText = 'position:absolute;visibility:hidden;height:var(--row-h)'; document.body.appendChild(d); const h = d.getBoundingClientRect().height; d.remove(); return h })()`)
        const tall = !!wbox && Math.abs(wbox.h - 4 * rowH) <= 0.6
        const wv = widget ? await inFrame(widget.id, `(() => { const g = el => { const s = getComputedStyle(el); return [s.getPropertyValue('--bg').trim(), s.getPropertyValue('--fg').trim()] }; return { html: g(document.documentElement), body: g(document.body) } })()`) : null
        const app = await ev(`(() => { const s = getComputedStyle(document.documentElement); return [s.getPropertyValue('--bg').trim(), s.getPropertyValue('--fg').trim()] })()`)
        const frameVars = wv && (wv.html[0] ? wv.html : wv.body)
        const sameVars = !!frameVars && !!app[0] && frameVars[0] === app[0] && frameVars[1] === app[1]
        await shot('4-page-and-widget')
        // click the link: the note opens
        let opened = false
        if (pageFrame) {
            await frameClick(pageFrame.id, '[data-mod-open="Alpha.md"]')
            opened = !!(await waitFor(() => ev(`!!document.querySelector('.cm-editor') && document.body.innerText.includes('alpha body words here')`), 15_000))
        }
        step('4 page and widget', pagePal && lists && tall && sameVars && opened && !!tabTitled, `paletteHasPage=${pagePal} run=${r.slice(0, 40)} paneTitled=${!!tabTitled} frameLists=${lists} widgetH=${wbox?.h} rowH=${rowH}x4=${4 * rowH} vars app=${JSON.stringify(app)} frame=${JSON.stringify(frameVars)} linkOpensNote=${opened}` + (pageFrame ? '' : ` DEBUG frames=${(await frameIds()).length} iframes=${await ev(`document.querySelectorAll('iframe').length`)} body=${JSON.stringify((await body()).replace(/\s+/g, ' ').slice(0, 300))} texts=${JSON.stringify(await Promise.all((await frameIds()).map(id => inFrame(id, 'document.documentElement.outerHTML').then((t: string) => t.slice(0, 200)).catch(String))))}`))
    })
    // 8 right after 4, while the page is still the visible tab: editing the entry file changes the open page with no reload
    await guard('8 live reload', async () => {
        await openWordCount()
        const before = await waitFor(() => findFrame(/edited today/), 15_000)
        const f = join(VAULT, '.mods', 'word-count', 'index.js')
        const loaded0 = await ev('window.__loaded')
        writeFileSync(f, readFileSync(f, 'utf8').replace('edited today', 'changed today'))
        const after = await waitFor(() => findFrame(/changed today/), 20_000)
        const noReload = (await ev('window.__loaded')) === loaded0
        step('8 live reload', !!before && !!after && !!noReload, `before=${!!before} after=${after?.text.replace(/\s+/g, ' ').slice(0, 60)} sameDocument=${noReload}`)
    })

    // 5: the save hook
    await guard('5 save hook', async () => {
        await ui('open-tab', { content: 'Stamp.md', newTab: true })
        await waitFor(() => ev(`document.querySelector('.cm-content')?.innerText.includes('hello')`), 15_000)
        await clickSel('.cm-content')
        await cdp('Input.insertText', { text: ' typed' })
        const stamped = await waitFor(() => (read('Stamp.md').includes(`updated: ${DAY}`) ? read('Stamp.md') : null), 25_000)
        const bytes1 = read('Stamp.md')
        const m1 = existsSync(join(VAULT, 'Stamp.md')) ? statSync(join(VAULT, 'Stamp.md')).mtimeMs : 0
        await Bun.sleep(1500)
        // a second save with no net edit: type a letter and take it back
        await cdp('Input.insertText', { text: 'x' })
        await key('Backspace', 8)
        await Bun.sleep(6000)
        const bytes2 = read('Stamp.md')
        const m2 = statSync(join(VAULT, 'Stamp.md')).mtimeMs
        step('5 save hook', !!stamped && /typed/.test(bytes1) && bytes1 === bytes2 && (bytes1.match(/updated:/g) ?? []).length === 1, `stamped=${!!stamped} identical=${bytes1 === bytes2} updatedCount=${(bytes1.match(/updated:/g) ?? []).length} rewritten=${m2 !== m1} disk1=${JSON.stringify(bytes1.slice(0, 90))} disk2=${JSON.stringify(bytes2.slice(0, 90))}`)
    })

    // 6: a mod that throws
    await guard('6 throw', async () => {
        const before = (await palette('thrower')).toLowerCase().includes('thrower: go')
        await run('mod:thrower:go')
        const toast = await waitFor(async () => ((await ev('[...window.__toasts]')) as string[]).find(t => t.startsWith('Thrower was switched off')), 15_000)
        const crashed = await waitFor(() => (modOf('thrower')?.state === 'crashed' ? modOf('thrower') : null), 15_000)
        const settings = read('.settings')
        const gone = !(await palette('thrower')).toLowerCase().includes('thrower: go')
        step('6 throw', before && toast === 'Thrower was switched off // it threw: boom' && crashed?.lastFault?.kind === 'threw' && /thrower:\s*false/.test(settings) && gone, `inPaletteBefore=${before} toast=${JSON.stringify(toast)} state=${crashed?.state} fault=${JSON.stringify(crashed?.lastFault)} settings=${JSON.stringify(settings.replace(/\n/g, ' ').slice(0, 120))} goneFromPalette=${gone}`)
    })

    // 7: a mod that hangs; the app keeps responding
    await guard('7 hang', async () => {
        await ui('split-pane', { content: 'Beta.md', side: 'right' })
        await waitFor(() => ev(`[...document.querySelectorAll('.cm-content')].some(e => e.innerText.includes('beta body'))`), 15_000)
        await ev(`window.__r = { n: 0, max: 0, last: performance.now() }; (function f(t) { const g = t - window.__r.last; if (g > window.__r.max) window.__r.max = g; window.__r.last = t; window.__r.n++; requestAnimationFrame(f) })(performance.now()); 1`)
        const tag = (text: string) => `[...document.querySelectorAll('.cm-content')].find(e => ${text ? '' : '!'}e.innerText.includes('beta body'))`
        await ev(`${tag('')}.dispatchEvent(new Event('x')); 1`)
        // focus the pane that does not hold beta, then run the hanging command
        const other = await ev(`(() => { const e = ${tag('')}; if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.left + 20, y: r.top + 10 } })()`)
        if (other) await mouse(other.x, other.y)
        await ev('window.__r.max = 0; 1')
        const t0 = Date.now()
        await run('mod:hanger:spin')
        await Bun.sleep(1500)
        const n1 = await ev('window.__r.n')
        await Bun.sleep(1500)
        const n2 = await ev('window.__r.n')
        // a click in the other pane takes effect while the worker spins
        const beta = await ev(`(() => { const e = ${tag('beta')}; if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.left + 20, y: r.top + 10 } })()`)
        let focusedMs = -1
        if (beta) {
            const c0 = Date.now()
            await mouse(beta.x, beta.y)
            const ok = await waitFor(() => ev(`document.activeElement === (${tag('beta')})`), 200, 10)
            focusedMs = ok ? Date.now() - c0 : -1
        }
        const hung = await waitFor(() => (modOf('hanger')?.state === 'crashed' ? modOf('hanger') : null), MOD_HANG_MS + MOD_PING_MS + 5000, 200)
        const elapsed = Date.now() - t0
        const maxGap = await ev('Math.round(window.__r.max)')
        console.log(`[modsE2E] reading: longest frame gap while the worker spun = ${maxGap} ms (${n2 - n1} frames in 1.5 s)`)
        step('7 hang', hung?.lastFault?.kind === 'hung' && elapsed <= MOD_HANG_MS + MOD_PING_MS && n2 - n1 >= 30 && focusedMs >= 0, `state=${hung?.state} fault=${JSON.stringify(hung?.lastFault)} afterRun=${elapsed}ms limit=${MOD_HANG_MS + MOD_PING_MS}ms rafAdvanced=${n2 - n1} otherPaneClickFocusedIn=${focusedMs}ms longestFrameGap=${maxGap}ms`)
    })

    // 9: the mods page
    await guard('9 mods page', async () => {
        await run('open-mods')
        await waitFor(() => ev(`document.querySelectorAll('[data-mod]').length >= 6`), 15_000)
        const rows: Record<string, string> = await ev(`Object.fromEntries([...document.querySelectorAll('[data-mod]')].map(r => [r.getAttribute('data-mod'), r.innerText.replace(/\\s+/g, ' ').trim()]))`)
        const list = modList()
        const probs = (list.find(m => m.id === 'broken')?.problems ?? []) as { path: string; message: string }[]
        const SEP = '\\s*\\/\\/\\s*'
        const hm = (id: string, re: RegExp) => re.test(rows[id] ?? '')
        const checks: Record<string, boolean> = {
            six: Object.keys(rows).length === 6,
            qc: hm('quick-capture', new RegExp(['on','adds: 1 command, 1 toolbar control','may touch: read notes, write notes, run app commands'].join(SEP))),
            wc: hm('word-count', new RegExp(['on','adds: 1 page, 1 widget','may touch: read notes'].join(SEP))),
            ss: hm('save-stamp', new RegExp(['on','adds: note-save hook','may touch: read notes, write notes'].join(SEP))),
            thrower: hm('thrower', new RegExp(['crashed','adds: 1 command','may touch: nothing outside itself.*switched off at \\d\\d:\\d\\d','it threw during command go: boom'].join(SEP))),
            hanger: hm('hanger', new RegExp(['crashed','adds: 1 command','may touch: nothing outside itself.*switched off at \\d\\d:\\d\\d','it stopped answering during command spin'].join(SEP))),
            broken: hm('broken', /invalid/) && probs.length > 0 && probs.every(p => (rows.broken ?? '').includes(`${p.path}: ${p.message}`)),
        }
        const readout = await ev(`(() => { const t = document.body.innerText.replace(/\\s+/g, ' '); const m = t.match(/\\d+ mods? ?\\/\\/ ?\\d+ on/); return m ? m[0] : null })()`)
        const page = await ev(`(() => { const p = document.querySelector('[data-testid="mods-page"]'); return p ? p.innerText : '' })()`)
        let stripped: string = page
        for (const m of list) for (const s of [m.name, m.description]) stripped = stripped.split(s).join('')
        const upper = stripped.match(/[A-Z]/g)
        checks.readout = (readout ?? '').replace(/\s+/g, '') === '6mods//3on'
        checks.noUpper = !upper
        await shot('9-mods-page')
        // switching thrower back on clears its fault line
        await clickSel('[data-mod="thrower"] [role="switch"]')
        const cleared = await waitFor(async () => {
            const t = (await ev(`document.querySelector('[data-mod="thrower"]')?.innerText ?? ''`)) as string
            return /^Thrower\s+thrower[\s\S]*\bon\b/.test(t.replace(/\s+/g, ' ')) && !/switched off at/.test(t) ? t : null
        }, 10_000)
        checks.switchOn = !!cleared && modOf('thrower')?.state === 'on'
        const bad = Object.entries(checks).filter(([, v]) => !v).map(([k]) => k)
        step('9 mods page', bad.length === 0, bad.length ? `failed: ${bad.join(',')} readout=${readout} upper=${upper?.join('').slice(0, 20)} rows=${JSON.stringify(rows).slice(0, 900)}` : `rows=6 readout=${readout}`)
    })
    chrome.close()

    // 10: the CSP probe over the production build (it builds app/dist)
    await guard('10 csp', async () => {
        const r = spawnSync('perl', [WATCHDOG, '900', 'bun', join(ROOT, 'bench', 'cspProbe.ts')], { encoding: 'utf8', timeout: 920_000, cwd: ROOT, env: { ...process.env, BROWSER: 'none' } })
        const text = (r.stdout ?? '') + (r.stderr ?? '')
        writeFileSync(join(OUT, '10-csp.log'), text)
        const modMounted = /mounted\s+mod page/.test(text)
        const zero = /\[csp\] violations: 0/.test(text)
        step('10 csp', r.status === 0 && modMounted && zero, `exit=${r.status} modPageMounted=${modMounted} violations0=${zero} ${r.status === 0 ? '' : text.split('\n').filter(l => /MISSING|violations|^  - /.test(l)).slice(0, 5).join(' | ')}`)
    })

    // 11: native WebKit, off-screen
    await guard('11 webkit', async () => {
        // fresh mod state: the vault copy of word-count back to the fixture, hanger switched on again
        cpSync(join(FIX, 'word-count'), join(VAULT, '.mods', 'word-count'), { recursive: true })
        cli('mod', 'enable', 'hanger')
        cli('mod', 'enable', 'word-count')
        const conf = JSON.parse(readFileSync(join(ROOT, 'app/src-tauri/tauri.conf.json'), 'utf8'))
        const policy = effectivePolicy({ ...conf.app?.security }, readFileSync(join(ROOT, 'app/dist/index.html'), 'utf8'))
        const probe = await startProbe(policy)
        const js = async (expr: string, cmd = 'js') => (await probe.rpc({ cmd, js: expr })).result
        const notes: string[] = []
        const up = await waitFor(() => js(`!document.getElementById('boot-splash') && !!document.querySelector('[data-shell-cell="main"]')`), 60_000, 500)
        notes.push(`appBooted=${!!up}`)
        await Bun.sleep(1500)
        const o = await ui('open-tab', { content: '::mod:word-count:today', newTab: true })
        notes.push(`open=${o.slice(0, 30)}`)
        let fid = ''
        const painted = await waitFor(async () => {
            const f = await probe.rpc({ cmd: 'frame', match: 'edited today' })
            if (f.result?.have) fid = f.result.fid
            return f.result?.have ? f.result.text : null
        }, 30_000, 500)
        const booted = await js(`document.querySelector('iframe[data-testid="mod-frame"]')?.getAttribute('data-booted')`)
        notes.push(`frameBooted=${booted} painted=${!!painted}${painted ? '' : ' frameDebug=' + JSON.stringify(((await probe.rpc({ cmd: 'frame', match: '@@' })).result?.text ?? 'no frame message').replace(/\\s+/g, ' ').slice(0, 500))}`)
        let roundTrip = false
        if (painted) {
            await probe.rpc({ cmd: 'frameJs', fid, js: `window.__probeClick('[data-mod-action="bump"]')` })
            roundTrip = !!(await waitFor(async () => {
                const f = await probe.rpc({ cmd: 'frame', match: 'clicks: 1' })
                return /clicks: 1/.test(f.result?.text ?? '') ? true : null
            }, 15_000, 300))
        }
        notes.push(`actionRoundTrip=${roundTrip}`)
        // the hang: the mod is switched off while this process's own main-thread timer keeps firing
        await probe.rpc({ cmd: 'ticks' })
        const t0 = Date.now()
        await run('mod:hanger:spin')
        const t1 = (await probe.rpc({ cmd: 'ticks' })).result
        await Bun.sleep(2000)
        const t2 = (await probe.rpc({ cmd: 'ticks' })).result
        const hung = await waitFor(() => (modOf('hanger')?.state === 'crashed' ? modOf('hanger') : null), MOD_HANG_MS + MOD_PING_MS + 8000, 250)
        const t3 = (await probe.rpc({ cmd: 'ticks' })).result
        const csp = await js('window.__csp.length')
        const frameNow = (await probe.rpc({ cmd: 'frame', match: 'edited today' })).result?.text ?? painted
        const frameV = ((frameNow ?? '') as string).split(' @@ ')[2]?.trim() ?? ''
        notes.push(`hanger=${hung?.state}/${hung?.lastFault?.kind} after=${Date.now() - t0}ms swiftTicks+${t2?.ticks}(2s)+${t3?.ticks}(rest) longestTimerGap=${Math.round(Math.max(t1?.maxGapMs ?? 0, t2?.maxGapMs ?? 0, t3?.maxGapMs ?? 0))}ms cspViolations=${csp} frameViolations=${JSON.stringify(frameV)}`)
        probe.stop()
        const ticking = (t2?.ticks ?? 0) > 20
        step('11 webkit', !!up && !!painted && booted === 'true' && roundTrip && hung?.lastFault?.kind === 'hung' && ticking && csp === 0 && frameV === '', notes.join(' '))
    })

    console.log('\n[modsE2E] summary')
    const names = ['1 cli', '2 toasts', '3 commands', '4 page and widget', '5 save hook', '6 throw', '7 hang', '8 live reload', '9 mods page', '10 csp', '11 webkit']
    for (const n of names) {
        const r = results.get(n)
        console.log(`${r ? (r.pass ? 'PASS' : 'FAIL') : 'FAIL (did not run)'} ${n}`)
        if (!r) results.set(n, { pass: false, note: 'did not run' })
    }
}

for (const sig of ['SIGINT', 'SIGTERM', 'SIGALRM', 'SIGHUP'] as const)
    process.on(sig, () => {
        closeChrome()
        procs.forEach(p => p.kill('SIGKILL'))
        process.exit(1)
    })

try {
    await main()
} catch (e) {
    step('probe error', false, String(e))
} finally {
    closeChrome()
    procs.forEach(p => p.kill('SIGKILL'))
    mkdirSync(OUT, { recursive: true })
    writeFileSync(join(OUT, 'summary.json'), JSON.stringify([...results].map(([step, r]) => ({ step, ...r })), null, 2))
    process.exit([...results.values()].every(r => r.pass) && results.size >= 11 ? 0 : 1)
}
