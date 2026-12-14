// bench/cspProbe.ts — proves the desktop app's content security policy against the production build.
//
// The policy under test is the one in app/src-tauri/tauri.conf.json (`app.security.csp`), served as a
// `Content-Security-Policy` response header on every file of app/dist. The desktop window cannot be
// launched unattended, so this is the proof: it loads the shell in headless Chrome, opens a note, a
// base, a sheet, a terminal, a chat, a PDF, the graph page and a few more pages, and collects every
// CSP violation (the document's `securitypolicyviolation` events plus Chrome's own "Refused to ..."
// log entries, which also cover workers and wasm compilation). Any violation exits 1.
//
// WHAT IT EMULATES OF TAURI. At build time Tauri hashes each inline <script> of the frontend's HTML
// into `script-src`, and (unless `dangerousDisableAssetCspModification` lists `style-src`) hashes each
// inline <style> into `style-src`. A hash or nonce in a source list turns `'unsafe-inline'` off, so
// this probe applies the same rewrite, and a policy that loses its inline styles to it fails here too.
// What it cannot emulate is the `tauri://localhost` origin: `'self'` is http://localhost:6337 here, so
// core's http/ws origins (:6338) must be listed on their own, exactly as they must be in the app.
//
// Ports: 6337 serves app/dist, 6338 runs core. Run: `bun bench/cspProbe.ts [--no-build] [--csp "<policy>"]`.
// Every Chrome and server it starts is stopped on every exit path.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import {
    copyFileSync,
    cpSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    rmSync,
    writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, normalize } from 'node:path'
import { launchChrome } from './chromeSession'

const ROOT = join(import.meta.dir, '..')
const DIST = join(ROOT, 'app', 'dist')
const WEB_PORT = 6337
const CORE_PORT = 6338
const WEB = `http://localhost:${WEB_PORT}`
const CORE = `http://localhost:${CORE_PORT}`

const argv = process.argv.slice(2)
const argValue = (flag: string): string | undefined => {
    const i = argv.indexOf(flag)
    return i >= 0 ? argv[i + 1] : undefined
}

type TauriSecurity = {
    csp?: string | Record<string, string | string[]> | null
    dangerousDisableAssetCspModification?: boolean | string[]
}

/** Tauri accepts the policy as a string or as a directive map; both become one header value. */
export function cspToString(csp: TauriSecurity['csp']): string {
    if (!csp) return ''
    if (typeof csp === 'string') return csp
    return Object.entries(csp)
        .map(([dir, src]) => `${dir} ${Array.isArray(src) ? src.join(' ') : src}`.trim())
        .join('; ')
}

/** Tauri's rewrite: add `hashes` to the policy's `directive` source list (creating it from
 *  `default-src` when absent is Tauri's own behaviour; here the policy always names the directive). */
export function addHashes(policy: string, directive: string, hashes: string[]): string {
    if (hashes.length === 0) return policy
    const parts = policy.split(';').map(p => p.trim()).filter(Boolean)
    const at = parts.findIndex(p => p.split(/\s+/)[0] === directive)
    if (at < 0) parts.push(`${directive} ${hashes.join(' ')}`)
    else parts[at] = `${parts[at]} ${hashes.join(' ')}`
    return parts.join('; ')
}

/** `'sha256-…'` sources for every inline element of `tag` in an HTML document. */
export function inlineHashes(html: string, tag: 'script' | 'style'): string[] {
    const re = new RegExp(`<${tag}(?![^>]*\\bsrc=)[^>]*>([\\s\\S]*?)</${tag}>`, 'gi')
    return [...html.matchAll(re)].map(
        m => `'sha256-${createHash('sha256').update(m[1].replace(/\r\n/g, '\n')).digest('base64')}'`,
    )
}

/** The header value the probe serves: the configured policy plus Tauri's hash injection. */
export function effectivePolicy(security: TauriSecurity, indexHtml: string): string {
    let policy = cspToString(security.csp)
    const off = security.dangerousDisableAssetCspModification
    const modifies = (dir: string) => !(off === true || (Array.isArray(off) && off.includes(dir)))
    if (modifies('script-src')) policy = addHashes(policy, 'script-src', inlineHashes(indexHtml, 'script'))
    if (modifies('style-src')) policy = addHashes(policy, 'style-src', inlineHashes(indexHtml, 'style'))
    return policy
}

