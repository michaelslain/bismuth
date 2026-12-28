// Machine-wide install of the bismuth CLI + MCP server.
//
// The bundled app ships compiled `bismuth` + `bismuth-mcp` binaries and the docs/ tree as
// a Tauri resource; the sidecar gets its path in BISMUTH_INSTALL_SRC. On boot (and via
// `bismuth install` / an in-app command) we ensure that source is installed under
// ~/.bismuth, the CLI is symlinked onto PATH, and the MCP is registered in the user's
// GLOBAL Claude config (`claude mcp add -s user`) — so every terminal + every Claude
// session gets them, not just Bismuth app tabs.
//
// Version-gated + idempotent: a content hash of the two binaries is stored at
// ~/.bismuth/.version; if it matches AND the symlink + MCP registration are present, the
// ensure is a no-op. Any change to the bundled binaries (a new build) flips the hash and
// triggers a reinstall. Side effects + detection are injectable (InstallIO) for tests.
//
// The machine folder is bismuthHome(). When BISMUTH_HOME puts it somewhere other than ~/.bismuth,
// install and uninstall write and delete only inside it: no PATH link, no agent registration, no
// service.
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import {
    existsSync,
    mkdirSync,
    rmSync,
    statSync,
    readdirSync,
    renameSync,
    rmdirSync,
    cpSync,
    chmodSync,
    readFileSync,
    writeFileSync,
    lstatSync,
    readlinkSync,
    unlinkSync,
    symlinkSync,
    accessSync,
    constants as fsConstants,
    createReadStream,
} from 'node:fs'
import { createHash } from 'node:crypto'
import { agentSpawn, whichClaude } from './claudeWhich'
import { writeFileAtomicSync } from './atomicWrite'
import { bismuthHome, installedBinaryName } from './bismuthHome'
import { brokenLink, isInstalledBinary, isMoved, realPath } from './machineHome'

export { installedBinaryName }
import {
    MCP_REGISTRARS,
    type BismuthMcpSpec,
} from './agentBackends/mcpRegistrars'
import { isBismuthOwnedPath } from './ownership'
import {
    BISMUTH_DAEMON_UNIT,
    appServiceHelper,
    defaultExec,
    removeAppAgent,
    removeServiceUnit,
} from './serviceUnit'

const HOME = homedir()
const IS_WIN = process.platform === 'win32'
// Candidate PATH dirs for the CLI symlink, preferred first (machine-wide before per-user).
export const LINK_DIRS: string[] = [
    '/usr/local/bin',
    join(HOME, '.local', 'bin'),
]
const CLAUDE_SKILLS_DIR = join(HOME, '.claude', 'skills')
// The three skills older builds installed (staged into ~/.bismuth/skills + symlinked into
// ~/.claude/skills/<id>). Their content now ships as docs/ guides, so nothing installs them any
// more — the ids survive only so removeLegacySkills() can clean up machines that still have them.
export const LEGACY_SKILL_IDS = [
    'authoring-bismuth-bases',
    'converting-bismuth-to-obsidian',
    'converting-obsidian-to-bismuth',
] as const

/** The machine folder and what install keeps in it. Called when used, never at load:
 *  bismuthHome() throws under test without BISMUTH_HOME. */
function machinePaths() {
    const set = bismuthHome()
    // a relative path stays, to be refused as written
    const home = isAbsolute(set) ? resolve(set) : set
    const bin = join(home, 'bin')
    return {
        home,
        bin,
        docs: join(home, 'docs'),
        marker: join(home, '.version'),
        /** In a folder that keepsList(): the installed files, one path a line. Any other file there
         *  is not Bismuth's. Uninstall keeps it for the docs it leaves. */
        sharedMark: join(home, '.bismuth-installed'),
        cli: join(bin, installedBinaryName('bismuth')),
        mcp: join(bin, installedBinaryName('bismuth-mcp')),
    }
}

/** Why install and uninstall leave a moved machine folder alone, or null when they may write and
 *  delete inside it. Refused: a relative path, the home folder, and any folder that holds it. */
export function refusedHomeReason(dir: string, userHome: string = homedir()): string | null {
    if (!isAbsolute(dir)) return `BISMUTH_HOME (${dir}) is not an absolute path, so nothing is changed`
    const folder = realPath(dir)
    const own = realPath(userHome)
    if (own === folder || own.startsWith(folder.endsWith(sep) ? folder : folder + sep))
        return `BISMUTH_HOME (${dir}) is or holds your home folder, so nothing is changed`
    if (realPath(join(userHome, '.bismuth')).startsWith(folder + sep))
        return `BISMUTH_HOME (${dir}) holds the folder ~/.bismuth leads to, so nothing is changed`
    return null
}

/** The refusal for this process's machine folder, or null. */
const homeRefusal = () => (isMoved() ? refusedHomeReason(bismuthHome()) : null)

/** Whether whole folders in the machine folder may be deleted: a moved one must be named `.bismuth`,
 *  where a link leads too, any other may hold files that are not Bismuth's. */
const ownsWholeFolder = () =>
    !isMoved() || [resolve, realPath].every(at => basename(at(bismuthHome())) === '.bismuth')

/** Whether folders in `dir` may be deleted for their names. `~/.bismuth` may be a link to a folder of another
 *  name, such as dotfiles, whose `skills` and `docs` may be the person's. */
export const leadsToBismuthFolder = (dir: string) => basename(realPath(dir)) === '.bismuth'

/** Whether install lists what it writes and never writes over a file it did not list: a shared folder,
 *  and one of another name that ~/.bismuth leads to. */
const keepsList = () => !ownsWholeFolder() || !leadsToBismuthFolder(bismuthHome())

/** The files install put in such a folder, or null when it never wrote there. */
function sharedFiles(): string[] | null {
    const { sharedMark } = machinePaths()
    return existsSync(sharedMark) ? readFileSync(sharedMark, 'utf8').split('\n').filter(Boolean) : null
}

