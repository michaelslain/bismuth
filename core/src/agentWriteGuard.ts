// core/src/agentWriteGuard.ts
// Holds a session's file tools to where its shell may write (agentWriteReach.ts), as a hook before each tool
// call: a session may run with its permission prompts off, and Claude Code's deny rules cannot say "everywhere
// but here". The hook runs for a subagent's calls too. It also asks the settings' own check about a write of
// `.settings` (settingsGuard.ts), asks the person about a write outside, keeps a search from naming a hidden
// place, and makes the copy that stands in for a git worktree (hiddenFreeCopy.ts).
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, isAbsolute, join, resolve } from 'node:path'
import { parse as parseYaml } from 'yaml'
import { readChatVisibilityFrom, readVaultSettingsDocSync, SETTINGS_SHAPES } from '@bismuth/memory'
import type { Options } from '@anthropic-ai/claude-agent-sdk'
import { bismuthHome } from './bismuthHome'
import { folderRulesOf } from './folderVisibility'
import { agentSettingsDir } from './claudeArgs'
import { hasManagedRulesOnly } from './claudeSettings'
import { COPY_NOTE, isInCopy, makeHiddenFreeCopy, removeHiddenFreeCopy } from './hiddenFreeCopy'
import { commandPrint, isInOwnFolder, takeOnce } from './outsideWriteStore'
import { hiddenNamesIn, searchBudget } from './secondNames'
import { settingsToolVerdict, type SettingsToolVerdict } from './settingsGuard'
import { findProcessVaults, processVaults, processWriteRefusal } from './processWriteGuard'
import { textAfter } from './toolEdit'
import {
    absDenyPaths, AGENT_PROTECTED_PATHS, bothSpellings, closedPlaces, foldedOfOthers, holdsHiddenOfOthers, hasUnruledOfOthers, holdsUnruledOfOthers, isDeniedPath, isHiddenByOthers, isNoteEntry, hiddenByAnyName, hasNameOutside, leadsTo, normalizeForCompare,
    unseenForms, settingsOfOthers, vaultsThatHide, type DenyEntry,
} from './visibility'
import {
    hiddenRefusal, learnCalledSkill, namedFiles, OWN_FOLDER_REFUSAL, placesByName, toolWriteRefusal, WORKTREE_REFUSAL, worktreeRefusal, writeVerdict, writtenPath, type WriteReach,
} from './agentWriteReach'
import { makesOwnWorktrees } from './claudeWorktrees'

export type SessionHooks = NonNullable<Options['hooks']>
type PreToolUse = NonNullable<SessionHooks['PreToolUse']>[number]['hooks'][number]
type Call = { tool_name: string; tool_input: unknown; cwd?: string; permission_mode?: string }

const answer = (permissionDecision: 'allow' | 'deny' | 'ask', permissionDecisionReason?: string) => ({
    hookSpecificOutput: { hookEventName: 'PreToolUse' as const, permissionDecision, ...(permissionDecisionReason && { permissionDecisionReason }) },
})

const failed = (e: unknown) => `The check of where this file lands failed: ${e instanceof Error ? e.message : String(e)}`

/** What the call means for the settings of the vault. A check that breaks refuses. */
export function settingsVerdict(tool: string, input: unknown, cwd: string, vault: string): SettingsToolVerdict {
    try {
        return settingsToolVerdict(tool, input, cwd, vault)
    } catch (e) {
        return { kind: 'refuse', reason: `The check of this change of the settings failed: ${e instanceof Error ? e.message : String(e)}` }
    }
}

/** Why `reach` does not allow a call. A check that breaks is a reason too. */
export function refusalFor(tool: string, input: unknown, cwd: string, reach: WriteReach): string | undefined {
    const settings = settingsVerdict(tool, input, cwd, reach.vaultRoot)
    if (settings.kind !== 'other') return settings.kind === 'refuse' ? settings.reason : undefined
    try {
        return toolWriteRefusal(tool, input, cwd, reach)
    } catch (e) {
        return failed(e)
    }
}

/** Whether a refused call stays refused where a person is there to answer. */
function isFinal(tool: string, input: unknown, cwd: string, reach: WriteReach): boolean {
    try {
        const path = writtenPath(tool, input)
        return (
            settingsVerdict(tool, input, cwd, reach.vaultRoot).kind === 'refuse' ||
            worktreeRefusal(tool, input, reach) !== undefined ||
            hiddenRefusal(tool, input, cwd, reach) !== undefined ||
            (path !== undefined && writeVerdict(path, cwd || reach.vaultRoot, reach).kind === 'never')
        )
    } catch {
        return true
    }
}

/** For a call that writes outside and needs the person's yes: the yes given, or why not. Undefined for any other call. */
async function askOutside(call: Call, reach: WriteReach): Promise<{ yes: true } | { no: string } | undefined> {
    const path = writtenPath(call.tool_name, call.tool_input)
    const cwd = call.cwd || reach.vaultRoot
    if (path === undefined || hiddenRefusal(call.tool_name, call.tool_input, cwd, reach) !== undefined) return undefined
    const verdict = writeVerdict(path, cwd, reach)
    if (verdict.kind !== 'ask') return undefined
    const command = { args: [call.tool_name, verdict.landing], cwd }
    const places = () => placesByName(call.tool_name, call.tool_input, cwd)
    const asked = JSON.stringify(places())
    // the path may lead elsewhere by the time of the answer
    const yes = () => {
        const now = places()
        return now.includes(verdict.landing) && JSON.stringify(now) === asked
            ? { yes: true as const }
            : { no: `Where ${path} leads changed while they were being asked, so it was not written. Try again.` }
    }
    // a yes that came after the last try gave up is kept for this one
    if (takeOnce(verdict.asked.vault, commandPrint(command)).includes(verdict.landing)) return yes()
    if (!reach.ask) return undefined
    const said = await reach.ask(verdict.asked, command)
    if (said === 'allow') return yes()
    return {
        no: said === 'deny'
            ? `The person said no to writing ${verdict.landing}. Do not try another way.`
            : `A card in this chat asks the person whether you may write ${verdict.landing}, and they have not answered. Say so, and try again once they have said yes.`,
    }
}

