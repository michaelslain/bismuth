// core/src/agentBackends/agentsMd.ts
//
// A managed-block writer for the AGENTS.md context-file convention — Codex, Cursor, Amp, and Droid
// all read a project-root AGENTS.md as their designed "give me persistent context" channel (Gemini's
// variant is GEMINI.md). This module is deliberately NOT under chatProviders/codex/: it is the first
// backend to use it, not the only one that will.
//
// AGENTS.md is a file the USER may also hand-author (headings, their own notes to themselves, a repo
// README-style doc). Bismuth's contribution — a short persona/memory digest refreshed per session —
// must live in a clearly delimited block so it can be rewritten on every session open without
// touching a single character the user wrote above or below it. This is a structure-preserving
// merge in the same spirit as core/src/frontmatter.ts's mutateFrontmatter and
// agentBackends/mcpRegistrars.ts's JSON/YAML upserts, just for a plain markdown file with no
// existing "one key we own" shape — so the unit here is a pair of HTML-comment markers instead.
//
// Writing into the user's vault is opt-in (see core/src/settings.ts readCodexOptIns /
// settings.codex.writeAgentsMd) — the same precedent as mcp.registerWith: naming a CLI/turning on a
// flag IS the consent, default off.
import { lstatSync, statSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { readPlainBytesSync } from '../../../memory/src/plainFile'
import { writeFileAtomicSync } from '../atomicWrite'
import { realOr } from '../visibility'

/** The file Bismuth writes into, at the vault root. */
const AGENTS_MD_FILENAME = 'AGENTS.md'

const START_MARKER =
    '<!-- bismuth:managed:start -- do not edit below, this block is regenerated automatically -->'
const END_MARKER = '<!-- bismuth:managed:end -->'

/** Where Bismuth's block is in `text`: the first end marker with a start marker before it, and the last of those. A start
 *  marker that lost its end has the person's own text after it. */
function blockIn(text: string): { start: number; end: number } | undefined {
    for (let end = text.indexOf(END_MARKER); end >= 0; end = text.indexOf(END_MARKER, end + 1)) {
        const start = text.slice(0, end).lastIndexOf(START_MARKER)
        if (start >= 0) return { start, end: end + END_MARKER.length }
    }
    return undefined
}

/**
 * Insert or replace Bismuth's managed block within `existingText` (null = file doesn't exist yet).
 *
 * PURE — no I/O. Behavior:
 *  - No existing markers (or a malformed/out-of-order pair): the block is APPENDED at the end,
 *    after a blank-line separator when the file already has content. Never risks a bad splice.
 *  - A valid `start...end` pair: only the text BETWEEN the markers is replaced; everything before
 *    the start marker and everything after the end marker is preserved byte-for-byte (modulo
 *    whitespace normalization immediately around the block, so re-running this doesn't accumulate
 *    blank lines).
 *  - Idempotent: calling this twice with the same `content` on its own prior output yields the same
 *    bytes the second time.
 */
export function upsertAgentsMdBlock(
    existingText: string | null,
    content: string,
): string {
    const body = content.trim()
    const block = `${START_MARKER}\n${body}\n${END_MARKER}`
    const base = existingText ?? ''
    const at = blockIn(base)

    if (!at) {
        // No valid existing block (absent, or the two markers are missing/out of order) — append fresh
        // rather than guess at a splice that could corrupt the user's prose.
        const trimmedBase = /\S/.test(base) ? base.replace(/(\r?\n)+$/, '') : ''
        return trimmedBase ? `${trimmedBase}\n\n${block}\n` : `${block}\n`
    }

    const above = base.slice(0, at.start)
    const before = /\S/.test(above) ? above.replace(/(\r?\n)+$/, '') : ''
    const below = base.slice(at.end)
    const after = /\S/.test(below) ? below.replace(/^(\r?\n)+/, '') : ''
    const beforePart = before ? `${before}\n\n` : ''
    return `${beforePart}${block}${after ? `\n\n${after}` : '\n'}`
}

/** How the block of a chat starts, and that of a daemon. */
export const CHAT_BLOCK_START = 'This is a Bismuth-managed vault:'
const DAEMON_BLOCK_START = /^You are .*, a Bismuth daemon brain running on OpenAI Codex\./

/** `text` without each block of Bismuth's that `isTheirs` says to take by what is in it, and all else as it is. */
export function withoutAgentsMdBlock(text: string, isTheirs: (body: string) => boolean): string {
    let rest = text
    let kept = ''
    for (let at = blockIn(rest); at; at = blockIn(rest)) {
        const body = rest.slice(at.start + START_MARKER.length, at.end - END_MARKER.length).trim()
        const [before, after] = [rest.slice(0, at.start), rest.slice(at.end)]
        if (!isTheirs(body)) {
            kept += rest.slice(0, at.end)
            rest = after
            continue
        }
        // the empty line on either side of the block came with it
        const own = after.replace(/^(\r?\n){1,2}/, '')
        kept += /\S/.test(own) ? before : before.replace(/(\r?\n)\r?\n$/, '$1')
        rest = own
    }
    return kept + rest
}

/** Writes `AGENTS.md` whole or not at all, through a link to the file that it leads to, with the mode it has. */
function save(path: string, text: string): void {
    const at = realOr(path)
    const mode = statSync(at, { throwIfNoEntry: false })?.mode
    writeFileAtomicSync(at, text, mode === undefined ? {} : { mode: mode & 0o777 })
}

/** Throws for a file with bytes that are no UTF-8, which a write would not give back. */
function textOf(path: string): string | null {
    if (!statSync(path, { throwIfNoEntry: false })) return null
    const bytes = readPlainBytesSync(path)
    const text = bytes.toString('utf8')
    if (!Buffer.from(text).equals(bytes)) throw new Error(`${AGENTS_MD_FILENAME} has bytes that are not UTF-8`)
    return text
}

/**
 * Best-effort: read `<vaultRoot>/AGENTS.md` (if present), upsert Bismuth's managed block with
 * `content`, and write it back. Never throws — a filesystem hiccup here must never fail the chat
 * turn or daemon send that triggered it; it just skips this refresh. Skips the write when the file
 * already holds the block. Returns false only on a filesystem failure.
 */
export function writeAgentsMdBlock(
    vaultRoot: string,
    content: string,
): boolean {
    try {
        const path = join(vaultRoot, AGENTS_MD_FILENAME)
        const existing = textOf(path)
        const next = upsertAgentsMdBlock(existing, content)
        // Idempotent upsert: an unchanged block must not touch the file, or every session open
        // bumps its mtime and re-triggers the vault watcher. The path is directly under the vault
        // root, so the root already exists and no mkdir is needed.
        if (next !== existing) save(path, next)
        return true
    } catch {
        return false
    }
}

/** Takes the blocks that {@link withoutAgentsMdBlock} names out of `<vaultRoot>/AGENTS.md`, and the file with the last of
 *  them where it holds nothing else. Never throws, as {@link writeAgentsMdBlock}. `begin` is told right before the write, and
 *  what it returns right after. True when something was taken. */
export function removeAgentsMdBlock(vaultRoot: string, isTheirs: (body: string) => boolean = isOurs, begin?: () => (() => void) | undefined): boolean {
    try {
        const path = join(vaultRoot, AGENTS_MD_FILENAME)
        const existing = textOf(path)
        if (existing === null) return false
        const next = withoutAgentsMdBlock(existing, isTheirs)
        // a save of the person's since it was read is theirs to keep: the next call looks again
        if (next === existing || textOf(path) !== existing) return false
        const end = begin?.()
        try {
            if (/\S/.test(next) || lstatSync(path).isSymbolicLink()) save(path, next)
            else unlinkSync(path)
        } finally {
            end?.()
        }
        return true
    } catch {
        return false
    }
}

/** Whether a block has what the daemon writes in one of itself. */
export const isOfDaemon = (body: string): boolean => DAEMON_BLOCK_START.test(body)

/** Whether a block has what Bismuth writes in one. Any other is text of the person's between the markers. */
export const isOurs = (body: string): boolean => isOfDaemon(body) || body.startsWith(CHAT_BLOCK_START)
