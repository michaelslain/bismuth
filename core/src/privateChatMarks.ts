// Which Claude Code chats are private, on disk, so another process (the daemon) can know them: an empty file named by
// the session id in `~/.bismuth/private-chats`. A mark is made as soon as a private chat's id is known, and goes when
// the chat stops being private or once its log is erased. A crash or a failed erase leaves it.
import { accessSync, constants, lstatSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { bismuthHome } from './bismuthHome'

/** A session id that is a plain file name; no other one is written. */
const isPlain = (id: string): boolean => /^[A-Za-z0-9_-]+$/.test(id)

/** Whether something is at `path`. Throws when that cannot be told. */
function isThere(path: string): boolean {
    try {
        lstatSync(path)
        return true
    } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return false
        throw e
    }
}

export function markPrivateChat(sessionId: string, on: boolean): void {
    if (!isPlain(sessionId)) return
    try {
        const folder = bismuthHome('private-chats')
        const mark = join(folder, sessionId)
        if (!on) return rmSync(mark, { force: true })
        mkdirSync(folder, { recursive: true, mode: 0o700 })
        writeFileSync(mark, '', { mode: 0o600 })
    } catch (e) {
        console.warn(`private chat ${sessionId}: its mark was not ${on ? 'made' : 'removed'}: ${(e as Error).message}`)
    }
}

/** Throws when the mark cannot be looked for, or could not have been made: the caller then leaves the chat out. An id that
 *  is not a plain file name counts as private. */
export function isPrivateChat(sessionId: string): boolean {
    const folder = bismuthHome('private-chats')
    const place = isThere(folder) ? folder : bismuthHome()
    if (isThere(place)) accessSync(place, constants.W_OK)
    return !isPlain(sessionId) || isThere(bismuthHome('private-chats', sessionId))
}

/** The private toggle of a session: its mark follows at once. Off unmarks only a session that was private, so a mark
 *  left by an erase that failed or never ran stays. */
export function togglePrivateMark(sessionId: string | null | undefined, was: boolean | undefined, on: boolean): void {
    if (sessionId && (on || was)) markPrivateChat(sessionId, on)
}

/** Where Claude Code keeps its session logs: one folder for each working directory. */
export const claudeProjectsDir = (env: Record<string, string | undefined>): string =>
    join(env.CLAUDE_CONFIG_DIR || join(env.HOME || homedir(), '.claude'), 'projects')

/** Run after a private chat's erase: drops its mark when no folder under Claude's projects holds its log or its
 *  subagents' folder. The mark stays when one does, or when that cannot be told. */
export function unmarkErasedChat(sessionId: string, env: Record<string, string | undefined> = process.env): void {
    if (!isPlain(sessionId)) return
    try {
        const projects = claudeProjectsDir(env)
        const folders = isThere(projects) ? readdirSync(projects, { withFileTypes: true }).filter(e => !e.isFile()) : []
        const left = folders.some(
            f => isThere(join(projects, f.name, `${sessionId}.jsonl`)) || isThere(join(projects, f.name, sessionId)),
        )
        if (!left) markPrivateChat(sessionId, false)
    } catch (e) {
        console.warn(`private chat ${sessionId}: its mark stays, its log could not be looked for: ${(e as Error).message}`)
    }
}