/** As long as Claude Code waits for the check, which is longer than the person is given to answer (outsideAsk.ts). */
const CHECK_SECONDS = 300

/** `hooks` with every call checked first. A refused call does not reach the hooks after the check: it changes
 *  nothing, so a run's recorder has nothing to open.
 *
 *  A write of the settings goes by their own check. A write outside what the shell may write goes by the rule of the
 *  `bismuth` command, and the person is asked where `reach` can ask. Where a person is there to answer, `asksPerson`
 *  says in which permission modes another refused write goes to them instead, whatever they or their settings allowed
 *  for good. A write to a hidden place is refused in every mode.
 *
 *  The check comes before the write, so a script that swaps a folder for a link in between can still win. */
export function guardWrites(
    reach: WriteReach,
    hooks: SessionHooks = {},
    asksPerson: (permissionMode: string | undefined) => boolean = () => false,
): SessionHooks {
    const search = searchGuard(reach.entries, reach)
    const guard = (then: PreToolUse[]): PreToolUse => async (input, id, options) => {
        const call = input as unknown as Call
        if (OPENS.test(call.tool_name)) {
            const found = await search(input, id, options)
            if ('hookSpecificOutput' in found) return found
        }
        const settings = settingsVerdict(call.tool_name, call.tool_input, call.cwd ?? '', reach.vaultRoot)
        if (settings.kind === 'refuse') return answer('deny', settings.reason)
        let said: { yes: true } | { no: string } | undefined
        if (settings.kind === 'other') {
            await learnCalledSkill(call.tool_name, call.tool_input, reach)
            try {
                said = await askOutside(call, reach)
            } catch (e) {
                return answer('deny', failed(e))
            }
            if (said && 'no' in said) return answer('deny', said.no)
            const refusal = said ? undefined : refusalFor(call.tool_name, call.tool_input, call.cwd ?? '', reach)
            if (refusal !== undefined) return answer(asksPerson(call.permission_mode) && !isFinal(call.tool_name, call.tool_input, call.cwd ?? '', reach) ? 'ask' : 'deny', refusal)
            // a place that needs no yes may be the settings of a vault inside this one, or where a link of some vault keeps its processes
            const held = (await heldPlace(call, reach.vaultRoot)) ?? (said ? undefined : await heldProcess(call, reach.vaultRoot))
            if (held !== undefined) return answer('deny', held)
        }
        let out = {}
        for (const hook of then) out = { ...out, ...(await hook(input, id, options)) }
        // the person has just said yes: no second card for the same write
        return said ? { ...out, ...answer('allow') } : out
    }
    const before = hooks.PreToolUse ?? []
    // Claude Code asks this hook for the folder an agent works in, in place of `git worktree add`, which would check out
    // the hidden notes. A workflow can ask for one too, which no tool call shows. A hook of the person's own runs as
    // well and copies everything, so then none is made here either.
    const makeCopy = async () => {
        if (makesOwnWorktrees(reach.vaultRoot, reach.sources)) throw new Error(WORKTREE_REFUSAL)
        const worktreePath = await makeHiddenFreeCopy(reach.vaultRoot, reach.entries, reach.channel)
        return { hookSpecificOutput: { hookEventName: 'WorktreeCreate' as const, worktreePath } }
    }
    const removeCopy = async (input: unknown) => {
        const path = (input as { worktree_path?: unknown }).worktree_path
        if (typeof path !== 'string' || !removeHiddenFreeCopy(path)) throw new Error('This is no folder that this session made, so it stays.')
        return {}
    }
    const toldOfCopy = (event: 'SubagentStart' | 'PostToolUse') => async (input: unknown) => {
        const { cwd, tool_response } = input as { cwd?: string; tool_response?: { worktreePath?: unknown } }
        const at = event === 'PostToolUse' && typeof tool_response?.worktreePath === 'string' ? tool_response.worktreePath : cwd
        return at !== undefined && isInCopy(at) ? { hookSpecificOutput: { hookEventName: event, additionalContext: COPY_NOTE } } : {}
    }
    return {
        ...hooks,
        WorktreeCreate: [{ hooks: [makeCopy] }],
        WorktreeRemove: [{ hooks: [removeCopy] }],
        UserPromptSubmit: [...(hooks.UserPromptSubmit ?? []), { hooks: [mentionGuard(reach.entries, reach)] }],
        SubagentStart: [...(hooks.SubagentStart ?? []), { hooks: [toldOfCopy('SubagentStart')] }],
        PostToolUse: [...(hooks.PostToolUse ?? []), { matcher: 'EnterWorktree', hooks: [toldOfCopy('PostToolUse')] }],
        PreToolUse: [{ ...before[0], timeout: CHECK_SECONDS, hooks: [guard(before.flatMap(m => m.hooks))] }],
    }
}

/** Why `call` may not have a daemon run something else (processWriteGuard.ts). A check that breaks is a reason too. */
async function heldProcess({ tool_name, tool_input, cwd }: Call, vault: string): Promise<string | undefined> {
    if (writtenPath(tool_name, tool_input) === undefined) return undefined
    try {
        await findProcessVaults(vault)
        return processWriteRefusal(tool_name, tool_input, placesByName(tool_name, tool_input, cwd || vault), vault)
    } catch (e) {
        return failed(e)
    }
}

