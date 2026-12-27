import { test, expect } from 'bun:test'
import { chmodSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createServer } from '../src/server'
import { makeSampleVault, tempDir } from './helpers'
import {
    claimPooledSession,
    killSession,
    listSessionIds,
    sessionCount,
} from '../src/terminal'
import { shouldRunSlowTests } from './slowGate'
import { ownerFetch, ownerSocketUrl } from './support/ownerFetch'

// Connect a binary WebSocket to /terminal and wait for the first server-pushed bytes.
async function openWs(base: string): Promise<WebSocket> {
    const ws = new WebSocket(ownerSocketUrl(`${base}/terminal?cols=80&rows=24`))
    ws.binaryType = 'arraybuffer'
    await new Promise<void>((resolve, reject) => {
        ws.onopen = () => resolve()
        ws.onerror = e => reject(e)
    })
    return ws
}

function sendStdin(ws: WebSocket, text: string) {
    const bytes = new TextEncoder().encode(text)
    const frame = new Uint8Array(1 + bytes.length)
    frame[0] = 0x00
    frame.set(bytes, 1)
    ws.send(frame)
}

function collect(
    ws: WebSocket,
    predicate: (s: string) => boolean,
    timeoutMs = 4000,
): Promise<string> {
    return new Promise((resolve, reject) => {
        let acc = ''
        const t = setTimeout(
            () => reject(new Error(`timeout, got: ${JSON.stringify(acc)}`)),
            timeoutMs,
        )
        ws.onmessage = ev => {
            acc += new TextDecoder().decode(
                new Uint8Array(ev.data as ArrayBuffer),
            )
            if (predicate(acc)) {
                clearTimeout(t)
                resolve(acc)
            }
        }
    })
}

// Wait until the PTY has emitted its initial prompt so the shell is ready to
// accept input. Sending stdin before the shell is interactive races with shell
// startup (especially under load) and gets eaten — the source of past flakes.
async function waitForShellReady(
    ws: WebSocket,
    timeoutMs = 4000,
): Promise<void> {
    await collect(ws, s => s.length > 0, timeoutMs)
    // Brief settle so any in-flight startup writes (rc files, prompt theming) drain.
    await new Promise(r => setTimeout(r, 150))
}

// Spawns real processes/sockets, so it is gated as a SLOW suite (see slowGate.ts): the
// pre-commit gate skips it for latency; pre-push and CI still run it in full.
const t = shouldRunSlowTests(process.env) ? test : test.skip

t(
    'GET /terminal upgrades to ws and echoes stdin via the PTY',
    async () => {
        const { vault, memory } = await makeSampleVault()
        const server = createServer({ vault, memory, port: 0 })
        const base = `ws://localhost:${server.port}`
        try {
            const ws = await openWs(base)
            await waitForShellReady(ws)
            sendStdin(ws, 'echo ws-hi-test\n')
            const got = await collect(ws, s => s.includes('ws-hi-test'))
            expect(got).toContain('ws-hi-test')
            ws.close(1000)
        } finally {
            server.stop(true)
        }
    },
    10000,
)

t('GET /terminal rejects out-of-range cols/rows with 400', async () => {
    const { vault, memory } = await makeSampleVault()
    const server = createServer({ vault, memory, port: 0 })
    const base = `http://localhost:${server.port}`
    try {
        const r1 = await ownerFetch(`${base}/terminal?cols=0&rows=24`)
        expect(r1.status).toBe(400)
        const r2 = await ownerFetch(`${base}/terminal?cols=80&rows=9999`)
        expect(r2.status).toBe(400)
        const r3 = await ownerFetch(`${base}/terminal?cols=abc&rows=24`)
        expect(r3.status).toBe(400)
    } finally {
        server.stop(true)
    }
})