const writeSharedFiles = (files: Iterable<string>) =>
    writeFileAtomicSync(machinePaths().sharedMark, [...new Set(files)].sort().join('\n') + '\n')

/** The machine folder, and how far Bismuth may go: `moved` = everything outside it is another
 *  install's; `shared` = files in it may not be Bismuth's. */
export function machineFolder(): { path: string; moved: boolean; shared: boolean } {
    return { path: bismuthHome(), moved: isMoved(), shared: homeRefusal() != null || !ownsWholeFolder() }
}

/** Why nothing can be written in the machine folder, or null: a refused one, or one behind a link that
 *  leads nowhere. */
function writeRefusal(): string | null {
    const refused = homeRefusal()
    if (refused) return refused
    const broken = brokenLink(bismuthHome())
    return broken
        ? `${broken.link} is a link to ${broken.target}, which is not there, so nothing is changed. If it is on a disk, connect the disk and try again`
        : null
}

/** Claim `files` (paths in the machine folder) before writing them. Returns why they may not be
 *  written, or null: a folder that cannot be written in, or one that keepsList(), holds one of them
 *  already and did not get it from Bismuth. `known` are files the caller can show Bismuth put there
 *  without listing them. */
export function claimMachineFiles(files: string[], known: string[] = []): string | null {
    const refused = writeRefusal() ?? foreignReason(files.filter(rel => !known.includes(rel)))
    if (refused || !keepsList()) return refused
    mkdirSync(bismuthHome(), { recursive: true })
    writeSharedFiles([...(sharedFiles() ?? []), ...files])
    return null
}

/** Whether anything has this name: a dangling link too, and a path that cannot be looked at. */
function isThere(path: string): boolean {
    try {
        return lstatSync(path, { throwIfNoEntry: false }) != null
    } catch {
        return true
    }
}

/** Why writing `files` would write over one that is not Bismuth's, or null. */
function foreignReason(files: string[]): string | null {
    if (!keepsList()) return null
    const { home } = machinePaths()
    const ours = new Set(sharedFiles())
    const taken = files.find(rel => !ours.has(rel) && isThere(join(home, rel)))
    if (!taken) return null
    const folder = isMoved() ? `BISMUTH_HOME (${home})` : `the folder ~/.bismuth leads to (${realPath(home)})`
    return `${folder} already has ${taken}, which is not Bismuth's, so nothing is changed`
}

const VERSION = /^([0-9a-f]{64}):([0-9a-f]{64})$/

/** Whether an older version installed in the folder ~/.bismuth leads to: those listed nothing there. Its
 *  traces are the version marker and the PATH link, which an install cut short leaves without a marker. */
function installedUnlisted(): boolean {
    const { home, cli } = machinePaths()
    if (isMoved() || sharedFiles()?.includes(relative(home, cli))) return false
    return VERSION.test(defaultIO.readMarker() ?? '') || (!IS_WIN && findCurrentLink() != null)
}

/** After such an install, move the files that `src` would write over and that nothing shows to be Bismuth's
 *  to a folder beside them. Returns that folder, or null when there were none. */
function setAsideUnlisted(src: string): string | null {
    const { home, cli, mcp, marker } = machinePaths()
    const listed = new Set(sharedFiles())
    const hash = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex')
    const version = VERSION.exec(defaultIO.readMarker() ?? '')
    const isOurs = (rel: string) => {
        const file = join(home, rel)
        if (!lstatSync(file).isFile()) return false
        if (file === marker) return version != null
        const placed = file === cli ? version?.[1] : file === mcp ? version?.[2] : undefined
        const now = hash(file)
        return now === placed || now === hash(join(src, rel))
    }
    // a link or a file where Bismuth has a folder in `docs` stands in the way as a whole
    const inTheWay = (rel: string) => {
        const parts = rel.split(sep)
        for (let n = 2; n < parts.length; n++) {
            const up = parts.slice(0, n).join(sep)
            const st = lstatSync(join(home, up), { throwIfNoEntry: false })
            if (!st) return null
            if (!st.isDirectory()) return up
        }
        return isThere(join(home, rel)) && !isOurs(rel) ? rel : null
    }
    const others = [...new Set(installedFiles(src).filter(rel => !listed.has(rel)).map(inTheWay))].filter(rel => rel != null)
    if (!others.length) return null
    const aside = newAsideFolder(home)
    const moved: string[] = []
    try {
        for (const rel of others) {
            mkdirSync(dirname(join(aside, rel)), { recursive: true })
            try {
                renameSync(join(home, rel), join(aside, rel))
            } catch (e) {
                // gone meanwhile: another install at the same moment moved it, so nothing is in the way
                if (!isThere(join(home, rel))) continue
                throw e
            }
            moved.push(rel)
        }
    } catch (e) {
        // one that cannot be moved stops the install: put the others back
        const left = moved.filter(rel => !putBack(join(aside, rel), join(home, rel)))
        if (!left.length) removeEmptyAside(aside, others)
        const stays = left.length ? `; moved to ${aside} and not put back: ${left.join(', ')}` : ''
        throw new Error(`${e instanceof Error ? e.message : String(e)}${stays}`)
    }
    if (moved.length) return aside
    removeEmptyAside(aside, others)
    return null
}

const ASIDE_NOTE = 'README.md'

/** A folder no other install uses, with a note in it: the app's log is all that says so otherwise. */
function newAsideFolder(home: string): string {
    for (let n = 1; ; n++) {
        const aside = join(home, n === 1 ? 'replaced-by-bismuth' : `replaced-by-bismuth-${n}`)
        try {
            mkdirSync(aside)
        } catch (e) {
            if ((e as NodeJS.ErrnoException).code === 'EEXIST') continue
            throw e
        }
        try {
            writeFileSync(
                join(aside, ASIDE_NOTE),
                'Bismuth installs files with these names in the folder above. It could not tell whether these were yours, so it moved them here instead of writing over them. Delete what you do not need.\n',
            )
        } catch {
            // a full disk: the warning still names the folder
        }
        return aside
    }
}