/** The vault whose settings the file at `place` holds, or would hold: a `settings.yaml` is that only in a folder that is a
 *  vault already, since other programs have files of that name. */
function settingsRootOf(place: string): string | undefined {
    const [file] = SETTINGS_SHAPES as [string]
    const shape = SETTINGS_SHAPES.find(s => normalizeForCompare(place).endsWith(normalizeForCompare(`/${s}`)))
    if (shape === undefined) return undefined
    const root = place.slice(0, -shape.length - 1)
    return shape === 'settings.yaml' && ![file, '.daemon'].some(n => existsSync(join(root, n))) ? undefined : root
}

/** Why `call` may not write where it lands: in the folder where Bismuth keeps the list of vaults and what the person allowed,
 *  or in the settings of a vault what is the person's alone to change, whether this machine lists that vault or not. */
async function heldPlace({ tool_name, tool_input, cwd }: Call, vault: string): Promise<string | undefined> {
    const from = cwd || vault
    if (writtenPath(tool_name, tool_input) === undefined) return undefined
    try {
        await findProcessVaults(vault)
        const places = placesByName(tool_name, tool_input, from).filter(p => p !== null)
        // the vault itself may be kept in there
        const isOwn = (place: string) => isInOwnFolder(vault) && isWithin(normalizeForCompare(place), normalizeForCompare(leadsTo(vault)))
        if (places.some(p => isInOwnFolder(p) && !isOwn(p))) return OWN_FOLDER_REFUSAL
        // the settings may be a link to a file of any name
        const byName = [...places, ...namedFiles(tool_name, tool_input, from)].flatMap(p => settingsRootOf(p) ?? [])
        const byLink = processVaults(vault).filter(root => SETTINGS_SHAPES.some(s => places.some(p => normalizeForCompare(p) === normalizeForCompare(leadsTo(join(root, s))))))
        for (const root of new Set([...byName, ...byLink])) {
            const settings = settingsVerdict(tool_name, tool_input, from, root)
            if (settings.kind === 'refuse') return settings.reason
        }
        return undefined
    } catch (e) {
        return failed(e)
    }
}

/** `hooks` with the check of a write of the settings of `vault` first, for a session that has no other check of its
 *  writes: the person's lock holds there too, and no change may loosen what is hidden. So are {@link heldPlace} and
 *  {@link heldProcess}. */
export function guardSettings(vault: string, hooks: SessionHooks = {}): SessionHooks {
    const guard: PreToolUse = async input => {
        const call = input as unknown as Call
        const settings = settingsVerdict(call.tool_name, call.tool_input, call.cwd ?? '', vault)
        const refusal = settings.kind === 'refuse' ? settings.reason : ((await heldPlace(call, vault)) ?? (await heldProcess(call, vault)))
        return refusal === undefined ? {} : answer('deny', refusal)
    }
    return { ...hooks, PreToolUse: [...(hooks.PreToolUse ?? []), { matcher: 'Write|Edit|MultiEdit|NotebookEdit', hooks: [guard] }] }
}

/** The folders a search may look in: the one it names, or else the working folder, and where a pattern for file names
 *  leads from there. One that leads up again behind a wildcard may lead anywhere. */
