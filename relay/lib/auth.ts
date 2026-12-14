// The owner token for the core a hook is about to post to. Core writes its token into a run record
// file (mode 0600) and puts that file's path, never the token, in the terminal env as
// BISMUTH_RUN_RECORD. A hook reads that one file, takes the token of the core on the port of
// `base` (the record's own, or one of its `others`), and sends it only to a loopback address.
// Any problem (no file, bad file, no match, remote host) yields no header; nothing is printed.
// Mirrors core/src/runRegistry.ts's record shape (relay must not import core).
import { readFileSync } from 'node:fs'

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]'])

type RecordLike = {
    port?: unknown
    token?: unknown
    others?: unknown
}

const tokenOf = (r: RecordLike | undefined, port: number): string | undefined =>
    r && r.port === port && typeof r.token === 'string' && r.token
        ? r.token
        : undefined

/** `{ 'x-bismuth-token': <token> }` for the core at `base`, or `{}`. Never throws. */
export function coreHeaders(base: string): Record<string, string> {
    try {
        const file = process.env.BISMUTH_RUN_RECORD
        if (!file) return {}
        const url = new URL(base)
        if (!LOOPBACK_HOSTS.has(url.hostname)) return {}
        const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80))
        const rec = JSON.parse(readFileSync(file, 'utf8')) as RecordLike | null
        if (!rec || typeof rec !== 'object') return {}
        const token =
            tokenOf(rec, port) ??
            (Array.isArray(rec.others)
                ? rec.others
                      .map(o => tokenOf(o as RecordLike | undefined, port))
                      .find(t => t)
                : undefined)
        return token ? { 'x-bismuth-token': token } : {}
    } catch {
        return {}
    }
}