if (import.meta.main) await main()

async function main(): Promise<void> {
    const cleanups: Array<() => void> = []
    const done = (code: number): never => {
        for (const c of cleanups.reverse()) {
            try {
                c()
            } catch {
                /* best effort */
            }
        }
        process.exit(code)
    }
    process.on('SIGINT', () => done(130))
    process.on('SIGTERM', () => done(143))

    // ── 1. build ────────────────────────────────────────────────────────────────────────────────
    if (!argv.includes('--no-build')) {
        console.log('[csp] building app/dist …')
        const b = spawnSync('bun', ['run', 'build'], {
            cwd: join(ROOT, 'app'),
            stdio: 'ignore',
            env: { ...process.env, BROWSER: 'none' },
        })
        if (b.status !== 0) {
            console.error('[csp] build failed')
            done(2)
        }
    }
    if (!existsSync(join(DIST, 'index.html'))) {
        console.error('[csp] app/dist/index.html missing; run without --no-build')
        done(2)
    }

    // ── 2. the policy ───────────────────────────────────────────────────────────────────────────
    const conf = JSON.parse(readFileSync(join(ROOT, 'app/src-tauri/tauri.conf.json'), 'utf8'))
    const security: TauriSecurity = { ...conf.app?.security }
    const override = argValue('--csp')
    if (override) security.csp = override
    const indexHtml = readFileSync(join(DIST, 'index.html'), 'utf8')
    const policy = effectivePolicy(security, indexHtml)
    if (!policy) {
        console.error('[csp] no policy configured (app.security.csp is null)')
        done(2)
    }
    console.log(`[csp] policy:\n${policy.split(';').map(p => '  ' + p.trim()).join(';\n')}\n`)

    // ── 3. a temp vault + core on :6338 ─────────────────────────────────────────────────────────
    const tmp = mkdtempSync(join(tmpdir(), 'bismuth-csp-'))
    cleanups.push(() => rmSync(tmp, { recursive: true, force: true }))
    const vault = join(tmp, 'vault')
    const memory = join(tmp, 'memory')
    const home = join(tmp, 'home')
    for (const d of [vault, memory, home]) mkdirSync(d, { recursive: true })
    const png = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
        'base64',
    )
    writeFileSync(join(vault, 'pic.png'), png)
    writeFileSync(join(vault, 'clip.mp4'), 'not really a video')
    writeFileSync(join(vault, 'clip.mp3'), 'not really audio')
    writeFileSync(join(vault, 'viz.html'), '<!doctype html><title>viz</title><p>embedded html</p>')
    copyFileSync(join(ROOT, 'cli/test/fixtures/ocr-watermark-scan.pdf'), join(vault, 'doc.pdf'))
    writeFileSync(
        join(vault, 'note.md'),
        [
            '---',
            'tags: [probe]',
            '---',
            '# CSP probe note',
            '',
            'Some **bold** text with a [[other]] link, math $x^2 + y^2$ and <span style="color:red">styled html</span>.',
            '',
            '```ts',
            'const a: number = 1',
            '```',
            '',
            '![[pic.png]]',
            '',
            '![remote](https://example.com/remote.png)',
            '',
            '![[viz.html]]',
            '',
            '![[clip.mp4]]',
            '',
            '![[clip.mp3]]',
            '',
            '- [ ] a task [due 2026-12-01]',
            '',
            Array.from({ length: 40 }, () => 'The quick brown fox jumps over the lazy dog while the committee reviews the quarterly budget.').join(' '),
            '',
        ].join('\n'),
    )
    writeFileSync(join(vault, 'other.md'), '# other\n\nsome export text with math $x^2$\n')
    // Its filter is an expression, which vega compiles with `new Function` unless it is told not to.
    writeFileSync(
        join(vault, 'plot.md'),
        [
            '```vega-lite',
            'data: {values: [{a: x, b: 1}, {a: y, b: 3}]}',
            'transform: [{filter: datum.b > 0}]',
            'mark: bar',
            'encoding: {x: {field: a, type: nominal}, y: {field: b, type: quantitative}}',
            '```',
            '',
        ].join('\n'),
    )
    writeFileSync(
        join(vault, 'Books.base.jsonl'),
        [
            JSON.stringify({ type: 'base', view: 'table', columns: ['title', 'rating'] }),
            JSON.stringify({ title: 'Capital', rating: 4 }),
            JSON.stringify({ title: 'Walden', rating: 5 }),
            '',
        ].join('\n'),
    )
    writeFileSync(join(vault, 'Sheet.sheet'), '')
    // A mod surface: word-count, switched on, so its worker, frame and view run under the policy.
    cpSync(join(ROOT, 'bench', 'mods', 'word-count'), join(vault, '.mods', 'word-count'), { recursive: true })
    writeFileSync(join(vault, '.settings'), 'mods:\n  word-count: true\n')

    const token = randomBytes(32).toString('hex')
    const coreProc: ChildProcess = spawn(
        'bun',
        [join(ROOT, 'core/src/server.ts'), '--vault', vault, '--memory', memory, '--port', String(CORE_PORT)],
        {
            cwd: ROOT,
            stdio: 'ignore',
            env: {
                ...process.env,
                HOME: home,
                BROWSER: 'none',
                BISMUTH_OWNER_TOKEN: token,
                BISMUTH_GCAL_DIR: join(tmp, 'gcal'),
            },
        },
    )
    cleanups.push(() => coreProc.kill('SIGKILL'))

    // ── 4. serve app/dist with the policy header ────────────────────────────────────────────────
    const web = Bun.serve({
        port: WEB_PORT,
        hostname: 'localhost',
        async fetch(req) {
            const path = decodeURIComponent(new URL(req.url).pathname)
            const rel = normalize(path).replace(/^([/\\])+/, '')
            let file = Bun.file(join(DIST, rel))
            if (rel === '' || rel.startsWith('..') || !(await file.exists())) file = Bun.file(join(DIST, 'index.html'))
            return new Response(file, {
                headers: { 'Content-Security-Policy': policy, 'Cache-Control': 'no-store' },
            })
        },
    })
    cleanups.push(() => web.stop(true))

    for (let i = 0; i < 120; i++) {
        const up = await fetch(`${CORE}/ui/windows`, { headers: { 'X-Bismuth-Token': token } }).then(
            r => r.ok,
            () => false,
        )
        if (up) break
        if (i === 119) {
            console.error(`[csp] core never answered on :${CORE_PORT}`)
            done(2)
        }
        await Bun.sleep(500)
    }

    // ── 5. Chrome, with violation collection ────────────────────────────────────────────────────
    const chrome = await launchChrome({ label: 'csp', width: 1500, height: 950 })
    cleanups.push(() => chrome.close())
    const violations = new Map<string, string>()
    let frameSessions = 0
    const pageErrors: string[] = [] // console errors and uncaught exceptions: context, never a verdict
    const record = (key: string, text: string) => {
        if (!violations.has(key)) violations.set(key, text)
    }
    chrome.ws.addEventListener('message', e => {
        const m = JSON.parse(String(e.data))
        if (m.method === 'Target.attachedToTarget') {
            // a sandboxed iframe (a mod frame) and a worker (a mod's code) are their own targets:
            // enable their logs so their violations count too
            const type = m.params.targetInfo?.type
            if (type === 'iframe' || type === 'worker') {
                chrome.ws.send(JSON.stringify({ id: 900000 + frameSessions++, sessionId: m.params.sessionId, method: 'Log.enable' }))
            }
        } else if (m.method === 'Log.entryAdded') {
            const t: string = (m.params.entry.text ?? '').replace(/data:[^'"\s]{40,}/g, 'data:…')
            if (/Content Security Policy|Refused to/i.test(t)) record('log:' + t.slice(0, 200), t)
        } else if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
            pageErrors.push(m.params.args.map((a: { value?: string; description?: string }) => a.value ?? a.description ?? '').join(' ').slice(0, 240))
        } else if (m.method === 'Runtime.exceptionThrown') {
            pageErrors.push(String(m.params.exceptionDetails?.exception?.description ?? m.params.exceptionDetails?.text).slice(0, 240))
            const t: string = m.params.exceptionDetails?.exception?.description ?? m.params.exceptionDetails?.text ?? ''
            if (/Content Security Policy/i.test(t)) record('exc:' + t.slice(0, 200), t)
        }
    })
    await chrome.page('Log.enable')
    await chrome.page('Target.setAutoAttach', { autoAttach: true, flatten: true, waitForDebuggerOnStart: false })
    await chrome.page('Page.enable')
    await chrome.page('Page.addScriptToEvaluateOnNewDocument', {
        // What Tauri's initialization script sets in the app, plus the violation collector.
        source: `
            window.__BISMUTH_API__ = ${JSON.stringify(CORE)};
            window.__BISMUTH_OWNER_TOKEN__ = ${JSON.stringify(token)};
            window.__csp = [];
            document.addEventListener('securitypolicyviolation', e => window.__csp.push(
                e.effectiveDirective + ' blocked ' + e.blockedURI + ' @ ' + e.sourceFile + ':' + e.lineNumber));
        `,
    })
    const evalJs = async (expression: string) =>
        (await chrome.page('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result?.value

    await chrome.page('Page.navigate', { url: WEB + '/' })
    let booted = false
    for (let i = 0; i < 80 && !booted; i++) {
        await Bun.sleep(500)
        booted = !!(await evalJs(
            `!document.getElementById('boot-splash') && !!document.querySelector('#root *')`,
        ))
    }

    // ── 6. surfaces ─────────────────────────────────────────────────────────────────────────────
    type Surface = { name: string; open: string | 'chat'; mounted: string; settleMs?: number }
    const surfaces: Surface[] = [
        { name: 'note', open: 'note.md', mounted: '.cm-editor' },
        { name: 'plot', open: 'plot.md', mounted: '[data-diagram="vega-lite"] svg' },
        { name: 'base', open: 'Books.base.jsonl', mounted: 'table, [role=table], [role=grid]' },
        { name: 'sheet', open: 'Sheet.sheet', mounted: '[class*=univer]', settleMs: 5000 },
        { name: 'terminal', open: `::term:${randomUUID()}`, mounted: '.xterm', settleMs: 3000 },
        { name: 'chat', open: 'chat', mounted: 'textarea, [contenteditable=true]' },
        { name: 'pdf', open: 'doc.pdf', mounted: 'canvas', settleMs: 5000 },
        { name: 'image', open: 'pic.png', mounted: 'img' },
        { name: 'graph', open: '::graph', mounted: 'canvas', settleMs: 4000 },
        { name: 'export', open: '::export:other.md', mounted: '[class*=export-pdf] canvas, [class*=export-frame], [data-export-sheet]', settleMs: 6000 },
        { name: 'daemon', open: '::daemon', mounted: '#root *' },
        {
            name: 'mod page',
            open: '::mod:word-count:today',
            mounted: 'iframe[data-testid="mod-frame"][data-booted="true"]',
            settleMs: 3000,
        },
    ]
    const results: Array<{ name: string; mounted: boolean; note: string }> = []
    if (!booted) results.push({ name: 'shell', mounted: false, note: 'app never left the boot splash' })
    else results.push({ name: 'shell', mounted: true, note: 'boot splash dismissed' })

    for (const s of surfaces) {
        if (!booted) break
        let note = ''
        if (s.open === 'chat') {
            await chrome.page('Input.dispatchMouseEvent', { type: 'mousePressed', x: 700, y: 500, button: 'left', clickCount: 1 })
            await chrome.page('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 700, y: 500, button: 'left', clickCount: 1 })
            const key = { key: 'C', code: 'KeyC', windowsVirtualKeyCode: 67, modifiers: 12 }
            await chrome.page('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...key })
            await chrome.page('Input.dispatchKeyEvent', { type: 'keyUp', ...key })
            note = 'Cmd+Shift+C'
        } else {
            const r = await fetch(`${CORE}/ui/command`, {
                method: 'POST',
                headers: { 'X-Bismuth-Token': token, 'Content-Type': 'application/json' },
                body: JSON.stringify({ action: 'open-tab', args: { content: s.open, newTab: true } }),
            })
            note = `open-tab ${s.open} -> ${r.status}`
            if (!r.ok) note += ' ' + (await r.text()).slice(0, 120)
        }
        let mounted = false
        const deadline = Date.now() + (s.settleMs ?? 2500) + 6000
        while (Date.now() < deadline && !mounted) {
            await Bun.sleep(500)
            mounted = !!(await evalJs(`!!document.querySelector(${JSON.stringify(s.mounted)})`))
        }
        await Bun.sleep(s.settleMs ?? 1500)
        if (!mounted)
            note += ` | dom: ${await evalJs(`[...document.querySelectorAll('[class*=export], [class*=preview]')].map(e => e.tagName.toLowerCase() + '.' + String(e.className).slice(0, 40)).slice(0, 14).join(' ')`)}`
        if (!mounted)
            note += ` | html: ${await evalJs(`(document.querySelector('[class*=export-pdf]')?.outerHTML ?? '').replace(/\\s+/g, ' ').slice(0, 500)`)}`
        if (!mounted)
            note += ` | body: ${String(await evalJs('document.body.innerText.slice(0, 160)')).replace(/\s+/g, ' ')}`
        results.push({ name: s.name, mounted, note })
    }

    let detectAiOutcome = ''
    if (argv.includes('--detect-ai')) {
        // Opt-in: the "Detect AI" command loads transformers.js, which fetches its model from the hub
        // and its onnxruntime wasm from a CDN. Not one of the pass/fail surfaces; shows what it needs.
        const post = (action: string, args: object) =>
            fetch(`${CORE}/ui/command`, {
                method: 'POST',
                headers: { 'X-Bismuth-Token': token, 'Content-Type': 'application/json' },
                body: JSON.stringify({ action, args }),
            }).then(async r => `${r.status} ${(await r.text()).slice(0, 100)}`)
        await post('open-tab', { content: 'note.md', newTab: true })
        await Bun.sleep(2000)
        console.log('[csp] detect-ai:', await post('run-command', { id: 'detect-ai' }))
        // The command's reply times out long before it ends; its outcome is the toast it leaves.
        const until = Date.now() + Number(argValue('--detect-ai-wait') ?? 15000)
        while (Date.now() < until && !detectAiOutcome) {
            await Bun.sleep(1000)
            detectAiOutcome = String(
                (await evalJs(
                    `(document.body.innerText.match(/AI-likelihood[^\\n]*|AI detection failed[^\\n]*|Not enough text[^\\n]*/) || [''])[0]`,
                )) ?? '',
            )
        }
        console.log('[csp] detect-ai outcome:', detectAiOutcome || 'no result before the wait ended')
    }

    const inPage: string[] = (await evalJs('window.__csp')) ?? []
    for (const v of inPage) record('ev:' + v, v)

    // ── 7. report ───────────────────────────────────────────────────────────────────────────────
    console.log('[csp] surfaces:')
    for (const r of results) console.log(`  ${r.mounted ? 'mounted ' : 'MISSING '} ${r.name.padEnd(9)} ${r.note}`)
    console.log(`\n[csp] violations: ${violations.size}`)
    for (const [, text] of violations) console.log('  - ' + text.replace(/\s+/g, ' ').slice(0, 400))
    if (pageErrors.length) {
        console.log(`\n[csp] page errors (context only): ${pageErrors.length}`)
        for (const e of [...new Set(pageErrors)].slice(0, 12)) console.log('  ~ ' + e.replace(/\s+/g, ' '))
    }
    const missing = results.filter(r => !r.mounted)
    if (missing.length) console.log(`[csp] surfaces that never mounted: ${missing.map(r => r.name).join(', ')}`)
    const detectAiFailed = argv.includes('--detect-ai') && !/^AI-likelihood/.test(detectAiOutcome)
    done(violations.size > 0 || missing.length > 0 || detectAiFailed ? 1 : 0)
}