function searchedFolders(tool: string | undefined, { path, pattern }: { path?: unknown; pattern?: unknown }, cwd: string): string[] {
    const from = (at: string, folder: string) => at === '~' || at.startsWith('~/') ? join(homedir(), at.slice(1)) : isAbsolute(at) ? at : join(folder, at)
    const named = typeof path === 'string' ? Array.from(new Set([path, path.trim()])).map(p => from(p, cwd)) : [from('', cwd)]
    if (tool !== 'Glob' || typeof pattern !== 'string') return named
    const plain = pattern.trim().split(/[*?[{\\]/, 1)[0]!
    const rest = pattern.trim().slice(plain.length)
    if (/\.\.|[{,][/~]/.test(rest)) return ['/']
    return [...named, ...named.map(folder => from(rest ? plain.slice(0, plain.lastIndexOf('/') + 1) : plain, folder))]
}

const SEARCHES = /^(Grep|Glob)$/
const READS = /^(Read|NotebookRead)$/
/** The tools that open a file by its path, or search, and the shell, whose command may name one. */
const OPENS = /^(Bash|Grep|Glob|Read|Write|Edit|MultiEdit|NotebookEdit|NotebookRead)$/

const NAMES_HIDDEN = 'This path is off-limits to AI sessions by the visibility settings of this vault. Do not try to reach it another way.'

const HOLDS_HIDDEN =
    'This version of Claude Code cannot be trusted to leave a hidden file out of a search of this folder. ' +
    'Search it with `grep -r` or `rg` in the shell, which leaves such a file out by itself, or search a narrower folder.'

const HOLDS_OTHERS = 'This folder holds files that another vault on this computer hides from AI sessions. Search a folder without them.'

const OTHERS_FILE = 'Another vault on this computer hides this file from AI sessions. Do not try to reach it another way.'

const SECOND_NAME = 'This file is hidden from AI sessions under another name. Do not try to reach it another way.'

/** The session that searches: its vault, and whether its Claude Code leaves a hidden file out of Grep and Glob. */
type SearchIn = { vaultRoot: string; skipsHidden?: boolean }

const isWithin = (path: string, folder: string) => path === folder || path.startsWith(folder.endsWith('/') ? folder : `${folder}/`)

/** `path` with its links followed and each name as the disk spells it, or as it is where there is nothing. */
function realOf(path: string): string {
    try {
        return realpathSync.native(path)
    } catch {
        return resolve(path)
    }
}

/** Tells a place that the session's own vault hides, by the rules of the session and by the folders that are shut whole. With
 *  `isFile`, for one file, a folder that is shut to the shell for some files of another vault in it does not count. */
function hiddenHere(entries: DenyEntry[], vaultRoot: string, isFile = false): (path: string) => boolean {
    const unhidden = new Set([...AGENT_PROTECTED_PATHS.flatMap(p => bothSpellings(join(vaultRoot, p))), ...(isFile ? foldedOfOthers(entries) : [])].map(p => normalizeForCompare(p)))
    const places = closedPlaces(entries, vaultRoot).map(p => normalizeForCompare(p)).filter(p => !unhidden.has(p))
    const names = (path: string) => isDeniedPath(entries, path) || places.some(p => isWithin(normalizeForCompare(path), p))
    return path => names(path) || names(realOf(path))
}

/** Why a search of `folders` may not run. `own` is what the session's own vault hides. A Claude Code that leaves hidden
 *  files out of a search (`skipsHidden`) is refused only a search that names a hidden place; another one, a search of
 *  a folder that holds one. What another
 *  vault hides is in `entries` and goes by the same rule. */
function searchRefusal(folders: string[], entries: DenyEntry[], own: SearchIn, opens?: { glob?: unknown }): string | undefined {
    const notes = entries.filter(e => (isNoteEntry(e) || e.kind === 'chat') && !e.abs.endsWith('/.git'))
    if (folders.some(hiddenHere(entries, own.vaultRoot))) return NAMES_HIDDEN
    if (folders.some(folder => holdsUnruledOfOthers(entries, folder))) return HOLDS_OTHERS
    if (folders.some(hiddenByAnyName(entries, own.vaultRoot))) return SECOND_NAME
    const twice = opens ? secondNamesUnder(folders, entries, own.vaultRoot) : []
    if (twice.some(p => !leavesOut(patternsIn(opens?.glob), basename(p)))) {
        const names = patternsFor(twice)
        return leaveOut(twice, `with the glob \`!${names.length > 1 ? `{${names.join(',')}}` : names[0]}\``)
    }
    if (own.skipsHidden && !hasManagedRulesOnly()) return undefined
    const hidden = [...absDenyPaths(notes), ...unseenForms(entries)].map(p => normalizeForCompare(p))
    const holds = (folder: string) => hidden.some(p => isWithin(p, normalizeForCompare(folder)))
    if (folders.some(f => holds(f) || holds(realOf(f)))) return HOLDS_HIDDEN
    return folders.some(folder => holdsHiddenOfOthers(entries, folder)) ? HOLDS_OTHERS : undefined
}

/** The files under `folders` that are hidden under another name, outside every vault. In a vault the rules leave them out. */
function secondNamesUnder(folders: string[], entries: DenyEntry[], vaultRoot: string): string[] {
    if (!hasNameOutside(entries)) return []
    const vaults = [vaultRoot, ...vaultsThatHide(entries)].map(realOf)
    const isHidden = hiddenByAnyName(entries, vaultRoot)
    const budget = searchBudget()
    return Array.from(new Set(folders.map(realOf))).flatMap(folder => hiddenNamesIn(folder, isHidden, at => vaults.some(v => isWithin(at, v)), budget))
}

/** `name` as a pattern for file names, with no sign in it that a shell or a search reads as another. */
const asPattern = (name: string) => name.replace(/[^\p{L}\p{N}._-]/gu, '?')

/** Whether `patterns` for file names, in their order, leave out the files called `name`. The last that fits one decides, and one
 *  with a folder in it is taken to fit where that cannot be told. */
function leavesOut(patterns: { pattern: string; isOut: boolean }[], name: string): boolean {
    const last = patterns.findLast(({ pattern, isOut }) => {
        const tail = pattern.slice(pattern.lastIndexOf('/') + 1)
        if (isOut) return !/^!|\//.test(pattern) && new Bun.Glob(pattern).match(name)
        return /\{[^}]*\//.test(pattern) || new Bun.Glob(tail).match(name)
    })
    return last ? last.isOut : patterns.some(p => !p.isOut)
}

/** What the `glob` of a search says, which may be more than one with spaces or commas between them. */
const patternsIn = (glob: unknown) =>
    (typeof glob === 'string' ? glob.split(/\s+/).filter(Boolean).flatMap(g => (g.includes('{') ? [g] : g.split(',').filter(Boolean))) : []).map(g => (g.startsWith('!') ? { pattern: g.slice(1), isOut: true } : { pattern: g, isOut: false }))

const patternsFor = (paths: string[]): string[] => Array.from(new Set(paths.map(p => asPattern(basename(p)))))

const leaveOut = (names: string[], how: string) =>
    `${names.slice(0, 5).join(', ')}${names.length > 5 ? ` and ${names.length - 5} more` : ''} ${names.length > 1 ? 'are' : 'is'} hidden from AI sessions under another name. The rest can be searched: do it ${how}, or in a narrower folder.`

/** Why a file tool may not open what it names: this vault or another one hides it. Not every such file has a rule
 *  (`withOtherVaults`), and where an organisation has Claude Code take no rules but its own, none has. A write in this vault has
 *  a check of its own ({@link guardWrites}). */
function fileRefusal(input: unknown, cwd: string, entries: DenyEntry[], vaultRoot: string, isRead: boolean): string | undefined {
    const { file_path, notebook_path } = (input ?? {}) as Record<string, unknown>
    const named = [file_path, notebook_path].filter(p => typeof p === 'string').flatMap(p => [p, p.trim()])
    const places = named.map(p => resolve(cwd, fromHome(p)))
    if (places.some(p => isHiddenByOthers(entries, p) || isHiddenByOthers(entries, realOf(p)))) return OTHERS_FILE
    if (isRead && places.some(hiddenHere(entries, vaultRoot, true))) return NAMES_HIDDEN
    return places.some(hiddenByAnyName(entries, vaultRoot)) ? SECOND_NAME : undefined
}

/** How many names a command is looked through for, how many `{…}` of it are read, and how many of its words: a check must not
 *  hold up the session. */
const MOST_LOOKED_AT = 20_000
const MOST_CHOICES = 500
const MOST_WORDS = 2_000

/** The longest word that can be a path. */
const LONGEST_PATH = 4_096

/** Why a command may not run: a word of it names a hidden file by a second name. The sandbox of the shell knows a file by its
 *  path alone. What a program finds by itself is not seen here. */
function commandRefusal(input: unknown, cwd: string, entries: DenyEntry[], vaultRoot: string): string | undefined {
    const { command } = (input ?? {}) as { command?: unknown }
    if (typeof command !== 'string' || !hasNameOutside(entries)) return undefined
    // a name that is there to be left out is opened by nothing
    const isLeftOut = (w: string, i: number, part: string[]) => /^--(exclude|ignore)=/.test(w) || (i > 1 && /^--(exclude|ignore)$/.test(part[i - 1]!)) || (part[i - 1] === '-name' && isNot(part[i - 2]) && part.slice(0, i).some(p => basename(p) === 'find'))
    const parts = partsOf(command)
    const words = Array.from(new Set(parts.flatMap(part => part.filter((w, i) => !isLeftOut(w, i, part)))))
        .filter(w => w.length <= LONGEST_PATH)
        .slice(0, MOST_WORDS)
        .flatMap(w => (/^[\w-]+=./.test(w) ? [w, w.slice(w.indexOf('=') + 1)] : [w]))
        .map(ofHome)
    // a word may start in a folder that another one names, as after `cd`
    const from = [cwd, ...words.flatMap(w => folderIn(cwd, w)).slice(0, 20)]
    const isHidden = hiddenByAnyName(entries, vaultRoot)
    const budget = { left: MOST_LOOKED_AT, choices: MOST_CHOICES }
    for (const folder of from)
        for (const w of words) {
            const found = filesOf(resolve(quoted(folder), w), budget).find(isHidden)
            if (found !== undefined) return `The command names ${found}. ${SECOND_NAME} Run the command without it.`
        }
    return walkRefusal(parts, Array.from(new Set(from)), entries, vaultRoot)
}

const ofHome = (word: string) => fromHome(word.replace(/^\$HOME(?=\/|$)/, homedir()))

/** The folder that a word names from `cwd`, or that its pattern starts in. */
function folderIn(cwd: string, word: string): string[] {
    const sign = word.search(/[*?[{]/)
    const at = resolve(cwd, literal(sign < 0 ? word : word.slice(0, word.lastIndexOf('/', sign) + 1)))
    try {
        return statSync(at).isDirectory() ? [at] : []
    } catch {
        return []
    }
}

const isNot = (word: string | undefined) => word === '!' || word === '-not'

/** The programs that open every file of a folder, by themselves or with an option, and how each is told to leave files out. A
 *  pattern after `!` is one to leave out for those of `glob`. */
const SEARCHERS: { program: RegExp; option?: RegExp; out?: RegExp; also?: RegExp; glob?: RegExp }[] = [
    { program: /^rg$/, glob: /^(--i?glob(?:=|$)|-[a-zA-Z0-9]*?g)(.*)$/s },
    { program: /^(ugrep|ug)$/, out: /^(--exclude(?:=|$))(.*)$/s, also: /^(--include(?:=|$))(.*)$/s, glob: /^(--i?glob(?:=|$)|-[a-zA-Z0-9]*?g)(.*)$/s },
    { program: /^(ag|ack)$/, out: /^(--ignore(?:=|$))(.*)$/s },
    { program: /^rgrep$/, out: /^(--exclude(?:=|$))(.*)$/s, also: /^(--include(?:=|$))(.*)$/s },
    { program: /^[efz]?grep$/, option: /^(-[a-zA-Z0-9]*[rR][a-zA-Z0-9]*|--(dereference-)?recursive|--directories=recurse|(-[a-zA-Z]*d)?recurse)$/, out: /^(--exclude(?:=|$))(.*)$/s, also: /^(--include(?:=|$))(.*)$/s },
    { program: /^find$/, option: /^(-exec(dir)?|xargs|read)$/ },
    { program: /^fd$/, option: /^(-x|-X|--exec(-batch)?|xargs)$/, out: /^(--exclude(?:=|$)|-E)(.*)$/s },
]
/** A word that runs the command after it, and one that may stand before a command. */
const STARTS = /^(xargs|env|timeout|sudo|nice|ionice|nohup|setsid|stdbuf|time|exec|command|builtin|parallel)$/
const BEFORE = /^(if|then|else|elif|while|until|do|!|\{|\w+=.*|\$)$/s

/** The program of a part of a command that searches, by where it stands: a word further on is what is looked for. */
function searcherOf(part: string[]): { at: number; searcher: (typeof SEARCHERS)[number] } | undefined {
    const first = part.findIndex(w => !BEFORE.test(w))
    const at = part.findIndex((w, i) => SEARCHERS.some(s => s.program.test(basename(w))) && (i === first || (!(part[i - 2] === 'command' && /^-[vV]$/.test(part[i - 1]!)) && part.slice(first, i).some(p => STARTS.test(basename(p))))))
    return at < 0 ? undefined : { at, searcher: SEARCHERS.find(s => s.program.test(basename(part[at]!)))! }
}

/** The patterns by which a `part` of a command that searches leaves files out, and those that take some in again. One that
 *  takes some in is no reason to think the rest is left out: that goes by the program and the order. */
function patternsOfPart(part: string[], { program, out, also, glob }: (typeof SEARCHERS)[number]): { pattern: string; isOut: boolean }[] {
    if (program.test('find')) {
        // only what stands before the action holds for it, and none of it for sure beside an `or`
        const end = part.findIndex(w => /^-(exec|ok)/.test(w))
        if (part.some(w => /^(-o|-or|,)$/.test(w))) return []
        return part.slice(0, end < 0 ? part.length : end).flatMap((w, i) => (part[i - 1] === '-name' && isNot(part[i - 2]) && !isNot(part[i - 3]) ? [{ pattern: w, isOut: true }] : []))
    }
    return part.flatMap((w, i) => {
        const of = (option?: RegExp) => {
            const [, , value] = option?.exec(w) ?? []
            return value === undefined ? undefined : value || (part[i + 1] ?? '')
        }
        const [left, taken, either] = [of(out), of(also), of(glob)]
        if (left !== undefined) return [{ pattern: left, isOut: true }]
        if (taken !== undefined) return [{ pattern: taken, isOut: false }]
        return either === undefined ? [] : [{ pattern: either.replace(/^=?!/, ''), isOut: /^=?!/.test(either) }]
    })
}

/** The folders that a search of these words goes through from `here`, or none where that is not sure. The first word that is no
 *  option is what is looked for, but for `find`, which has its folders before the first option. */
function placesOf(words: string[], isFind: boolean, here: string): string[] {
    const from = isFind ? words.slice(words.findIndex(w => !/^-([HLP]|O\d?)$/.test(w))) : []
    const end = from.findIndex(w => /^([-!]|\{\}$)/.test(w))
    const said = isFind ? from.slice(0, end < 0 ? from.length : end) : words.filter((w, i) => !w.startsWith('-') && !/^(-[a-zA-Z0-9]*g|--(i?glob|include|exclude|ignore))$/.test(words[i - 1] ?? ''))
    const given = isFind ? said : said.slice(1)
    const places = given.flatMap(w => folderIn(here, ofHome(w)))
    if (given.length > 0 || said.some(w => w.includes('$') || folderIn(here, ofHome(w)).some(p => p !== here))) return places
    return [here]
}

/** Why a command that searches whole folders may not run: a file in one of them is hidden under another name, and a search
 *  does not leave it out. Another program that opens each file of a folder is not told from one that does not. */
function walkRefusal(words: string[][], folders: string[], entries: DenyEntry[], vaultRoot: string): string | undefined {
    const parts = words.map(part => part.map(literal))
    // `read` takes what another program lists only in a loop
    const isLoop = parts.some(part => part.includes('while') && part.includes('read'))
    const said = parts.flat().filter(w => isLoop || w !== 'read')
    const here = folders[0]!
    const found = parts.flatMap((part, n) => {
        const { at, searcher } = searcherOf(part) ?? {}
        if (at === undefined || !searcher) return []
        // what `find` finds may be opened by a later part
        if (searcher.option && !(/^(find|fd)$/.test(basename(part[at]!)) ? said : part).some(o => searcher.option!.test(o))) return []
        return [{ patterns: patternsOfPart(part, searcher), places: placesOf(words[n]!.slice(at + 1), searcher.program.test('find'), here) }]
    })
    if (found.length === 0) return undefined
    const walks = found.map(f => f.patterns)
    // a program that is given no folder searches the working one, and after `cd` any may be that. Those of the search come
    // first, since only so many files are looked at
    const places = found.flatMap(f => f.places)
    const isSure = found.every(f => f.places.length > 0) && !said.some(w => /^(cd|pushd|popd)$/.test(w))
    const twice = secondNamesUnder(Array.from(new Set(isSure ? places : [...places, ...folders])), entries, vaultRoot)
    const isLeftOut = (name: string) => walks.every(patterns => patterns.some(p => p.isOut) && leavesOut(patterns, name) && patterns.some(p => p.isOut && leavesOut([p], name)))
    if (twice.every(p => isLeftOut(basename(p)))) return undefined
    const all = (word: (name: string) => string) => `\`${patternsFor(twice).map(word).join(' ')}\``
    return leaveOut(twice, `with ${all(n => `--exclude='${n}'`)} for grep, ${all(n => `-g '!${n}'`)} for rg or ${all(n => `-not -name '${n}'`)} for find, before what it runs and without \`-o\``)
}

/** The commands that stand in `$(…)` or between backticks in another, within quotes as well. One in one of them is part of it. */
function substituted(command: string): string[] {
    const found = Array.from(command.matchAll(/`([^`]*)`/g), m => m[1]!)
    for (let start = command.indexOf('$('); start >= 0; ) {
        let open = 1
        let end = start + 2
        for (; end < command.length && open > 0; end++) {
            const c = command[end]
            if (c === '\\') end++
            else if (c === "'" || c === '"') {
                const closing = c === "'" ? command.indexOf(c, end + 1) : end + (/^"(?:\\.|[^"\\])*"/s.exec(command.slice(end))?.[0].length ?? 0) - 1
                if (closing > end) end = closing
            } else if (c === '(') open++
            else if (c === ')') open--
        }
        found.push(command.slice(start + 2, open > 0 ? end : end - 1))
        start = command.indexOf('$(', end)
    }
    return found
}

/** The words of each part of a command, as {@link unquotedWord}: a part ends where another program may start. A text that a
 *  shell is given to run, and a command within quotes, are parts as well. */
function partsOf(command: string, depth = 0): string[][] {
    const parts: string[][] = [[]]
    const within = substituted(command)
    for (const [token] of command.replaceAll('${HOME}', '$HOME').matchAll(/(?:"(?:\\.|[^"\\])*"|'[^']*'|\\.|[^\s;|&<>()`"'\\])+|[;|&()`\n]/gs)) {
        if (/^[;|&()`\n]$/.test(token)) {
            parts.push([])
            continue
        }
        const part = parts.at(-1)!
        const word = unquotedWord(token)
        if (/^-[a-z]*c$/.test(part.at(-1) ?? '') && part.some(p => /^(ba|z|da|k)?sh$/.test(basename(p)))) within.push(literal(word))
        part.push(word)
    }
    return [...parts, ...(depth < 3 ? within.flatMap(text => partsOf(text, depth + 1)) : [])].filter(part => part.length > 0)
}

/** A word of a command without its quotes. A sign of a pattern that stands in quotes is a letter of the name, and comes as
 *  another character ({@link quoted}). `${HOME}` comes as `$HOME`. */
const unquotedWord = (word: string): string => word.replace(/"((?:\\.|[^"\\])*)"|'([^']*)'|\\(.)/gs, (_, a, b, c) => quoted(a?.replace(/\\(["\\$`])/g, '$1') ?? b ?? c))

const QUOTED = 0xe000
const quoted = (text: string) => text.replace(/[*?[\]{}]/g, c => String.fromCharCode(QUOTED + c.charCodeAt(0)))
const literal = (text: string) => text.replace(/[\ue000-\ue07f]/g, c => String.fromCharCode(c.charCodeAt(0) - QUOTED))
const asGlob = (text: string) => text.replace(/[\ue000-\ue07f]/g, c => `\\${literal(c)}`)

/** The files that a word of a command may mean, as a shell reads `*`, `?`, `[…]` and `{…}`. `budget` is how much it may still
 *  look at, so that a word like `/*\/*\/*` does not walk the disk. */
function filesOf(path: string, budget: { left: number; choices: number }): string[] {
    if (!PATTERN.test(path)) return [literal(path)]
    const choice = Array.from(path.matchAll(/\{([^{}]*)\}/g)).find(m => m[1]!.includes(','))
    if (choice) {
        if (budget.choices-- <= 0) return []
        const after = path.slice(choice.index + choice[0].length)
        return choice[1]!.split(',').slice(0, MOST_CHOICES).flatMap(c => filesOf(path.slice(0, choice.index) + c + after, budget))
    }
    let found = ['/']
    for (const part of path.split('/').filter(Boolean)) {
        const glob = PATTERN.test(part) ? new Bun.Glob(asGlob(part)) : undefined
        found = found.flatMap(folder => {
            if (!glob) return [join(folder, literal(part))]
            if (budget.left <= 0) return []
            const names = namesIn(folder)
            budget.left -= names.length + 1
            return names.filter(n => glob.match(n)).map(n => join(folder, n))
        })
    }
    // a shell takes a pattern that nothing fits for the name itself
    return found.length > 0 ? found : [literal(path)]
}

const PATTERN = /[*?[{]/

function namesIn(folder: string): string[] {
    try {
        return readdirSync(folder)
    } catch {
        // what cannot be listed gives a shell no name either
        return []
    }
}

const fromHome = (path: string): string => (path === '~' || path.startsWith('~/') ? join(homedir(), path.slice(1)) : path)

/** The paths that a mention may mean: as it stands, without the lines to read at its end, and each without the signs of
 *  the sentence after it. */
const readingsOf = (mention: string): string[] =>
    Array.from(new Set([mention, mention.replace(/#[^#/]*$/, ''), mention.replace(/#.*$/, '')].flatMap(p => [p, p.replace(/[^\p{L}\p{N}]+$/u, '')]))).filter(Boolean)

/** A message of the person that points at a file with `@`: Claude Code opens it with no tool call to check. */
function mentionGuard(entries: DenyEntry[], own: SearchIn): PreToolUse {
    return async input => {
        const { prompt = '', cwd = '' } = input as unknown as { prompt?: string; cwd?: string }
        // Claude Code goes by the rules, so this is for what has none
        if (!hasUnruledOfOthers(entries) && !hasNameOutside(entries) && !hasManagedRulesOnly()) return {}
        const named = new Set(Array.from(prompt.matchAll(/@(?:"([^"]+)"|((?:\\.|\S)+))/g), m => (m[1] ? [m[1]] : [m[2]!, m[2]!.replace(/\\(.)/g, '$1')])).flat())
        const at = cwd || own.vaultRoot
        const paths = Array.from(named).flatMap(readingsOf).filter(p => existsSync(resolve(at, fromHome(p))))
        const isHidden = paths.some(p => fileRefusal({ file_path: p }, at, entries, own.vaultRoot, true) !== undefined)
        return isHidden ? ({ decision: 'block', reason: 'The file that this message points at is hidden from AI sessions.' } as never) : {}
    }
}

function searchGuard(entries: DenyEntry[], own: SearchIn): PreToolUse {
    return async input => {
        const { tool_name, tool_input, cwd = '' } = input as unknown as { tool_name?: string; tool_input?: { path?: unknown; pattern?: unknown; glob?: unknown }; cwd?: string }
        try {
            const reason = tool_name === 'Bash'
                ? commandRefusal(tool_input, cwd || own.vaultRoot, entries, own.vaultRoot)
                : tool_name !== undefined && !SEARCHES.test(tool_name)
                ? fileRefusal(tool_input, cwd || own.vaultRoot, entries, own.vaultRoot, READS.test(tool_name))
                : searchRefusal(searchedFolders(tool_name, tool_input ?? {}, cwd || own.vaultRoot), entries, own, tool_name === 'Glob' ? undefined : { glob: tool_input?.glob })
            return reason === undefined ? {} : answer('deny', reason)
        } catch (e) {
            return answer('deny', failed(e))
        }
    }
}

/** `hooks` with the file tools and the searches of a session that hides nothing of its own checked first, for what other
 *  vaults hide: see {@link searchRefusal}. `entries` are of `withOtherVaults`. */
export function guardSearches(entries: DenyEntry[], own: SearchIn, hooks: SessionHooks = {}): SessionHooks {
    return { ...hooks, PreToolUse: [{ matcher: OPENS.source.slice(2, -2), hooks: [searchGuard(entries, own)] }, ...(hooks.PreToolUse ?? [])], UserPromptSubmit: [...(hooks.UserPromptSubmit ?? []), { hooks: [mentionGuard(entries, own)] }] }
}

/** What is at `path`, links followed, or undefined where nothing is. */
function statAt(path: string) {
    try {
        return statSync(path, { bigint: true })
    } catch (e) {
        if (['ENOENT', 'ENOTDIR'].includes((e as NodeJS.ErrnoException).code ?? '')) return undefined
        throw e
    }
}
/** The number on the disk of the file at `path`, or undefined where none is. With `isTwice` only for one with a second name. */
function fileId(path: string, isTwice = false): string | undefined {
    const at = statAt(path)
    return at?.isFile() && (!isTwice || at.nlink > 1n) ? `${at.dev}:${at.ino}` : undefined
}
/** Whether the file at `path` has the number `id`. One that cannot be looked at has none. */
const isSame = (path: string, id: string): boolean => {
    try {
        return fileId(path) === id
    } catch {
        return false
    }
}
const textAt = (path: string): string | undefined => (statAt(path)?.isFile() ? readFileSync(path, 'utf8') : undefined)

/** What the settings `doc` hide. Throws where they do not say. */
function rulesIn(doc: unknown): string {
    const folders = folderRulesOf(doc)
    const chats = readChatVisibilityFrom(doc)
    if (!folders.ok || !chats.ok) throw new Error('the settings do not say what is hidden')
    const sorted = (map: Record<string, unknown>) => Object.entries(map).filter(([, level]) => level !== chats.rules.default).sort(([a], [b]) => (a < b ? -1 : 1))
    return JSON.stringify([Object.entries(folders.map).sort(([a], [b]) => (a < b ? -1 : 1)), chats.rules.default, sorted(chats.rules.sessions)])
}

/** The settings of the vault at `root` once `text` is in its file `shape`: the first that holds any, as they are read. */
function docWith(root: string, shape: string, text: string): unknown {
    for (const rel of SETTINGS_SHAPES) {
        const path = join(root, rel)
        const had = rel === shape ? text : textAt(path)
        const doc: unknown = had === undefined ? null : parseYaml(had)
        if (doc !== null && doc !== undefined) return doc
    }
    return null
}

/**
 * `hooks` with a write refused, in every permission mode, that would change what another vault hides from agents: one of its
 * settings file that leaves other rules there than before. All else in such a file may be changed. The scripts that
 * start a session's shell (closedShell.ts) and the rules of a session (claudeArgs.ts) are not written at all. `entries`
 * are of `withOtherVaults`. A check that breaks refuses.
 */
export function guardOthersSettings(entries: DenyEntry[], hooks: SessionHooks = {}): SessionHooks {
    const files = vaultsThatHide(entries).flatMap(root => SETTINGS_SHAPES.map(shape => ({ root, shape, path: join(root, shape) })))
    if (files.length === 0 && settingsOfOthers(entries).length === 0) return hooks
    const scripts = [bismuthHome('shell'), agentSettingsDir()].flatMap(bothSpellings).map(p => normalizeForCompare(p))
    const isRefused = (tool: string, input: Record<string, unknown>, place: string) => {
        const at = normalizeForCompare(place)
        if (scripts.some(s => at === s || at.startsWith(`${s}/`))) return true
        const id = fileId(place, true)
        const theirs = files.filter(f => normalizeForCompare(leadsTo(f.path)) === at || (id !== undefined && isSame(f.path, id)))
        if (theirs.length === 0) return false
        const after = textAfter(tool, input, textAt(place) ?? '')
        return after === undefined || theirs.some(f => rulesIn(readVaultSettingsDocSync(f.root, { strict: true })) !== rulesIn(docWith(f.root, f.shape, after)))
    }
    const guard: PreToolUse = async input => {
        const { tool_name = '', tool_input, cwd = '' } = input as unknown as { tool_name?: string; tool_input?: unknown; cwd?: string }
        let refused = true
        try {
            refused = placesByName(tool_name, tool_input, cwd).some(place => place === null || isRefused(tool_name, (tool_input ?? {}) as Record<string, unknown>, place))
        } catch {
            // where the write lands, or what it leaves there, cannot be told
        }
        return refused ? answer('deny', 'This would change what another vault on this computer hides from AI sessions, so an agent cannot do it. The rest of its settings can be changed: read the file and give the old text exactly as it is there. Do not try another way to change what is hidden: say what you wanted.') : {}
    }
    return { ...hooks, PreToolUse: [...(hooks.PreToolUse ?? []), { matcher: 'Write|Edit|MultiEdit|NotebookEdit', hooks: [guard] }] }
}
