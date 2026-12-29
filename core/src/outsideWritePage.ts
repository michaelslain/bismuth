// core/src/outsideWritePage.ts
// How the person is asked about an agent's write that would land outside the vault, or its change of a background
// process (outsideWrite.ts): the words both
// the chat's card and the inbox page use, and that page, which waits when nobody is there to answer a card.
import { createHash, randomUUID } from 'node:crypto'
import { readPlainSync } from '@bismuth/memory'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, relative, sep } from 'node:path'
import type { OutsidePlace, OutsideShown, ProcessAsk } from './chat/frames'
import { createDaemonPage, listDaemonPages, readPageFiles, vaultPagesDir, type PageAction } from './daemonPages'
import { isProcessChange, landingsOf, mayWriteAt, unchecked, type Asked, type OutsideWrite, type ProcessChange } from './outsideWrite'
import { canAllowAlways, pagePrint, readAsk, saveAsk, type AskedPlace, type Command, type OutsideAsk } from './outsideWriteStore'
import { FULL_AUTO_KEY, fullAutoOf } from './fullAuto'
import { toPosix } from './posixPath'
import { CHANGE_WORDS } from './processChange'
import { readDaemonEnabledSync } from './settings'
import { fileRestrictedNow, leadsTo, type VisibilityChannel } from './visibility'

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
    }
}

/** The button that allows every write there from now on. None where one of the places may be allowed only once. */
function alwaysLabel(writes: OutsideWrite[]): string | undefined {
    if (!writes.every(w => canAllowAlways(w.place))) return undefined
    const folders = new Set(writes.filter(w => w.folder).map(w => w.place)).size
    const files = new Set(writes.filter(w => !w.folder).map(w => w.place)).size
    if (folders + files === 1) return folders ? 'always allow in this folder' : 'always allow this file'
    if (files === 0) return 'always allow in these folders'
    return folders === 0 ? 'always allow these files' : 'always allow these places'
}

/** `writes`, those that get out the same way after each other. */
export function outsideShown(writes: OutsideWrite[]): OutsideShown {
    const byWay = Map.groupBy(writes, w => JSON.stringify([w.link, w.place]))
    const always = alwaysLabel(writes)
    return { places: [...byWay.values()].flat().map(outsidePlace), ...(always && { always }) }
}

export const processAsk = ({ action, name, definition }: ProcessChange): ProcessAsk => ({
    action,
    what: CHANGE_WORDS[action],
    name: plain(name),
    definition: seen(definition),
})

