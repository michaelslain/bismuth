// Tells the person on a page of the inbox where the text is that the guard of a cron run (definitionGuard.ts) took out of a
// cron or process file: it may be an edit of theirs from another editor.
import { existsSync, readdirSync, statSync } from 'node:fs'
import { basename, dirname, join, relative } from 'node:path'
import { mayDaemonWriteIn } from '../../../core/src/daemonFolders.ts'
import { createDaemonPage, readPageState, vaultPagesDir } from '../../../core/src/daemonPages.ts'
import { beginUserWrite } from '../../../core/src/daemonRuns/userWrites.ts'
import { toPosix } from '../../../core/src/posixPath.ts'
import { frontmatterVisibility, leadsTo } from '../../../core/src/visibility.ts'
import { readPlainSync } from '@bismuth/memory'
import { COPY_RETENTION_DAYS } from '../lib/config.ts'

const COPY = /\.replaced-\d{13}(?:-\d+)?(-keep)?$/

/** How much of a long name a copy has (definitionGuard.ts). */
const CUT = 60

/** Whether the file at `path` says that agents may not know all of it, or cannot be read to tell. */
function hidesItself(path: string): boolean {
    try {
        const at = statSync(path, { throwIfNoEntry: false })
        return at !== undefined && !at.isDirectory() && (frontmatterVisibility(readPlainSync(path)) ?? 'all') !== 'all'
    } catch {
        return true
    }
}

/** The line of a page on `copy`. `rel` shows a path. */
function lineOf(copy: string, rel: (path: string) => string): string {
    const original = copy.replace(COPY, '')
    // an agent can read the page, and a file name says something of a note
    const isCut = basename(original).length >= CUT
    // the cut can go through a character, of which the disk keeps a sign for none
    const start = basename(original).replace(/[\uD800-\uDBFF\uFFFD]$/, '')
    const named = isCut ? readdirSync(dirname(original)).filter(f => f.startsWith(start)).map(f => join(dirname(original), f)) : [copy, original]
    if (named.some(hidesItself)) return `- a file in ${rel(dirname(original))} that is hidden from AI: the other text is beside it`
    // two files can begin the same, so nothing tells which one it is
    if (isCut) return `- a file with a name that starts with ${rel(original)}: the other text is in ${rel(copy)}`
    return `- ${rel(original)}: ${existsSync(original) ? 'the other text' : 'the file is taken away, and its text'} is in ${rel(copy)}`
}

/** How many files a page names. */
const NAMED = 20

/** Whether such a page of `day` waits for the person. */
const hasPage = (vault: string, day: string) =>
    existsSync(vaultPagesDir(vault)) &&
    readdirSync(vaultPagesDir(vault)).some(f => f.startsWith(`kept-text-${day}-`) && f.endsWith('.md') && (readPageState(vault, f.slice(0, -3))?.status ?? 'pending') === 'pending')

/** A name that a script may have chosen, as code in the text of a page. */
const asCode = (path: string) => `\`${path.replace(/[`\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '?')}\``

/** Files a page that names each of `copies`, absolute paths. While one of the same day waits there is no second, since it says
 *  how the later copies are found: a script can make any number of them. Never throws. */
export function tellKept(vault: string, copies: string[]): void {
    try {
        const day = new Date().toISOString().slice(0, 10)
        if (copies.length === 0 || !mayDaemonWriteIn(vault, leadsTo(vaultPagesDir(vault))) || hasPage(vault, day)) return
        const slug = `kept-text-${day}-${Date.now()}`
        const rel = (path: string) => asCode(toPosix(relative(vault, path)))
        const named = copies.slice(0, NAMED).map(c => lineOf(c, rel))
        const isKept = copies.every(c => c.endsWith('-keep'))
        const body = [
            'While a cron ran, these files were changed outside Bismuth. The daemon cannot tell your edit from one of a script, so it kept what it took out, or what was there before, beside the file:',
            [...named, ...(copies.length > NAMED ? [`- and ${copies.length - NAMED} more`] : [])].join('\n'),
            'If the text you want is the kept one, copy it to the name of the file. If all is as it should be, there is nothing to do: the daemon runs none of these copies.',
            `${isKept ? 'The copies stay until you delete them.' : `The daemon deletes a copy after ${COPY_RETENTION_DAYS} days, unless you rename it.`} While this page waits, a later change today is kept in the same way and gets no page: look beside the cron or process file for a name with \`.replaced-\` and the highest number.`,
        ]
        // no write of the run that is being recorded
        const ended = beginUserWrite(vault, [`.daemon/pages/${slug}.md`])
        try {
            createDaemonPage(vault, { slug, title: 'A change to a cron or process file was set aside', body: body.join('\n\n'), source: 'bismuth' })
        } finally {
            ended?.()
        }
    } catch (e) {
        console.error(`[cron] no page tells of what was kept beside the definitions: ${e instanceof Error ? e.message : String(e)}`)
    }
}