/** Move a file back unless its place is taken. True when it is back. */
function putBack(from: string, to: string): boolean {
    try {
        if (isThere(to)) return false
        renameSync(from, to)
        return true
    } catch {
        return false
    }
}

/** Remove the folders made for `files` in `aside`, and never one that holds a file. */
function removeEmptyAside(aside: string, files: string[]): void {
    const dirs = new Set([aside])
    for (const rel of files)
        for (let dir = dirname(join(aside, rel)); dir !== aside; dir = dirname(dir)) dirs.add(dir)
    try {
        rmSync(join(aside, ASIDE_NOTE), { force: true })
        for (const dir of [...dirs].sort((x, y) => y.length - x.length)) if (existsSync(dir)) rmdirSync(dir)
    } catch {
        // not empty: something else put a file there
    }
}

/** Whether install may write in `docs`: a kept one that is a link or a file is the person's. */
function docsFree(): boolean {
    const { docs } = machinePaths()
    return !isThere(docs) || (!isLink(docs) && !!statSync(docs, { throwIfNoEntry: false })?.isDirectory())
}

/** Every file an install from `src` writes in the machine folder, as paths from it. */
function installedFiles(src: string): string[] {
    const { home, marker } = machinePaths()
    return (docsFree() ? ['bin', 'docs'] : ['bin'])
        .filter(dir => existsSync(join(src, dir)))
        .flatMap(dir => readdirSync(join(src, dir), { recursive: true, withFileTypes: true }))
        .filter(e => !e.isDirectory())
        .map(e => relative(src, join(e.parentPath, e.name)))
        .concat(relative(home, marker))
}

/** Why uninstall leaves a shared folder alone: install never wrote there, so what looks like
 *  Bismuth's is not. Null otherwise. */
const notInstalledReason = () =>
    ownsWholeFolder() || sharedFiles()
        ? null
        : `Bismuth is not installed in BISMUTH_HOME (${bismuthHome()}), so nothing is changed`

const movedNote = () =>
    `BISMUTH_HOME is ${bismuthHome()}, so only that folder is written: no PATH link and no agent registration`

/** Windows has no symlink onto a shared PATH dir (a symlink there needs a privilege most accounts
 *  lack), so the CLI stays in `binDir` and the user adds that folder to PATH. Null when `binDir`
 *  is already on `pathEnv`; otherwise the sentence the install reports, with the exact command.
 *  Pure: `pathEnv` is passed in, and the split is on `;` as Windows does. */
