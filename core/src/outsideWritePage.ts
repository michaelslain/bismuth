// core/src/outsideWritePage.ts
// How the person is asked about an agent's write that would land outside the vault (outsideWrite.ts): the words both
// the chat's card and the inbox page use, and that page, which waits when nobody is there to answer a card.
import { createHash, randomUUID } from 'node:crypto'
import { readPlainSync } from '@bismuth/memory'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, sep } from 'node:path'
import type { OutsidePlace } from './chat/frames'
import { createDaemonPage, listDaemonPages, readPageFiles, vaultPagesDir, type PageAction } from './daemonPages'
import { mayWriteAt, unchecked, type OutsideWrite } from './outsideWrite'
import { canAllowAlways, pagePrint, readAsk, saveAsk, type Command } from './outsideWriteStore'
import { readDaemonEnabledSync } from './settings'

/** Characters that take no room or turn the text around them, by which a name could read as another. */
const UNSEEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800]/gu
const escaped = (c: string) => `\\u{${c.codePointAt(0)!.toString(16)}}`

/** `text` with no character in it that cannot be seen, on one line. */
const plain = (text: string): string => text.replace(UNSEEN, escaped)

/** `path` as the person reads it, the home folder as `~`. */
export function shownPath(path: string): string {
    const home = homedir()
    return plain(path === home || path.startsWith(home + sep) ? `~${path.slice(home.length)}` : path)
}

export function outsidePlace(write: OutsideWrite): OutsidePlace {
    return {
        landing: shownPath(write.landing),
        ...(write.link === undefined ? {} : { link: plain(write.link) }),
        ...(write.folder ? { folder: shownPath(write.place) } : {}),
        canAlways: canAllowAlways(write.place),
    }
}

const seen = (text: string): string => text.replace(UNSEEN, c => (c === '\n' ? c : escaped(c)))

/** `args` as they would be typed after `bismuth`. Line breaks stay, so a long text reads as one. */
export function commandLine(args: string[]): string {
    const typed = args.map(a => (/^[\w@%+=:,./-]+$/.test(a) ? a : `'${a.replaceAll("'", `'\\''`)}'`))
    return seen(['bismuth', ...typed].join(' '))
}

/** The command as the person reads it, with the text that was piped to it. */
export const commandText = ({ args, piped }: Command): string => commandLine(args) + (piped === undefined ? '' : `\n\nthe text piped to it:\n${seen(piped)}`)

/** `bismuth daemon cron create`: the command without what it was given. */
export function commandName(args: string[], words: number): string {
    return plain(['bismuth', ...args.slice(0, words)].join(' '))
}

const fenced = (text: string): string => {
    const longest = Math.max(2, ...Array.from(text.matchAll(/`+/g), m => m[0].length))
    const fence = '`'.repeat(longest + 1)
    return `${fence}\n${text}\n${fence}`
}

/** As many pages may wait for one place, so that a run gone wrong does not bury the inbox. */
const MAX_WAITING = 20
/** A command longer than this is too much to read before a yes. */
const MAX_COMMAND = 100_000

/** `full`: too many questions about that place wait already, and this command is not kept. `off`: there is no inbox to
 *  ask in, or nothing the person could be offered there. */
export type FiledPage = 'filed' | 'waiting' | 'denied' | 'full' | 'off'

/**
 * Leaves the question in the vault's inbox, with the command, which the daemon runs again on a yes. `denied` when the
 * person has said no to this very write on a page that is still there. `partly`: the command had done a part of its
 * work when it was stopped.
 */
export async function fileOutsidePage(vault: string, write: OutsideWrite, command: Command, name: string, partly = false): Promise<FiledPage> {
    if (!readDaemonEnabledSync(vault) || readPageFiles(vault) === null) return 'off'
    const key = createHash('sha256').update(JSON.stringify([write.landing, command])).digest('hex').slice(0, 12)
    const pages = listDaemonPages(vault, 90)
    let slug = ''
    for (let n = 1; ; n++) {
        slug = `allow-write-${key}${n === 1 ? '' : `-${n}`}`
        if (!existsSync(join(vaultPagesDir(vault), `${slug}.md`))) break
        const page = pages.find(p => p.slug === slug)
        if (page?.status === 'dismissed') return 'denied'
        // a page somebody changed can allow nothing any more, and one that was answered is not asking: neither counts
        if (page?.status === 'pending' && page.actions.some(a => a.allows !== undefined)) return 'waiting'
    }
    const waiting = pages.filter(p => p.status === 'pending').map(p => p.actions.find(a => a.allows !== undefined)?.allows)
    if (waiting.filter(id => id !== undefined && readAsk(vault, id)?.place === write.place).length >= MAX_WAITING) return 'full'

    // Where the inbox itself is behind such a link, the page has none of the agent's text: it is not allowed there yet.
    const mayHoldText = mayWriteAt(join(vaultPagesDir(vault), `${slug}.md`))
    const text = commandText(command)
    const showsCommand = mayHoldText && text.length <= MAX_COMMAND
    const place = outsidePlace(write)
    // a yes to one command needs the command to be read
    if (!showsCommand && !place.canAlways) return 'off'
    const id = randomUUID()
    const prompt =
        'The person allowed a write outside the vault. ' +
        (partly ? 'The command had done a part of its work when it was stopped, so first look at what it did. If running it again would do anything twice, do only the rest. Otherwise run it: call' : 'Call') +
        ` the bismuth_cli tool once with these arguments, and do nothing else: ${JSON.stringify(['link-writes', 'run', id])}. Then say in one line whether it worked.`
    // a command such as `transcribe` takes minutes
    const allow = { allows: id, prompt, timeout: 1800 }
    const actions: PageAction[] = [
        ...(showsCommand ? [{ id: 'allow', label: 'allow once', kind: 'primary' as const, ...allow }] : []),
        ...(place.canAlways ? [{ id: 'always', label: write.folder ? 'always allow in this folder' : 'always allow this file', kind: 'default' as const, ...allow, always: true }] : []),
        { id: 'deny', label: "don't allow", kind: 'danger' },
    ]
    const linked = [
        place.folder ? 'It gets there through a link in your vault, on the first line, to the folder on the second:' : 'It gets there through this link in your vault:',
        fenced([place.link, ...(place.folder ? [place.folder] : [])].join('\n')),
    ]
    const named = ['The command names that place itself. It is in this folder:', fenced(place.folder ?? '')]
    const body = [
        `\`${name}\` wants to write to a place outside your vault:`,
        fenced(place.landing),
        ...(place.link === undefined ? named : linked),
        ...(showsCommand
            ? [`The command, which runs again${partly ? ', or the rest of it,' : ''} when you allow it:`, fenced(text)]
            : ['The command is not shown, because it is very long or because this inbox is itself outside your vault. It runs again when you allow it.']),
    ].join('\n\n')
    const input = { slug, title: 'Allow a write outside your vault?', body, actions, source: 'bismuth' }
    const file = () => createDaemonPage(vault, input, { asksToWrite: true })
    const { path } = mayHoldText ? file() : await unchecked(file)
    saveAsk(vault, id, {
        slug,
        print: pagePrint(readPlainSync(join(vault, path))),
        path: write.path,
        replaces: write.replaces,
        landing: write.landing,
        place: write.place,
        folder: write.folder,
        command,
    })
    return 'filed'
}