t(
    '0x01 resize frame propagates to the PTY',
    async () => {
        const { vault, memory } = await makeSampleVault()
        const server = createServer({ vault, memory, port: 0 })
        const base = `ws://localhost:${server.port}`
        try {
            const ws = await openWs(base)
            // Wait for the shell to be interactive before resizing / sending commands.
            await waitForShellReady(ws)
            // Build resize frame: [0x01, cols_lo, cols_hi, rows_lo, rows_hi]
            const frame = new Uint8Array(5)
            frame[0] = 0x01
            const view = new DataView(frame.buffer, 1, 4)
            view.setUint16(0, 132, true) // cols
            view.setUint16(2, 50, true) // rows
            ws.send(frame)
            // Give the PTY a moment to apply the new winsize before querying it.
            await new Promise(r => setTimeout(r, 100))
            // Ask the shell to report rows/cols. Retry a few times: the first command can
            // race with the shell finishing startup (rc files, prompt theming) under load and
            // get eaten, so re-send `stty size` until the new winsize (50 132) shows up.
            const seen = collect(ws, s => /\b50\s+132\b/.test(s), 8000)
            for (let i = 0; i < 8; i++) {
                sendStdin(ws, 'stty size\n')
                const hit = await Promise.race([
                    seen,
                    new Promise(r => setTimeout(() => r(null), 800)),
                ])
                if (hit) break
            }
            const got = await seen
            expect(got).toMatch(/\b50\s+132\b/)
            ws.close(1000)
        } finally {
            server.stop(true)
        }
    },
    10000,
)

t(
    'closing the websocket with 1000 kills the session inside the default 30s grace',
    async () => {
        const { vault, memory } = await makeSampleVault()
        const server = createServer({ vault, memory, port: 0 })
        const base = `ws://localhost:${server.port}`
        try {
            const before = new Set(listSessionIds())
            const ws = await openWs(base)
            const mine = listSessionIds().filter(id => !before.has(id))
            expect(mine.length).toBe(1)
            const sessionId = mine[0]
            ws.close(1000)
            await new Promise(r => setTimeout(r, 500))
            expect(listSessionIds()).not.toContain(sessionId)
        } finally {
            server.stop(true)
        }
    },
    10000,
)

// Open a ws carrying a stable termId (the reattach key).
async function openWsTerm(base: string, termId: string): Promise<WebSocket> {
    const ws = new WebSocket(ownerSocketUrl(
        `${base}/terminal?cols=80&rows=24&termId=${encodeURIComponent(termId)}`,
    ))
    ws.binaryType = 'arraybuffer'
    await new Promise<void>((resolve, reject) => {
        ws.onopen = () => resolve()
        ws.onerror = e => reject(e)
    })
    return ws
}

t(
    'reconnecting with the same termId reattaches to the live shell',
    async () => {
        // A grace window long enough that the abnormal-close path keeps the PTY alive to reattach.
        process.env.BISMUTH_TERMINAL_GRACE_MS = '8000'
        const { vault, memory } = await makeSampleVault()
        const server = createServer({ vault, memory, port: 0 })
        const base = `ws://localhost:${server.port}`
        try {
            const termId = '::term:reattach-probe'
            const before = listSessionIds().length
            const ws1 = await openWsTerm(base, termId)
            await waitForShellReady(ws1)
            // Mark the shell's state, then drop the connection ABNORMALLY (custom code != 1000)
            // so the backend keeps the PTY for the grace window instead of killing it.
            sendStdin(ws1, 'REATTACH_MARKER=alive\n')
            await new Promise(r => setTimeout(r, 200))
            ws1.close(4001, 'simulated drop')
            await new Promise(r => setTimeout(r, 200))

            // Reconnect with the SAME termId. A reattached shell emits nothing until prompted
            // (no fresh prompt), so accumulate all output and poll by re-sending the probe —
            // a fresh shell would echo an EMPTY value, the same PTY echoes [alive].
            const ws2 = await openWsTerm(base, termId)
            let acc = ''
            ws2.onmessage = ev => {
                acc += new TextDecoder().decode(
                    new Uint8Array(ev.data as ArrayBuffer),
                )
            }
            let ok = false
            for (let i = 0; i < 16 && !ok; i++) {
                sendStdin(ws2, 'echo "RM[$REATTACH_MARKER]"\n')
                await new Promise(r => setTimeout(r, 400))
                if (/RM\[alive\]/.test(acc)) ok = true
            }
            expect(ok).toBe(true)
            // Reattach reused the session — it didn't spawn a second one.
            expect(listSessionIds().length).toBe(before + 1)
            ws2.close(1000)
        } finally {
            server.stop(true)
            delete process.env.BISMUTH_TERMINAL_GRACE_MS
        }
    },
    15000,
)

