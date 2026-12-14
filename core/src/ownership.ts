// Ownership by SHAPE, never by the current home. A path is ours when it ends with
// `/.bismuth/<rest>` exactly, segment-aligned, under ANY home — so a link written by a build that ran
// under an older home directory (a renamed account) is still recognised as ours, while a lookalike
// (`.bismuth-notes`, `my.bismuth`, `skills/a-extra`) is foreign. Pure: no fs, no process state.
import { posix } from 'node:path'

const MARKER = '/.bismuth/'

type Platform = NodeJS.Platform

/** On Windows a path is written with `\` and may start at a drive (`C:\Users\m\.bismuth\…`); it is
 *  compared as `/`-separated text everywhere below. Other platforms keep a backslash as a name
 *  character. */
function clean(p: string, platform: Platform = process.platform): string {
    const n = posix.normalize(platform === 'win32' ? p.replace(/\\/g, '/') : p)
    return n.length > 1 && n.endsWith('/') ? n.slice(0, -1) : n
}

const isRooted = (p: string, platform: Platform) =>
    p.startsWith('/') || (platform === 'win32' && /^[a-zA-Z]:\//.test(p))

/** `bismuth-mcp.exe` is the binary `bin/bismuth-mcp` names on Windows. */
const dropExe = (p: string, platform: Platform) =>
    platform === 'win32' ? p.replace(/\.exe$/i, '') : p

/** True when `target` (a path or symlink target, resolved or not) ends with `/.bismuth/<rest>`,
 *  segment-aligned, under ANY home — the current one or an older one. `rest` uses '/' separators,
 *  e.g. 'skills/authoring-bismuth-bases', 'bin/bismuth', 'bin/bismuth-mcp'. */
export function isBismuthOwnedPath(
    target: string,
    rest: string,
    platform: Platform = process.platform,
): boolean {
    const c = clean(target, platform)
    if (!isRooted(c, platform)) return false
    const t = dropExe(c, platform)
    const suffix = `${MARKER}${clean(rest, platform)}`
    if (!t.endsWith(suffix)) return false
    return t.length > suffix.length
}

/** The home directory a bismuth-owned path lives under (the part before `/.bismuth/`), or null. */
export function bismuthHomeOf(
    target: string,
    platform: Platform = process.platform,
): string | null {
    const t = clean(target, platform)
    if (!isRooted(t, platform)) return null
    const i = t.lastIndexOf(MARKER)
    if (i <= 0) return null
    return t.slice(0, i)
}

/** isBismuthOwnedPath(target, rest) AND bismuthHomeOf(target) !== currentHome. */
export function isOldHomeBismuthPath(
    target: string,
    rest: string,
    currentHome: string,
    platform: Platform = process.platform,
): boolean {
    if (!isBismuthOwnedPath(target, rest, platform)) return false
    return bismuthHomeOf(target, platform) !== clean(currentHome, platform)
}
