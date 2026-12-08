// bench/chatSleepResume.ts — a chat survives sleep and reload, in the real app, headless.
//
//   bun bench/chatSleepResume.ts [--provider cline|claude] [--prompt <text>] [--vite-port 6606] [--core-port 6607]
//   perl ~/.claude/skills/execute/scripts/watchdog 600 bun bench/chatSleepResume.ts
//
// One command: writes a stub `cline` (the fake ACP agent, replying slowly) onto core's PATH, boots
// core + Vite from this checkout with BISMUTH_CHAT_GRACE_MS=3000 and BROWSER=none on a scratch vault
// under .claude/run/, opens the chat in headless Chrome and runs four cases:
//
//   sleep   mid-reply the page's chat socket is killed and kept down past 3x the grace, then released:
//           the full reply appears, the turn ends, no "ended while disconnected" line, and the next
//           message continues the same conversation.
//   reload  mid-reply the page reloads: the user message and reply so far return, the reply streams to
//           the end, the session id is unchanged.
//   reload-gone  reload mid-reply, let it finish, then drop the socket past the grace and reconnect: the
//           remembered session id is unchanged, no error line, and the next reply is in the same session.
//   gone    after a turn ends the socket stays down past the grace, then reconnects: the conversation
//           is still shown, no error line, and the next message is answered.
//
// The page's WebSocket is wrapped by an init script, so a drop needs no server restart and the app
// reconnects through its own backoff. Prints one PASS|FAIL line per case as it lands; exit 0 only
// when all pass. `--provider claude` skips the stub and runs the real `claude` on PATH, with a ~25 s tool-
// running turn so the reply is still going when the socket drops. `--prompt` overrides the prompt. The gone
// case writes the full before/after transcripts (JSON) under .claude/run/chat-sleep-resume/ and fails when
// any user message or assistant reply from before the drop is missing after it.
import { spawn, type Subprocess } from 'bun'
import { chmodSync, cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { launchChrome, type Cdp } from './chromeSession'
import { arg } from './args'

const ROOT = resolve(import.meta.dir, '..')
const RUN = join(ROOT, '.claude', 'run', 'chat-sleep-resume')
const PROVIDER = arg('provider', 'cline')
const VITE_PORT = Number(arg('vite-port', '6606'))
const CORE_PORT = Number(arg('core-port', '6607'))
const GRACE_MS = 3000
/** Past 3x the grace, so a teardown that was going to fire has fired. */
const DOWN_MS = GRACE_MS * 3 + 1500
const REAL = PROVIDER === 'claude'
const SLOW_CHUNKS = 40
const SLOW_MS = 500 // a 20 s reply: still streaming when the socket has been down for DOWN_MS
const TOKEN = 'bench-owner-token'

const procs: Subprocess[] = []
const log = (s: string) => console.error(`[bench] ${s}`)
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

/** Poll `f` until it returns truthy, or throw naming `what` once `ms` has passed. */
async function until<T>(what: string, f: () => Promise<T> | T, ms = 30_000): Promise<NonNullable<T>> {
    const end = Date.now() + ms
    let last: unknown
    while (Date.now() < end) {
        try {
            const v = await f()
            if (v) return v as NonNullable<T>
        } catch (e) {
            last = e
        }
        await sleep(100)
    }
    throw new Error(`timeout waiting for ${what}${last ? ` (${String(last)})` : ''}`)
}

async function boot() {
    rmSync(RUN, { recursive: true, force: true })
    const vault = join(RUN, 'vault')
    mkdirSync(join(vault, '.daemon', 'memory'), { recursive: true })
    writeFileSync(join(vault, 'Welcome.md'), '# Welcome\n')
    writeFileSync(join(vault, '.settings'), `chat:\n    provider: ${PROVIDER}\n`)
    const env: Record<string, string> = {
        ...(process.env as Record<string, string>),
        BROWSER: 'none',
        BISMUTH_VAULT: vault,
        BISMUTH_MEMORY: join(vault, '.daemon', 'memory'),
        BISMUTH_OWNER_TOKEN: TOKEN,
        BISMUTH_CHAT_GRACE_MS: String(GRACE_MS),
    }
    if (!REAL) {
        const bin = join(RUN, 'bin')
        mkdirSync(bin, { recursive: true })
        const stub = join(bin, 'cline')
        const agent = join(ROOT, 'core', 'test', 'support', 'fakeAcpAgent.ts')
        writeFileSync(stub, `#!/bin/bash\nexec bun run ${JSON.stringify(agent)} "$@"\n`)
        chmodSync(stub, 0o755)
        env.PATH = `${bin}:${env.PATH}`
        env.FAKE_ACP_SLOW_REPLY = `${SLOW_CHUNKS}:${SLOW_MS}`
    }
    const out = (name: string) => Bun.file(join(RUN, `${name}.log`))
    procs.push(
        spawn(['bun', 'run', join(ROOT, 'core', 'src', 'server.ts'), '--port', String(CORE_PORT)], {
            cwd: join(ROOT, 'app'),
            env,
            stdout: out('core'),
            stderr: out('core'),
        }),
        spawn([join(ROOT, 'app', 'node_modules', '.bin', 'vite'), '--port', String(VITE_PORT), '--strictPort'], {
            cwd: join(ROOT, 'app'),
            env: { ...env, VITE_OWNER_TOKEN: TOKEN },
            stdout: out('vite'),
            stderr: out('vite'),
        }),
    )
    await until('core up', async () => (await fetch(`http://localhost:${CORE_PORT}/`)).status > 0, 60_000)
    await until('vite up', async () => (await fetch(`http://localhost:${VITE_PORT}/`)).ok, 60_000)
}

// Records every chat socket and its frames; `blocked` points new chat sockets at a dead port.
const INIT = `(() => {
    const W = window.WebSocket
    const st = (window.__ws = { socks: [], frames: [], sent: [], blocked: false })
    window.WebSocket = class extends W {
        constructor(url, p) {
            const chat = String(url).includes('/chat')
            super(chat && st.blocked ? 'ws://127.0.0.1:1/' : url, p)
            if (!chat) return
            st.socks.push(this)
            this.addEventListener('message', e => {
                try {
                    const f = JSON.parse(e.data)
                    st.frames.push({ type: f.type, sessionId: f.sessionId, code: f.code, n: f.frames && f.frames.length, turnActive: f.turnActive })
                } catch {}
            })
        }
        send(d) {
            try { st.sent.push(JSON.parse(d).type) } catch {}
            return super.send(d)
        }
    }
})()`

type Page = {
    cdp: Cdp
    ev: <T = any>(expr: string) => Promise<T>
    goto: (url: string) => Promise<void>
}

const framesOf = (p: Page) => p.ev<any[]>('window.__ws ? window.__ws.frames : []')
const sessionIds = async (p: Page) => [...new Set((await framesOf(p)).filter(f => f.type === 'session').map(f => f.sessionId))]
const doneCount = async (p: Page) => (await framesOf(p)).filter(f => f.type === 'done').length
const chatText = (p: Page) => p.ev<string>(`(document.querySelector('[data-chat-list]') || document.body).innerText`)
const storedSession = (p: Page) =>
    p.ev<string>(`(() => { try { return JSON.stringify(JSON.parse(localStorage.getItem('bismuth-chat-sessions-v1') || 'null')) } catch { return '' } })()`)

const GONE_LINE = /ended while the app was disconnected|chat ended|session-gone/i

async function type(p: Page, text: string) {
    await p.ev(`document.querySelector('.cm-content[data-tab-home]')?.focus()`)
    await p.cdp('Input.insertText', { text })
    await p.cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
    await p.cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
}

/** Fresh page, empty storage, a new chat open and its composer ready. */
async function openChat(p: Page) {
    await p.goto(`http://localhost:${VITE_PORT}/?api=http://localhost:${CORE_PORT}`)
    await p.ev(`localStorage.clear()`)
    await p.goto(`http://localhost:${VITE_PORT}/?api=http://localhost:${CORE_PORT}`)
    await until('app shell', () => p.ev(`document.readyState === 'complete' && !!document.querySelector('#root, #app, body > div')`))
    await sleepUntilIdle(p)
    // Mod+Shift+C: new chat
    for (const type of ['rawKeyDown', 'keyUp'])
        await p.cdp('Input.dispatchKeyEvent', { type, key: 'C', code: 'KeyC', windowsVirtualKeyCode: 67, modifiers: 4 | 8 })
    await until('chat composer', () => p.ev(`!!document.querySelector('.cm-content[data-tab-home]')`), 30_000)
}
const sleepUntilIdle = async (_p: Page) => sleep(1500)

// Real Claude answers a counting prompt in about 2 s, so its turn is a ~25 s shell command that prints
// progress (the app's default permission mode is bypass, so the tool runs without a card), then one sentence.
const REAL_PROMPT =
    'Run this exact shell command and nothing else, then reply with one short sentence: for i in $(seq 1 25); do echo step $i; sleep 1; done'
const PROMPT = arg('prompt', REAL ? REAL_PROMPT : 'bench-ping')
const LAST = new RegExp(`tok${SLOW_CHUNKS}\\b`)
const FIRST = /tok2\b/

/** The composer shows a stop button exactly while the app's `streaming()` is true (a turn is active). */
const isStreaming = (p: Page) =>
    p.ev<boolean>(`!!document.querySelector('[aria-label="Stop generating"], [title="Stop generating"]')`)

type Msg = { role: 'user' | 'assistant'; text: string }
/** The transcript as message texts, without the per-turn footer chrome. Whitespace is collapsed. */
const messages = (p: Page) =>
    p.ev<Msg[]>(`(() => {
        const list = document.querySelector('[data-chat-list]') || document.body
        const all = [...list.querySelectorAll('[class*="chat-msg"]')].filter(e => !e.parentElement.closest('[class*="chat-msg"]'))
        return all.map(e => {
            const c = e.cloneNode(true)
            c.querySelectorAll('[class*="chat-turn-footer"]').forEach(x => x.remove())
            // no role hook in the DOM: the speaker label leads the text ("you", then the agent's name) and
            // the agent's animated face glyph (".:[0o]:.", eyes change per frame) is chrome, not message
            const raw = (c.textContent || '').replace(/\\s+/g, ' ').trim()
            const user = /^you/.test(raw)
            const text = user ? raw.replace(/^you\\s*/, '') : raw.replace(/(\\.:\\[..\\]:\\.)+/g, '').replace(/^(cline|claude)\\s*/i, '')
            return { role: user ? 'user' : 'assistant', text: text.trim() }
        })
    })()`)

/** The first sign of the reply: the fake's second token, or the real turn being active. */
const firstSeen = async (p: Page) => (REAL ? (await chatText(p)).includes(PROMPT) : FIRST.test(await chatText(p)))
/** The reply is complete: the fake's last token, or a real turn that is over with an assistant message. */
const lastSeen = async (p: Page) =>
    REAL ? !(await isStreaming(p)) && (await messages(p)).some(m => m.role === 'assistant' && m.text.length > 0) : LAST.test(await chatText(p))

/** Writes `data` under RUN as JSON (strings escaped, untruncated) and returns the repo-relative path. */
function dump(name: string, data: unknown) {
    const f = join(RUN, `${name}.json`)
    writeFileSync(f, JSON.stringify(data, null, 2))
    return f.slice(ROOT.length + 1)
}

/** Real Claude asks "Allow Bash?" in the bench (the stored mode is not bypass): click "allow" when the card
 *  is up. Returns whether a card was answered. */
const approve = (p: Page) =>
    p.ev<boolean>(`(() => {
        const b = [...document.querySelectorAll('button, [role="button"]')].find(e => (e.textContent || '').trim() === 'allow')
        if (b) b.click()
        return !!b
    })()`)

// Mid-reply = a turn is active. Real: the app's streaming state (a tool-running turn counts, whatever text
// has appeared). Fake: text has begun and not finished, as before.
const midReply = (p: Page) => {
    let approved = false
    let streamingSince = 0
    return until('reply streaming', async () => {
        if (REAL) {
            if (await approve(p)) approved = true
            const card = await p.ev<boolean>(`[...document.querySelectorAll('button, [role="button"]')].some(e => (e.textContent || '').trim() === 'allow')`)
            if (!(await isStreaming(p)) || (await doneCount(p)) > 0) return false
            streamingSince ||= Date.now()
            // the tool runs once its card is answered (or none came, as under bypass)
            return !card && (approved || Date.now() - streamingSince > 5000)
        }
        const t = await chatText(p)
        return FIRST.test(t) && !LAST.test(t)
    }, 60_000)
}
const replyDone = (p: Page, n: number, ms = 90_000) =>
    until(`turn ${n} done`, async () => (REAL && (await approve(p)), true) && (await lastSeen(p)) && (await doneCount(p)) >= n, ms)

const dropSocket = (p: Page) =>
    p.ev(`(() => { const s = window.__ws; s.blocked = true; s.socks.forEach(k => k.readyState <= 1 && k.close(4000, 'bench')) })()`)
const releaseSocket = (p: Page) => p.ev(`window.__ws.blocked = false`)

type Result = { ok: boolean; evidence: string }
const same = (a: string[], b: string[]) => a.length > 0 && a.every(x => b.includes(x))

async function sleepCase(p: Page): Promise<Result> {
    await openChat(p)
    await type(p, PROMPT)
    await midReply(p)
    const before = await sessionIds(p)
    await dropSocket(p)
    await sleep(DOWN_MS)
    const midText = await chatText(p)
    await releaseSocket(p)
    await replyDone(p, 1)
    const text = await chatText(p)
    const bad = GONE_LINE.test(text)
    const full = await lastSeen(p)
    const stillStreaming = await isStreaming(p)
    // the next message continues the same conversation
    const framesBefore = (await framesOf(p)).length
    await type(p, 'bench-next')
    await until('second turn started', async () => (await p.ev<string[]>('window.__ws.sent')).filter(t => t !== 'resume').length >= 2)
    await replyDone(p, 2)
    const after = (await framesOf(p)).slice(framesBefore).filter(f => f.type === 'session').map(f => f.sessionId)
    const stored = await storedSession(p)
    const idOk = before.length > 0 && stored.includes(before[0]) && (after.length === 0 || same(after, before))
    const ok = !bad && full && idOk && text.includes(PROMPT)
    return {
        ok,
        evidence: `down ${DOWN_MS}ms mid-reply (${midText.length} chars while down), full reply after reconnect=${full}, disconnect line=${bad}, session ${before[0]} kept for next turn=${idOk} (session frames after: ${after.length}), turns done=${await doneCount(p)}${stillStreaming ? ', still streaming' : ''}`,
    }
}

async function reloadCase(p: Page): Promise<Result> {
    await openChat(p)
    await type(p, PROMPT)
    await midReply(p)
    const before = await sessionIds(p)
    const storedBefore = await storedSession(p)
    const soFar = await chatText(p)
    await p.cdp('Page.reload')
    await until('page reloaded', () => p.ev(`!!window.__ws && document.readyState === 'complete'`))
    // user message and the reply so far come back
    const shown = await until('transcript restored', async () => {
        const t = await chatText(p)
        return t.includes(PROMPT) && (await firstSeen(p)) ? t : ''
    }, 30_000)
    const sent = await p.ev<string[]>('window.__ws.sent')
    await until('reply to the end', () => lastSeen(p), 60_000)
    const after = await sessionIds(p)
    const storedAfter = await storedSession(p)
    const bad = GONE_LINE.test(await chatText(p))
    const idOk = storedAfter === storedBefore && (after.length === 0 || same(after, before))
    const ok = shown.includes(PROMPT) && idOk && !bad && sent.includes('resume')
    return {
        ok,
        evidence: `reloaded at ${soFar.length} chars, restored user msg + reply (${shown.length} chars), reply completed=${await lastSeen(p)}, resume sent=${sent.includes('resume')}, session ${before[0]} unchanged=${idOk}, error line=${bad}`,
    }
}

/** Message texts from `before` that are not in `after`: a user message must come back verbatim, an
 *  assistant reply must be contained in some assistant message. */
const missingMessages = (before: Msg[], after: Msg[]) =>
    before.filter(m =>
        m.role === 'user'
            ? !after.some(x => x.role === 'user' && x.text === m.text)
            : m.text.length > 0 && !after.some(x => x.role === 'assistant' && x.text.includes(m.text)),
    )

async function goneCase(p: Page): Promise<Result> {
    await openChat(p)
    await type(p, PROMPT)
    await replyDone(p, 1)
    const before = await sessionIds(p)
    const textBefore = await chatText(p)
    const msgsBefore = await messages(p)
    await dropSocket(p)
    await sleep(GRACE_MS + 2500) // past the grace: the idle session is torn down
    await releaseSocket(p)
    const gone = await until('session-gone seen', async () => (await framesOf(p)).some(f => f.type === 'error' && f.code === 'session-gone'), 60_000).catch(() => false)
    await sleep(1500)
    const text = await chatText(p)
    const msgsAfter = await messages(p)
    const missing = missingMessages(msgsBefore, msgsAfter)
    const histories = (await framesOf(p)).filter(f => f.type === 'history').map(f => `${f.n} frames`)
    const kept = text.includes(PROMPT) && (await lastSeen(p)) && missing.length === 0
    const bad = GONE_LINE.test(text)
    await type(p, 'bench-next')
    const answered = await replyDone(p, 2).then(() => true, () => false)
    const textAfter = await chatText(p)
    const after = await sessionIds(p)
    const ok = kept && !bad && answered && textAfter.includes('bench-next')
    const logPath = dump('gone-transcripts', { before: { text: textBefore, messages: msgsBefore }, after: { text, messages: msgsAfter }, missing, afterNext: textAfter })
    return {
        ok,
        evidence: `socket down ${GRACE_MS + 2500}ms, session-gone received=${!!gone}, history frames after reconnect=[${histories.join(',')}], conversation kept=${kept} (${msgsBefore.length} messages before, ${msgsAfter.length} after, ${missing.length} missing${missing.length ? ` ${JSON.stringify(missing.map(m => `${m.role}: ${m.text.slice(0, 60)}`))}` : ''}; ${textBefore.length}->${text.length} chars), error line=${bad}, next message answered=${answered}, session ids ${before.join(',')} -> ${after.join(',')}, full before/after text in ${logPath}`,
    }
}

async function reloadGoneCase(p: Page): Promise<Result> {
    await openChat(p)
    await type(p, PROMPT)
    await midReply(p)
    const before = await sessionIds(p)
    const storedBefore = await storedSession(p)
    await p.cdp('Page.reload')
    await until('page reloaded', () => p.ev(`!!window.__ws && document.readyState === 'complete'`))
    await until('reply to the end', () => lastSeen(p), 90_000)
    const storedMid = await storedSession(p)
    await dropSocket(p)
    await sleep(GRACE_MS + 2500) // past the grace: the idle session is torn down
    await releaseSocket(p)
    await sleep(3000)
    const storedAfter = await storedSession(p)
    const text = await chatText(p)
    const bad = GONE_LINE.test(text)
    const framesBefore = (await framesOf(p)).length
    const doneBefore = await doneCount(p)
    await type(p, 'bench-next')
    const answered = await replyDone(p, doneBefore + 1).then(() => true, () => false)
    const textAfter = await chatText(p)
    const after = (await framesOf(p)).slice(framesBefore).filter(f => f.type === 'session').map(f => f.sessionId)
    const idRemembered = storedBefore.length > 0 && storedAfter === storedBefore && storedMid === storedBefore
    const sameSession = before.length > 0 && after.every(x => x === before[0])
    const logPath = dump('reload-gone-transcripts', { storedBefore, storedMid, storedAfter, sessionsBefore: before, sessionFramesAfter: after, text, textAfter })
    return {
        ok: idRemembered && !bad && answered && sameSession,
        evidence: `reload mid-reply, reply finished, socket down ${GRACE_MS + 2500}ms, remembered id unchanged=${idRemembered}, error line=${bad}, next message answered=${answered}, session ${before[0]} -> next reply session frames [${after.join(',')}] same=${sameSession}, full text in ${logPath}`,
    }
}

async function main() {
    const results: Record<string, boolean> = {}
    const chrome = await launchChrome({ label: 'chat-sleep-resume', width: 1280, height: 900 })
    try {
        await boot()
        const cdp = chrome.page
        await cdp('Page.addScriptToEvaluateOnNewDocument', { source: INIT })
        const ev = async (expression: string) => {
            const r = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
            if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text)
            return r.result.value
        }
        const goto = async (url: string) => {
            await cdp('Page.navigate', { url })
            await sleep(500)
            await until('document ready', () => ev(`document.readyState === 'complete'`), 60_000)
        }
        const page: Page = { cdp, ev: ev as Page['ev'], goto }
        const cases: [string, (p: Page) => Promise<Result>][] = [
            ['sleep', sleepCase],
            ['reload', reloadCase],
            ['gone', goneCase],
            ['reload-gone', reloadGoneCase],
        ]
        for (const [name, run] of cases) {
            let r: Result
            try {
                r = await Promise.race([
                    run(page),
                    sleep(150_000).then(() => {
                        throw new Error('case deadline 150s')
                    }),
                ])
            } catch (e) {
                const snap = await chatText(page).catch(() => '')
                const logPath = dump(`${name}-fail`, { error: (e as Error).message, text: snap, messages: await messages(page).catch(() => []) })
                r = { ok: false, evidence: `${(e as Error).message}; chat text tail: ${JSON.stringify(snap.slice(-200))}; full text in ${logPath}` }
            }
            if (!r.ok && !r.evidence.includes('full text in') && !r.evidence.includes('full before/after')) {
                const logPath = dump(`${name}-fail`, { text: await chatText(page).catch(() => ''), messages: await messages(page).catch(() => []), evidence: r.evidence })
                r.evidence += `, full text in ${logPath}`
            }
            results[name] = r.ok
            console.log(`${r.ok ? 'PASS' : 'FAIL'} ${name}: ${r.evidence}`)
        }
    } catch (e) {
        console.log(`FAIL setup: ${(e as Error).message}`)
        results.setup = false
    } finally {
        chrome.close()
        for (const p of procs) p.kill('SIGKILL')
    }
    process.exit(Object.values(results).length === 4 && Object.values(results).every(Boolean) ? 0 : 1)
}

main()
