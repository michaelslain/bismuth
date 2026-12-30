// core/src/claudeRules.ts
// The rules that close a vault's hidden notes to a Claude Code session, as the three lists its options take. On
// macOS Claude Code puts the sandbox's rules on the command line of every shell command, and some versions write
// several for each path, so a vault with hundreds of notes hidden one by one may leave no room for the command.
// This picks lists that fit there.
import { claudeHoldsFolders, claudeRepeatsRules, hasManagedSettings } from './claudeSettings'
import { bothSpellings, buildAgentDeny, claudeSandboxDenyRead, closedFolders, early, bracketsOpen, hidesAnything, SANDBOX_PATTERN, sandboxDenyWrite, type DenyEntry } from './visibility'

export type ClaudeRules = {
    /** `managedSettings.permissions.deny` */
    deny: string[]
    /** `sandbox.filesystem.denyRead` and `denyWrite` */
    denyRead: string[]
    denyWrite: string[]
    /** The shell may write nothing in the vault. The file tools and `bismuth_cli` still do, and `deny` does not keep
     *  the file tools from writing a hidden place: that takes `holdHidden` (agentWriteReach.ts). */
    readOnlyShell: boolean
}

/** Told to an agent whose shell may not write in the vault. */
export const READ_ONLY_SHELL_NOTE =
    'Shell commands cannot write in this vault: it hides too many notes one by one for this version of Claude Code. ' +
    'Change files with Write and Edit, or with the `bismuth_cli` tool. If a task needs the shell to write in the vault, tell the user to update Claude Code.'

/**
 * Whether the `claude` at `bin` leaves a file with a `Read` deny rule out of Grep and Glob, whatever the search names:
 * measured with 2.1.358, which is the version {@link claudeHoldsFolders} asks for. Not vouched for on Windows. False
 * when the version cannot be told.
 */
export const claudeSearchesSkipHidden = (bin: string | undefined, platform: NodeJS.Platform = process.platform): boolean =>
    platform !== 'win32' && claudeHoldsFolders(bin)

/** What the rules may take of the 1 MB that macOS gives the arguments and the environment of a command. The rest is
 *  for the environment and the command itself. */
const ROOM = 800_000

/** What is written around the path of each rule: the operation, and a tag with the start of the command in it. */
const RULE_TEXT = 235

/** The rules that Claude Code writes whatever it is given. */
const FIXED_TEXT = 130_000

/**
 * About how long the sandbox's rules for `paths` are in the versions of Claude Code that repeat them, going by the
 * longest of those: three for a path, of which two hold it in place, and two more for each folder above it down to its
 * first pattern character.
 */
export function repeatedRulesSize(paths: string[]): number {
    let size = FIXED_TEXT
    for (const path of paths) {
        const at = path.search(SANDBOX_PATTERN)
        // a pattern is written as a regular expression, where `?` is `[^/]` and `**/` is `(.*/)?`
        const text = Buffer.byteLength(path) + 4 * (path.match(/[?*.]/g)?.length ?? 0)
        size += 3 * (RULE_TEXT + text)
        for (let d = at < 0 ? path : path.slice(0, at); d.length > 1; ) {
            d = d.slice(0, Math.max(d.lastIndexOf('/'), 0))
            if (d) size += 2 * (RULE_TEXT + Buffer.byteLength(d))
        }
    }
    return size
}

/** The path of a `<tool>(//path)` rule, as the sandbox gets it. */
const pathOf = (rule: string): string => rule.slice(rule.indexOf('(') + 1, -1).replace(/^\/\//, '/')

/**
 * The lists for a session in `vaultRoot`. `readOnly` are more paths that its shell may read and not write,
 * `closed` more folders that it may not open.
 *
 * Claude Code gives its sandbox the `deny` rules beside the two lists. Where all that is too long for a version that
 * repeats rules, a path that a `Read` rule names is left out of `denyRead`. Where that is too long as well, each hidden
 * path is named once, to be read by nothing, and the whole vault is closed to the shell's writes in place of a rule for each path and the folders above it. So a script can neither overwrite a note it
 * cannot see nor move its folder to read it. The file tools are kept from a hidden note by their own check
 * (agentWriteReach.ts).
 */
export function claudeRules(
    entries: DenyEntry[],
    vaultRoot: string,
    {
        readOnly = [],
        closed = [],
        claudeBin,
        platform = process.platform,
        repeats = () => claudeRepeatsRules(claudeBin),
        isManaged = hasManagedSettings,
    }: { readOnly?: string[]; closed?: string[]; claudeBin?: string; platform?: NodeJS.Platform; repeats?: () => boolean; isManaged?: () => boolean } = {},
): ClaudeRules {
    const more = closedFolders(closed, platform)
    const deny = [...buildAgentDeny(entries, platform), ...more.deny]
    const denyRead = [...claudeSandboxDenyRead(entries, vaultRoot, platform), ...more.denyRead]
    const denyWrite = sandboxDenyWrite(entries, vaultRoot, platform, readOnly)
    const all = { deny, denyRead, denyWrite, readOnlyShell: false }
    // no sandbox to fit, only what other vaults hide
    if (!hidesAnything(entries)) return all
    const doesFit = (rules: ClaudeRules) => repeatedRulesSize([...rules.deny.map(pathOf), ...rules.denyRead, ...rules.denyWrite]) <= ROOM
    if (platform !== 'darwin' || doesFit(all) || !repeats()) return all

    const reads = deny.filter(r => r.startsWith('Read('))
    // the sandbox gets no rule with a parenthesis in its path, and none at all where an organisation's settings come first
    const named = new Set(isManaged() ? [] : reads.map(pathOf).filter(p => !/[()]/.test(p)))
    const once = { ...all, denyRead: denyRead.filter(p => !named.has(p)) }
    if (doesFit(once)) return once

    const roots = bothSpellings(vaultRoot)
    const inVault = roots.flatMap(r => [r, bracketsOpen(r), early(r), bracketsOpen(r).replace(/[a-z0-9]/i, '[]$&]')]).map(r => `${r}/`)
    return {
        deny: reads,
        denyRead: once.denyRead,
        denyWrite: [...roots.flatMap(r => (SANDBOX_PATTERN.test(r) ? [bracketsOpen(r), `${bracketsOpen(r)}/**/*`] : [r])), ...denyWrite.filter(p => !inVault.some(r => p.startsWith(r)))],
        readOnlyShell: true,
    }
}