t(
    'a clean close (1000) kills immediately; an abnormal close waits the grace window',
    async () => {
        process.env.BISMUTH_TERMINAL_GRACE_MS = '600'
        const { vault, memory } = await makeSampleVault()
        const server = createServer({ vault, memory, port: 0 })
        const base = `ws://localhost:${server.port}`
        try {
            // Clean close → gone promptly (no grace).
            let before = new Set(listSessionIds())
            const wsClean = await openWsTerm(base, '::term:clean')
            const cleanId = listSessionIds().filter(id => !before.has(id))[0]
            wsClean.close(1000, 'dispose')
            await new Promise(r => setTimeout(r, 250))
            expect(listSessionIds()).not.toContain(cleanId)

            // Abnormal close → still alive right after, reaped only once the grace elapses.
            before = new Set(listSessionIds())
            const wsDrop = await openWsTerm(base, '::term:drop')
            const dropId = listSessionIds().filter(id => !before.has(id))[0]
            wsDrop.close(4002, 'drop')
            await new Promise(r => setTimeout(r, 200))
            expect(listSessionIds()).toContain(dropId) // within grace
            await new Promise(r => setTimeout(r, 700))
            expect(listSessionIds()).not.toContain(dropId) // past grace
        } finally {
            server.stop(true)
            delete process.env.BISMUTH_TERMINAL_GRACE_MS
        }
    },
    10000,
)

t(
    'shell exit closes the websocket with code 1000 (so the client closes the tab, not respawns)',
    async () => {
        const { vault, memory } = await makeSampleVault()
        const server = createServer({ vault, memory, port: 0 })
        const base = `ws://localhost:${server.port}`
        try {
            const ws = await openWs(base)
            await waitForShellReady(ws)
            const code = await new Promise<number>((resolve, reject) => {
                const t = setTimeout(
                    () => reject(new Error('shell did not exit')),
                    5000,
                )
                ws.onclose = e => {
                    clearTimeout(t)
                    resolve(e.code)
                }
                sendStdin(ws, 'exit\n')
            })
            expect(code).toBe(1000)
        } finally {
            server.stop(true)
        }
    },
    8000,
)

// A stand-in for the person's shell that runs nothing: it numbers each line typed into it and prints it
// back. A real shell would start the real provider, whatever PATH the test sets, since a login shell
// builds its own from the person's profile.
function lineShell(): string {
    const path = join(tempDir('line-shell-'), 'sh')
    writeFileSync(
        path,
        '#!/bin/sh\nn=0\nwhile IFS= read -r line; do n=$((n+1)); printf "%s[%s]\\n" "$n" "$line"; done\n',
    )
    chmodSync(path, 0o755)
    return path
}

// Replace every pre-warmed shell with one of the current $SHELL. The pool outlives a server, so it can
// hold a real shell from an earlier test. Each claim takes the oldest and adds a new one.
function rewarmPool(): void {
    for (let n = sessionCount() - listSessionIds().length; n > 0; n--) {
        const old = claimPooledSession({ cols: 80, rows: 24 })
        if (old) killSession(old.id)
    }
}

t(
    'start=<provider> types it into a new shell once, and never into one reattached to',
    async () => {
        const { vault, memory } = await makeSampleVault()
        const realShell = process.env.SHELL
        process.env.SHELL = lineShell()
        const server = createServer({ vault, memory, port: 0 })
        const url = `ws://localhost:${server.port}/terminal?cols=80&rows=24&termId=start-test`
        const connect = async (extra: string) => {
            const ws = new WebSocket(ownerSocketUrl(url + extra))
            ws.binaryType = 'arraybuffer'
            await new Promise<void>((resolve, reject) => {
                ws.onopen = () => resolve()
                ws.onerror = e => reject(e)
            })
            return ws
        }
        try {
            rewarmPool()
            const ws = await connect('&start=goose')
            await collect(ws, s => s.includes('1[goose]'))
            const closed = new Promise(r => (ws.onclose = r))
            ws.close(4000) // a dropped connection, not a closed tab
            await closed
            const again = await connect('&start=hermes')
            sendStdin(again, 'still here\n')
            const got = await collect(again, s => s.includes('[still here]'))
            // the same shell's second line: goose came once, hermes never
            expect(got).toContain('2[still here]')
            expect(got).not.toContain('hermes')
            again.close(1000)
        } finally {
            server.stop(true)
            if (realShell === undefined) delete process.env.SHELL
            else process.env.SHELL = realShell
            rewarmPool()
        }
    },
    15000,
)