/** `asked` with nothing in it of a note that is hidden from `channel`: its page and card are in what agents can read. */
export async function asMayBeShown<T extends Asked>(asked: T, channel: VisibilityChannel): Promise<T> {
    if (!isProcessChange(asked) || asked.action === 'create') return asked
    const { vault, path } = asked
    // with links on the way it may be another note, which only its own place tells
    const real = leadsTo(join(vault, path))
    const own = relative(vault, real)
    const isInVault = own !== '' && !own.startsWith('..') && !isAbsolute(own)
    const isHidden = await fileRestrictedNow(vault, path, channel)
        .then(is => is || (isInVault && toPosix(own) !== path && fileRestrictedNow(vault, toPosix(own), channel)))
        .catch(() => true)
    return isHidden ? { ...asked, definition: `hidden from AI: open ${path} to read them` } : asked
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

/** What the page and the card say where the setting is on, but not by the person's hand. */
export const UNCONFIRMED = `\`${FULL_AUTO_KEY}\` is on in your settings, but it was not you who turned it on in Bismuth, so agents still ask. To stop that, turn it off and on again in Bismuth.`

/** As many pages may wait for one place, so that a run gone wrong does not bury the inbox. */
const MAX_WAITING = 20
/** A command longer than this is too much to read before a yes. */
const MAX_COMMAND = 100_000
/** The same for what is said of its places. */
const MAX_PLACES = 1_000_000

/** `full`: too many questions about that place wait already, and this command is not kept. `off`: there is no inbox to
 *  ask in, or nothing the person could be offered there. */
export type FiledPage = 'filed' | 'waiting' | 'denied' | 'full' | 'off'

/** What a question says beside the command, and what its buttons allow. */
type Question = {
    /** What the slugs of its pages start with. */
    slug: string
    title: string
    /** `name` is that of the command. */
    says: (name: string) => string[]
    /** What the person allowed, as the daemon is told. */
    allowed: string
    /** The button that allows more than this one command, where there may be one. */
    always?: string
    /** Too many pages may not wait for one of these places. */
    ask: Pick<OutsideAsk, 'places' | 'process'>
}

const askedPlace = ({ path, replaces, landing, place, folder }: OutsideWrite): AskedPlace => ({ path, replaces, landing, place, folder })

/** How the command gets to `places`, for a question about more than one. */
function waysThere(places: OutsidePlace[]): string[] {
    const linked = new Set(places.filter(p => p.link !== undefined).map(p => (p.folder ? `${p.link} -> ${p.folder}` : p.link!)))
    const named = new Set(places.filter(p => p.link === undefined).map(p => p.folder ?? ''))
    return [
        ...(linked.size ? ['These links in your vault lead there:', fenced([...linked].join('\n'))] : []),
        ...(named.size ? [`The command names ${linked.size ? 'the others' : 'these places'} itself, in:`, fenced([...named].join('\n'))] : []),
    ]
}

function wayThere(place: OutsidePlace): string[] {
    if (place.link === undefined) return ['The command names that place itself. It is in this folder:', fenced(place.folder ?? '')]
    return [
        place.folder ? 'It gets there through a link in your vault, on the first line, to the folder on the second:' : 'It gets there through this link in your vault:',
        fenced([place.link, ...(place.folder ? [place.folder] : [])].join('\n')),
    ]
}

function writeQuestion(writes: OutsideWrite[]): Question {
    const { places, always } = outsideShown(writes)
    const isOne = places.length === 1
    return {
        slug: 'allow-write',
        title: isOne ? 'Allow a write outside your vault?' : `Allow writes to ${places.length} places outside your vault?`,
        says: name => [
            `\`${name}\` wants to write to ${isOne ? 'a place' : `${places.length} places`} outside your vault:`,
            fenced(places.map(p => p.landing).join('\n')),
            ...(isOne ? wayThere(places[0]!) : waysThere(places)),
        ],
        allowed: isOne ? 'a write outside the vault' : `its writes to ${places.length} places outside the vault`,
        ...(always && { always }),
        ask: { places: writes.map(askedPlace) },
    }
}

function processQuestion(change: ProcessChange): Question {
    const { action, what, name, definition } = processAsk(change)
    return {
        slug: 'allow-process',
        title: `Allow an agent to ${what}?`,
        says: command => [`\`${command}\` wants to ${what}:`, fenced(name), 'Its settings, with what it runs:', fenced(definition)],
        allowed: 'a change of a background process',
        ask: { places: [{ path: change.path, replaces: false, landing: change.landing, place: 'process', folder: false }], process: { action, name: change.name } },
    }
}

/**
 * Leaves the question in the vault's inbox, with the command, which the daemon runs again on a yes. `denied` when the
 * person has said no to these very writes, or this change, on a page that is still there. `partly`: the command had done a part of its
 * work when it was stopped.
 */
export async function fileOutsidePage(vault: string, wanted: Asked, command: Command, name: string, partly = false): Promise<FiledPage> {
    if (!readDaemonEnabledSync(vault) || readPageFiles(vault) === null) return 'off'
    const asked = await asMayBeShown(wanted, 'daemon')
    const question = isProcessChange(asked) ? processQuestion(asked) : writeQuestion(asked.writes)
    const landings = landingsOf(asked)
    const key = createHash('sha256').update(JSON.stringify([landings.length === 1 ? landings[0] : landings, command])).digest('hex').slice(0, 12)
    const pages = listDaemonPages(vault, 90)
    let slug = ''
    for (let n = 1; ; n++) {
        slug = `${question.slug}-${key}${n === 1 ? '' : `-${n}`}`
        if (!existsSync(join(vaultPagesDir(vault), `${slug}.md`))) break
        const page = pages.find(p => p.slug === slug)
        if (page?.status === 'dismissed') return 'denied'
        // a page somebody changed can allow nothing any more, and one that was answered is not asking: neither counts
        if (page?.status === 'pending' && page.actions.some(a => a.allows !== undefined)) return 'waiting'
    }
    const waiting = pages.filter(p => p.status === 'pending').map(p => p.actions.find(a => a.allows !== undefined)?.allows)
    const waitFor = waiting.map(id => (id === undefined ? [] : (readAsk(vault, id)?.places ?? []).map(p => p.place)))
    if (question.ask.places.some(({ place }) => waitFor.filter(w => w.includes(place)).length >= MAX_WAITING)) return 'full'

    // Where the inbox itself is behind such a link, the page has none of the agent's text: it is not allowed there yet.
    const mayHoldText = mayWriteAt(join(vaultPagesDir(vault), `${slug}.md`))
    const text = commandText(command)
    const says = [...question.says(name), ...(fullAutoOf(vault) === 'unconfirmed' ? [UNCONFIRMED] : [])]
    const showsCommand = mayHoldText && text.length <= MAX_COMMAND && says.join('').length <= MAX_PLACES
    // a yes to one command needs the command to be read
    if (!showsCommand && !question.always) return 'off'
    const id = randomUUID()
    const prompt =
        `The person allowed ${question.allowed}. ` +
        (partly ? 'The command had done a part of its work when it was stopped, so first look at what it did. If running it again would do anything twice, do only the rest. Otherwise run it: call' : 'Call') +
        ` the bismuth_cli tool once with these arguments, and do nothing else: ${JSON.stringify(['link-writes', 'run', id])}. Then say in one line whether it worked.`
    // a command such as `transcribe` takes minutes
    const allow = { allows: id, prompt, timeout: 1800 }
    const actions: PageAction[] = [
        ...(showsCommand ? [{ id: 'allow', label: 'allow once', kind: 'primary' as const, ...allow }] : []),
        ...(question.always ? [{ id: 'always', label: question.always, kind: 'default' as const, ...allow, always: true }] : []),
        { id: 'deny', label: "don't allow", kind: 'danger' },
    ]
    const body = [
        ...says,
        ...(showsCommand
            ? [`The command, which runs again${partly ? ', or the rest of it,' : ''} when you allow it:`, fenced(text)]
            : ['The command is not shown, because it is very long or because this inbox is itself outside your vault. It runs again when you allow it.']),
    ].join('\n\n')
    const input = { slug, title: question.title, body, actions, source: 'bismuth' }
    const file = () => createDaemonPage(vault, input, { asksToWrite: true })
    const { path } = mayHoldText ? file() : await unchecked(file)
    saveAsk(vault, id, {
        slug,
        print: pagePrint(readPlainSync(join(vault, path))),
        ...question.ask,
        command,
    })
    return 'filed'
}