export function windowsPathNote(binDir: string, pathEnv: string | undefined): string | null {
    const norm = (p: string) => p.trim().replace(/[\\/]+$/, '').toLowerCase().replace(/\//g, '\\')
    const onPath = (pathEnv ?? '').split(';').some(p => p.trim() !== '' && norm(p) === norm(binDir))
    if (onPath) return null
    return (
        `${binDir} is not on your PATH, so \`bismuth\` is not found in a new terminal. ` +
        `Add it once, in PowerShell: [Environment]::SetEnvironmentVariable('Path', ` +
        `[Environment]::GetEnvironmentVariable('Path', 'User') + ';${binDir.replace(/'/g, "''")}', 'User'), ` +
        `then open a new terminal.`
    )
}

/** Where Windows moves a binary that is being replaced. */
const asideName = (file: string, pid: number) => `${file}.old-${pid}`
/** An aside of one of the binaries install writes, whichever run left it. */
const OUR_ASIDE = /^bismuth(-mcp)?\.exe\.old-\d+$/

/** Copy `<src>/bin` into `binDir`. Windows cannot overwrite a running .exe but can rename one, so
 *  each existing file is renamed to `<name>.old-<pid>` first and the new one copied in; leftover
 *  `.old-*` files of the same binaries that `mine` accepts are removed (a failure is ignored: that
 *  one may still be running). Other platforms copy over the top as before. */
export function installBinFiles(
    srcBin: string,
    binDir: string,
    platform: NodeJS.Platform = process.platform,
    pid: number = process.pid,
    mine: (name: string) => boolean = () => true,
): void {
    mkdirSync(binDir, { recursive: true })
    if (platform === 'win32') {
        const sweep = () => {
            for (const f of readdirSync(binDir))
                if (OUR_ASIDE.test(f) && mine(f)) {
                    try {
                        rmSync(join(binDir, f), { force: true })
                    } catch {
                        // still running
                    }
                }
        }
        sweep()
        for (const f of readdirSync(srcBin)) {
            const dest = join(binDir, f)
            if (!existsSync(dest)) continue
            try {
                renameSync(dest, asideName(dest, pid))
            } catch {
                // not renamable: the copy below reports the real failure
            }
        }
        cpSync(srcBin, binDir, { recursive: true })
        sweep()
        return
    }
    cpSync(srcBin, binDir, { recursive: true })
}

/** Per-registrar detect/register status for the "other CLIs" surface (core/src/agentBackends/
 *  mcpRegistrars.ts) — every non-Claude agent CLI Bismuth knows how to register its MCP with. */
export interface AdditionalMcpStatus {
    label: string
    detected: boolean
    registered: boolean
}

export interface BismuthStatus {
    /** A version marker exists at ~/.bismuth/.version. */
    installed: boolean
    /** The stored marker (content hash), or null. */
    version: string | null
    /** Our CLI symlink on PATH, or null. */
    cliPath: string | null
    cliLinked: boolean
    mcpRegistered: boolean
    /** Detected/registered status for every OTHER agent CLI (opt-in — see `mcp.registerWith` in
     *  settingsSchema.ts and `bismuth install --mcp`). Undefined only if the injected IO doesn't
     *  implement `additionalMcpStatus` (older fakes in tests). */
    additionalMcp?: Record<string, AdditionalMcpStatus>
}

export type InstallAction =
    | 'up-to-date'
    | 'installed'
    | 'updated'
    | 'would-install'
    | 'would-update'
    | 'skipped-no-src'
    | 'refused'

export interface InstallResult {
    action: InstallAction
    status: BismuthStatus
    warnings: string[]
}

/** Effectful + detection operations, injected so the decision logic is unit-testable. */
export interface InstallIO {
    /** Why nothing may be installed here, or null. Absent means null. */
    refusal?(): string | null
    /** Why installing `src` would write over a file that is not Bismuth's, or null. Absent means null. */
    foreignFile?(src: string): string | null
    /** Content hash of the source binaries, or null if the source is missing/incomplete. */
    hashSrc(src: string): Promise<string | null>
    readMarker(): string | null
    writeMarker(hash: string): void
    /** Our CLI symlink present on PATH (pointing into ~/.bismuth)? */
    cliLinked(): { linked: boolean; path: string | null }
    mcpRegistered(): Promise<boolean>
    /** Is `claude` on this machine? Absent means yes. */
    claudeAvailable?(): boolean
    /** Copy bin/ + docs/ from src into the machine folder and chmod the binaries. Returns warnings. */
    installFiles(src: string): string[] | void
    /** Symlink ~/.bismuth/bin/bismuth onto PATH (never clobbering a foreign file). */
    linkCli(): { ok: boolean; path: string | null; warning?: string }
    /** Remove what older builds installed as skills: our ~/.claude/skills/<id> symlinks and
     *  ~/.bismuth/skills (never a foreign entry). Idempotent + cheap; returns warnings. */
    removeLegacySkills(): string[]
    /** Register the MCP in the user's global Claude config (idempotent remove+add). */
    registerMcp(): Promise<{ ok: boolean; warning?: string }>
    /**
     * Register the MCP with every OTHER (non-Claude) agent CLI id the caller opted into — best
     * effort per id, keyed by registrar id, never throws (see core/src/agentBackends/mcpRegistrars.ts).
     * `ids` of `["all"]` registers with every detected registrar. Optional so existing InstallIO
     * fakes (tests) that predate this multi-CLI step keep type-checking unchanged.
     */
    registerAdditionalMcp?(
        ids: string[],
    ): Promise<Record<string, { ok: boolean; warning?: string }>>
    /** Detected/registered status for every OTHER agent CLI registrar. Optional for the same reason
     *  as registerAdditionalMcp. */
    additionalMcpStatus?(): Promise<Record<string, AdditionalMcpStatus>>
}

function sha256File(path: string): Promise<string> {
    return new Promise((res, rej) => {
        const h = createHash('sha256')
        const s = createReadStream(path)
        s.on('data', c => h.update(c))
        s.on('end', () => res(h.digest('hex')))
        s.on('error', rej)
    })
}

async function runClaude(
    bin: string,
    args: string[],
    timeoutMs = 15_000,
): Promise<{ code: number; stdout: string; stderr: string }> {
    try {
        const proc = Bun.spawn(agentSpawn(bin, args).cmd, {
            ...agentSpawn(bin, args).options,
            env: process.env,
            stdin: 'ignore',
            stdout: 'pipe',
            stderr: 'pipe',
        })
        const timer = setTimeout(() => proc.kill(), timeoutMs)
        try {
            const [stdout, stderr, code] = await Promise.all([
                new Response(proc.stdout).text(),
                new Response(proc.stderr).text(),
                proc.exited,
            ])
            return { code, stdout, stderr }
        } finally {
            clearTimeout(timer)
        }
    } catch (e) {
        return {
            code: -1,
            stdout: '',
            stderr: e instanceof Error ? e.message : String(e),
        }
    }
}

function isWritableDir(dir: string): boolean {
    try {
        mkdirSync(dir, { recursive: true })
        accessSync(dir, fsConstants.W_OK)
        return true
    } catch {
        return false
    }
}

/** Segment-aligned containment: `dest` IS `home` or lives under `home + '/'` — never a sibling that
 *  merely shares the prefix (`~/.bismuth-dev` is not under `~/.bismuth`). */
function underHome(dest: string, home: string): boolean {
    return dest === home || dest.startsWith(home + '/')
}

/** Is the symlink at `target` ours? By prefix (points into the current ~/.bismuth) OR by shape
 *  (`…/.bismuth/bin/bismuth` under ANY home — a link written before the account's home was
 *  renamed). Never true for a regular file, a directory or a lookalike path. */
export function isOurCliLink(target: string, bismuthHome: string): boolean {
    try {
        const st = lstatSync(target, { throwIfNoEntry: false })
        if (!st?.isSymbolicLink()) return false
        const dest = resolve(dirname(target), readlinkSync(target))
        return (
            underHome(dest, bismuthHome) ||
            isBismuthOwnedPath(dest, 'bin/bismuth') ||
            // written while BISMUTH_HOME named the folder ~/.bismuth leads to; only the list tells that
            // binary from one of the person's own
            (isInstalledBinary(dest, installedBinaryName('bismuth'), bismuthHome) &&
                !!sharedFiles()?.includes(join('bin', installedBinaryName('bismuth'))))
        )
    } catch {
        return false // unreadable — skip
    }
}

/** Every CLI symlink among the candidate dirs that is ours (current OR old-home). */
export function findOurLinks(
    linkDirs: readonly string[],
    bismuthHome: string,
): string[] {
    return linkDirs
        .map(dir => join(dir, 'bismuth'))
        .filter(link => isOurCliLink(link, bismuthHome))
}

/** The ours-link that resolves to the CURRENT install's binary, or null. */
function findCurrentLink(): string | null {
    const { home, cli } = machinePaths()
    for (const link of findOurLinks(LINK_DIRS, home)) {
        try {
            if (resolve(dirname(link), readlinkSync(link)) === cli)
                return link
        } catch {
            // unreadable — skip
        }
    }
    return null
}

/**
 * Retire the skill install path of older builds: remove `<claudeSkillsDir>/<id>` for each
 * LEGACY_SKILL_IDS entry ONLY when it is a symlink pointing into `bismuthHome` or, by shape, at
 * `…/.bismuth/skills/<id>` under any (older) home (ours — same
 * "never touch a foreign file/dir/link" discipline as linkCli() and the mcpRegistrars.ts
 * isOurs() checks), then remove `<bismuthHome>/skills`. Runs on every ensure pass and from
 * uninstall; a no-op once nothing is left. Parameterized on both dirs so tests can exercise the
 * real fs against throwaway temp dirs, never the developer's actual ~/.claude. Never throws —
 * returns one warning per entry it could not remove.
 */
export function removeLegacySkills(
    bismuthHome: string,
    claudeSkillsDir: string,
): string[] {
    const warnings: string[] = []
    for (const id of LEGACY_SKILL_IDS) {
        const path = join(claudeSkillsDir, id)
        try {
            const st = lstatSync(path, { throwIfNoEntry: false })
            if (st?.isSymbolicLink()) {
                const dest = resolve(dirname(path), readlinkSync(path))
                if (
                    underHome(dest, bismuthHome) ||
                    isBismuthOwnedPath(dest, `skills/${id}`)
                )
                    unlinkSync(path)
            }
        } catch (e) {
            warnings.push(
                `failed to remove legacy Claude Code skill link ${id}: ${e instanceof Error ? e.message : String(e)}`,
            )
        }
    }
    try {
        if (leadsToBismuthFolder(bismuthHome)) rmSync(join(bismuthHome, 'skills'), { recursive: true, force: true })
    } catch (e) {
        warnings.push(
            `failed to remove legacy ${join(bismuthHome, 'skills')}: ${e instanceof Error ? e.message : String(e)}`,
        )
    }
    return warnings
}

/**
 * Args for `claude mcp add -s user bismuth …`, extracted as a pure function so registerMcp()'s
 * env wiring — BISMUTH_DOCS_DIR points at the INSTALLED docs path rather than a repo-relative
 * one, since a machine-wide install has no repo root — is unit-testable without spawning the
 * real `claude` binary.
 */
export function claudeMcpAddArgs(): string[] {
    const { docs, cli, mcp } = machinePaths()
    return [
        'mcp',
        'add',
        '-s',
        'user',
        'bismuth',
        '-e',
        `BISMUTH_DOCS_DIR=${docs}`,
        '-e',
        `BISMUTH_CLI=${cli}`,
        '--',
        mcp,
    ]
}

/** How another agent CLI launches the installed Bismuth MCP server: the same binary and env
 *  `claudeMcpAddArgs` registers with Claude Code. Null when the MCP binary is not installed. */
export function installedMcpLaunch(): {
    command: string[]
    environment: Record<string, string>
} | null {
    const { docs, cli, mcp } = machinePaths()
    if (!existsSync(mcp)) return null
    return {
        command: [mcp],
        environment: { BISMUTH_DOCS_DIR: docs, BISMUTH_CLI: cli },
    }
}

/** After a copy that failed, take the names nothing was written under off the list: they are not Bismuth's. */
function dropUnwritten(): void {
    if (!keepsList()) return
    const { home, sharedMark } = machinePaths()
    try {
        const there = (sharedFiles() ?? []).filter(rel => isThere(join(home, rel)))
        try {
            writeSharedFiles(there)
        } catch {
            // no room for a second copy on a full disk: the shorter list fits in the place of the longer
            writeFileSync(sharedMark, there.join('\n') + '\n')
        }
    } catch {
        // no list claims nothing, where a wrong one claims files of the person's
        rmSync(sharedMark, { force: true })
    }
}

/** Copy bin/ and docs/ from `src` into the machine folder, listing them first where it keepsList(). */
function copyFiles(src: string): void {
    const { home, bin, docs, cli, mcp } = machinePaths()
    const listed = keepsList()
    if (listed) {
        mkdirSync(home, { recursive: true })
        const files = installedFiles(src)
        // On Windows a replaced binary waits beside the new one until it stops running.
        const asides = IS_WIN
            ? files.filter(rel => dirname(rel) === 'bin').map(rel => asideName(rel, process.pid))
            : []
        writeSharedFiles([...(sharedFiles() ?? []), ...files, ...asides])
    }
    const recorded = listed ? new Set(sharedFiles()) : null
    installBinFiles(join(src, 'bin'), bin, process.platform, process.pid, f =>
        recorded ? recorded.has(join('bin', f)) : true,
    )
    if (!IS_WIN)
        for (const f of [cli, mcp])
            if (existsSync(f)) chmodSync(f, 0o755)
    if (!listed) rmSync(docs, { recursive: true, force: true })
    const docsSrc = join(src, 'docs')
    if (docsFree() && existsSync(docsSrc)) cpSync(docsSrc, docs, { recursive: true })
}

/** The real, default IO — does the actual fs + claude work. */
export const defaultIO: InstallIO = {
    async hashSrc(src) {
        const cli = join(src, 'bin', installedBinaryName('bismuth'))
        const mcp = join(src, 'bin', installedBinaryName('bismuth-mcp'))
        if (!existsSync(cli) || !existsSync(mcp)) return null
        return `${await sha256File(cli)}:${await sha256File(mcp)}`
    },
    refusal: writeRefusal,
    readMarker() {
        try {
            const { marker } = machinePaths()
            return existsSync(marker)
                ? readFileSync(marker, 'utf8').trim() || null
                : null
        } catch {
            return null
        }
    },
    writeMarker(hash) {
        const { home, marker } = machinePaths()
        mkdirSync(home, { recursive: true })
        writeFileSync(marker, hash)
    },
    cliLinked() {
        // No link on Windows or for a moved folder: the CLI is installed when it is in the bin dir.
        const { cli } = machinePaths()
        if (IS_WIN || isMoved()) return { linked: existsSync(cli), path: cli }
        const path = findCurrentLink()
        return { linked: path != null && existsSync(cli), path }
    },
    claudeAvailable() {
        return !isMoved() && whichClaude() != null
    },
    async mcpRegistered() {
        const claude = whichClaude()
        if (!claude) return false
        const r = await runClaude(claude, ['mcp', 'get', 'bismuth'])
        return r.code === 0
    },
    foreignFile(src) {
        try {
            const reason = foreignReason(installedFiles(src))
            return reason && installedUnlisted() ? null : reason
        } catch (e) {
            return `could not read what is installed, so nothing is changed: ${e instanceof Error ? e.message : String(e)}`
        }
    },
    installFiles(src) {
        // before the list names them as Bismuth's
        const aside = keepsList() && installedUnlisted() ? setAsideUnlisted(src) : null
        const moved = aside ? [`files that may be yours had the names of Bismuth's and were moved to ${aside}`] : []
        try {
            copyFiles(src)
        } catch (e) {
            dropUnwritten()
            throw new Error([e instanceof Error ? e.message : String(e), ...moved].join('; '))
        }
        return moved
    },
    linkCli() {
        if (isMoved()) return { ok: false, path: null, warning: movedNote() }
        const { home, bin, cli } = machinePaths()
        if (IS_WIN) {
            const warning = windowsPathNote(bin, process.env.PATH ?? process.env.Path)
            return warning ? { ok: true, path: cli, warning } : { ok: true, path: cli }
        }
        for (const dir of LINK_DIRS) {
            if (!isWritableDir(dir)) continue
            const target = join(dir, 'bismuth')
            try {
                const st = lstatSync(target, { throwIfNoEntry: false })
                if (st) {
                    // Ours by prefix or by shape (an old-home link) is replaced in place; a
                    // foreign file/symlink is never clobbered — try the next dir.
                    if (!isOurCliLink(target, home)) continue
                    unlinkSync(target)
                }
                symlinkSync(cli, target)
                return { ok: true, path: target }
            } catch {
                // not writable / race — try next dir
            }
        }
        return {
            ok: false,
            path: null,
            warning: 'no writable PATH dir for the bismuth CLI symlink',
        }
    },
    removeLegacySkills() {
        return isMoved() ? [] : removeLegacySkills(machinePaths().home, CLAUDE_SKILLS_DIR)
    },
    async registerMcp() {
        if (isMoved()) return { ok: false }
        const claude = whichClaude()
        if (!claude)
            return {
                ok: false,
                warning: 'claude not found on PATH — skipped MCP registration',
            }
        await runClaude(claude, ['mcp', 'remove', '-s', 'user', 'bismuth']) // ignore if absent
        const add = await runClaude(claude, claudeMcpAddArgs())
        if (add.code !== 0)
            return {
                ok: false,
                warning: `claude mcp add failed: ${add.stderr.trim() || add.stdout.trim()}`,
            }
        return { ok: true }
    },
    async registerAdditionalMcp(ids) {
        const { docs, cli, mcp } = machinePaths()
        const spec: BismuthMcpSpec = { mcpBin: mcp, docsDir: docs, cliBin: cli }
        const wantAll = ids.includes('all')
        const out: Record<string, { ok: boolean; warning?: string }> = {}
        for (const registrar of MCP_REGISTRARS) {
            if (!wantAll && !ids.includes(registrar.id)) continue
            try {
                out[registrar.id] = isMoved()
                    ? { ok: false, warning: movedNote() }
                    : await registrar.register(spec)
            } catch (e) {
                out[registrar.id] = { ok: false, warning: e instanceof Error ? e.message : String(e) }
            }
        }
        return out
    },
    async additionalMcpStatus() {
        const out: Record<string, AdditionalMcpStatus> = {}
        for (const registrar of MCP_REGISTRARS) {
            const detected = registrar.detect() != null
            out[registrar.id] = {
                label: registrar.label,
                detected,
                registered: detected ? await registrar.isRegistered() : false,
            }
        }
        return out
    },
}

/** Read-only status. Never throws. */
export async function getBismuthStatus(
    io: InstallIO = defaultIO,
): Promise<BismuthStatus> {
    const version = io.readMarker()
    const { linked, path } = io.cliLinked()
    let mcpRegistered = false
    try {
        mcpRegistered = await io.mcpRegistered()
    } catch {
        mcpRegistered = false
    }
    const additionalMcp = io.additionalMcpStatus
        ? await io.additionalMcpStatus()
        : undefined
    return {
        installed: version != null,
        version,
        cliPath: path,
        cliLinked: linked,
        mcpRegistered,
        additionalMcp,
    }
}

/**
 * Registration of Bismuth's MCP server with OTHER (non-Claude) agent CLIs. Runs only for CLIs the
 * user named — either on demand (`bismuth install --mcp <cli>`) or, on boot, for whatever is listed
 * in `mcp.registerWith` (naming a CLI there IS the opt-in). A CLI absent from both is never touched,
 * which is the whole point: Claude auto-registers because Bismuth is a Claude-first app, but writing
 * uninvited into someone's Codex or Gemini config is not ours to do.
 * `ids` of `["all"]` registers with every detected registrar. Best-effort per id; never throws.
 */
export async function registerAdditionalMcp(
    ids: string[],
    io: InstallIO = defaultIO,
): Promise<Record<string, { ok: boolean; warning?: string }>> {
    if (!io.registerAdditionalMcp) return {}
    return io.registerAdditionalMcp(ids)
}

/** The listed CLIs still to register: `all` stands for every detected one. */
function unregisteredMcp(ids: string[], status: BismuthStatus['additionalMcp']): string[] {
    const listed = ids.includes('all') && status ? Object.keys(status).filter(id => status[id].detected) : ids
    return listed.filter(id => !status?.[id]?.registered)
}

/** Registers the listed CLIs and returns their warnings. */
async function registerListedMcp(ids: string[], io: InstallIO): Promise<string[]> {
    if (!ids.length) return []
    const results = await registerAdditionalMcp(ids, io)
    return Object.entries(results).flatMap(([id, r]) => (r.warning ? [`${id}: ${r.warning}`] : []))
}

/**
 * Version-gated, idempotent ensure. `src` = the install source dir (bin/ + docs/), normally
 * BISMUTH_INSTALL_SRC. No file is installed when the bundled-binary hash matches the stored marker
 * AND the CLI symlink is present. Every non-dry pass still removes legacy skill links and registers
 * the MCP server wherever it is missing (`claude` when installed, and each `registerWith` CLI).
 * Never throws — failures surface as warnings.
 */
export async function ensureBismuthInstalled(
    src: string | undefined,
    io: InstallIO = defaultIO,
    opts: { dryRun?: boolean; registerWith?: string[] } = {},
): Promise<InstallResult> {
    const status0 = await getBismuthStatus(io)
    if (!src) return { action: 'skipped-no-src', status: status0, warnings: [] }

    const hash = await io.hashSrc(src)
    if (!hash)
        return { action: 'skipped-no-src', status: status0, warnings: [] }

    const refused = io.refusal?.()
    if (refused) return { action: 'refused', status: status0, warnings: [refused] }

    const wasInstalled = status0.version != null
    // Only the files decide a reinstall: MCP registration is its own step, so a machine without
    // `claude` is still up to date.
    if (status0.version === hash && status0.cliLinked) {
        if (opts.dryRun) return { action: 'up-to-date', status: status0, warnings: [] }
        const warnings = io.removeLegacySkills()
        const registerClaude = !status0.mcpRegistered && io.claudeAvailable?.() !== false
        if (registerClaude) {
            const mcp = await io.registerMcp()
            if (mcp.warning) warnings.push(mcp.warning)
        }
        const pending = unregisteredMcp(opts.registerWith ?? [], status0.additionalMcp)
        warnings.push(...(await registerListedMcp(pending, io)))
        const status = registerClaude || pending.length ? await getBismuthStatus(io) : status0
        return { action: 'up-to-date', status, warnings }
    }
    const foreign = io.foreignFile?.(src)
    if (foreign) return { action: 'refused', status: status0, warnings: [foreign] }
    if (opts.dryRun) {
        return {
            action: wasInstalled ? 'would-update' : 'would-install',
            status: status0,
            warnings: [],
        }
    }

    const warnings: string[] = []
    try {
        warnings.push(...(io.installFiles(src) ?? []))
    } catch (e) {
        // no marker is written, so the next pass tries again
        const why = `the files could not be installed: ${e instanceof Error ? e.message : String(e)}`
        return { action: 'refused', status: await getBismuthStatus(io), warnings: [why] }
    }
    const link = io.linkCli()
    if (link.warning) warnings.push(link.warning)
    warnings.push(...io.removeLegacySkills())
    const mcp = await io.registerMcp()
    if (mcp.warning) warnings.push(mcp.warning)
    // Other CLIs the user LISTED in `mcp.registerWith`. Naming a CLI there is the explicit opt-in —
    // the setting would be a footgun otherwise: a user who adds "codex", restarts, and finds nothing
    // registered has been silently ignored. So consent recorded in settings is acted on here, while a
    // CLI absent from the list is still never touched. Best-effort + idempotent, like every step above.
    warnings.push(...(await registerListedMcp(opts.registerWith ?? [], io)))
    try {
        io.writeMarker(hash)
    } catch (e) {
        // the next pass installs again
        warnings.push(`the version marker could not be written: ${e instanceof Error ? e.message : String(e)}`)
    }

    const status = await getBismuthStatus(io)
    return { action: wasInstalled ? 'updated' : 'installed', status, warnings }
}

function isLink(path: string): boolean {
    try {
        return lstatSync(path).isSymbolicLink()
    } catch {
        return false
    }
}

/** The replaced Windows binaries waiting in `bin`. */
function asidesIn(bin: string): string[] {
    try {
        return readdirSync(bin).filter(f => OUR_ASIDE.test(f))
    } catch {
        return []
    }
}

/** goose's stand-in home (chatProviders/acp/gooseBudget.ts) is read-only, so nothing in it can be
 *  deleted until its owner may write there. A link of that name is left alone. */
function unlockGooseHome(home: string): void {
    const dir = join(home, 'goose-home')
    try {
        if (lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) chmodSync(dir, 0o755)
    } catch {
        // not ours to change: the delete below reports what stays
    }
}

const ownFolder = () => join(homedir(), '.bismuth')

/** The folder a whole delete takes. `~/.bismuth` may be a link and BISMUTH_HOME the folder it leads
 *  to: that folder goes when it is named `.bismuth`, else only the link. */
function wholeFolderPath(home: string): string {
    if (isMoved()) return resolve(home)
    const named = resolve(home)
    return isLink(ownFolder()) && !isLink(named) && basename(named) === '.bismuth' ? named : ownFolder()
}

/** Delete the machine folder. One that may hold other files keeps everything but the installed
 *  binaries and the version marker, and a link goes without the folder it leads to. `removed` is
 *  false when any of what Bismuth put there stays. */
function removeMachineFolder(): { removed: boolean; warnings: string[] } {
    const { home, bin, cli, mcp, marker, sharedMark } = machinePaths()
    const whole = ownsWholeFolder()
    const warnings: string[] = []
    const installed = whole ? [] : (sharedFiles() ?? [])
    // Not the daemon: its service still runs from there, and a moved folder leaves the service alone.
    const own = [cli, mcp, marker].map(p => relative(home, p))
    const ours = installed
        .filter(rel => own.includes(rel) || (dirname(rel) === 'bin' && OUR_ASIDE.test(basename(rel))))
        .map(rel => join(home, rel))
    const folder = wholeFolderPath(home)
    // What the folder behind a link keeps is the person's from here on, so its list goes with the link.
    const list = keepsList() ? join(realPath(home), basename(sharedMark)) : null
    const linked = whole && isLink(folder) ? resolve(realPath(dirname(folder)), readlinkSync(folder)) : null
    // the other names of the folder that goes: left behind, they would break the next install
    const aliases = [ownFolder(), resolve(home)].filter(p => p !== folder && isLink(p) && realPath(p) === realPath(folder))
    if (whole && !linked) unlockGooseHome(home)
    let removed = true
    if (isMoved() && whole && !isThere(folder)) {
        // it may be on a disk that is not connected
        removed = false
        warnings.push(`${folder} is not there, so nothing is removed`)
    }
    for (const path of whole ? [folder] : ours) {
        let why = 'some of it could not be deleted'
        try {
            rmSync(path, { recursive: whole, force: true })
        } catch (e) {
            why = e instanceof Error ? e.message : String(e)
        }
        // Looked at, not assumed: a forced delete can leave files behind without an error.
        if (isThere(path)) {
            removed = false
            warnings.push(`failed to remove ${path}: ${why}`)
        }
    }
    if (linked) {
        // one that cannot be seen may be on a disk that is not connected
        if (removed && list)
            try {
                rmSync(list, { force: true })
            } catch (e) {
                warnings.push(`failed to remove ${list}: ${e instanceof Error ? e.message : String(e)}`)
            }
        removed = false
        warnings.push(`${folder} is a link, so the folder it leads to (${linked}) is left in place`)
    } else if (whole && removed)
        for (const alias of aliases)
            try {
                rmSync(alias, { force: true })
            } catch (e) {
                warnings.push(`failed to remove ${alias}: ${e instanceof Error ? e.message : String(e)}`)
            }
    if (!whole) {
        const unlisted = [...own, ...asidesIn(bin).map(f => join('bin', f))].filter(
            rel => !installed.includes(rel) && isThere(join(home, rel)),
        )
        if (unlisted.length) {
            // an empty list is a damaged one: these may well be Bismuth's
            if (!installed.length) removed = false
            warnings.push(`left in place, not listed as installed by Bismuth: ${unlisted.join(', ')}`)
        }
        try {
            writeSharedFiles(installed.filter(rel => isThere(join(home, rel))))
        } catch (e) {
            warnings.push(`could not update the list of installed files: ${e instanceof Error ? e.message : String(e)}`)
        }
        warnings.push(`${home} is not named .bismuth, so the folder and its other files are left in place`)
    }
    return { removed, warnings }
}

/** Remove the daemon service, every CLI symlink that is ours, the global MCP registration, and
 *  ~/.bismuth. A moved machine folder is all that is removed. `removed` is false when
 *  something it had to delete is still there. Never throws. */
export async function uninstallBismuth(): Promise<{
    removed: boolean
    warnings: string[]
}> {
    let refused: string | null
    try {
        refused = homeRefusal() ?? notInstalledReason()
    } catch (e) {
        refused = `could not read the list of installed files, so nothing is removed: ${e instanceof Error ? e.message : String(e)}`
    }
    if (refused) return { removed: false, warnings: [refused] }
    const warnings = isMoved() ? [] : await removeOutsideFolder()
    const folder = removeMachineFolder()
    return { removed: folder.removed, warnings: [...warnings, ...folder.warnings] }
}

/** What install puts outside the machine folder, and the daemon service that runs from it. */
async function removeOutsideFolder(): Promise<string[]> {
    const { home } = machinePaths()
    const warnings: string[] = []
    // First, unload the daemon service: it is KeepAlive, so deleting ~/.bismuth/bin/bismuth-daemon
    // out from under it would leave it crash-looping on a missing binary.
    warnings.push(
        ...(await removeServiceUnit(
            { platform: process.platform, home: homedir(), exec: defaultExec },
            BISMUTH_DAEMON_UNIT,
        )),
    )
    // A daemon registered as Bismuth.app's own agent runs from the bundle and has no unit file.
    warnings.push(
        ...(await removeAppAgent({
            platform: process.platform,
            uid: process.getuid?.() ?? 0,
            exec: defaultExec,
            helper: appServiceHelper(
                process.env.BISMUTH_APP_PATH,
                join(home, 'bin', 'bismuth-daemon'),
            ),
        })),
    )
    for (const link of findOurLinks(LINK_DIRS, home)) {
        try {
            unlinkSync(link)
        } catch (e) {
            warnings.push(
                `failed to remove CLI symlink ${link}: ${e instanceof Error ? e.message : String(e)}`,
            )
        }
    }
    // Same reasoning as the "other CLI" registrars below: don't leave dangling
    // ~/.claude/skills/<id> symlinks (from older builds) pointing into ~/.bismuth/skills, which is
    // about to be deleted. Only removes OUR symlinks — a foreign entry stays untouched.
    warnings.push(...removeLegacySkills(home, CLAUDE_SKILLS_DIR))
    try {
        const claude = whichClaude()
        if (claude)
            await runClaude(claude, ['mcp', 'remove', '-s', 'user', 'bismuth'])
    } catch {
        // best-effort
    }
    // Best-effort: reverse any of the opt-in "other CLI" registrations too, so an uninstall doesn't
    // leave a dangling ~/.codex/~/.cline/~/.openclaw/~/.gemini/~/.qwen/~/.copilot/~/.config/amp/
    // ~/.factory/~/.config/crush/~/.config/goose entry pointing at a bin dir that's about to be
    // deleted. Each registrar's own unregister() already no-ops when we never registered it (or
    // it's a foreign entry), so this is safe to run unconditionally.
    for (const registrar of MCP_REGISTRARS) {
        try {
            await registrar.unregister()
        } catch {
            // best-effort
        }
    }
    return warnings
}
