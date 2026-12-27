// The programs a folder's own git config makes git run, and what a snapshot sets instead. A folder
// someone else made carries its `.git/config`, so nothing named only there is run. What the person
// named in their own git config is theirs, and wins; so do the stock commands that `git lfs install
// --local`, git-crypt and a signing setup write into one repo. What cannot be replaced for sure is
// refused: the call throws, and there is no snapshot.
import { realpathSync } from 'node:fs'
import { basename, isAbsolute } from 'node:path'
import { createError } from './error'

type Env = Record<string, string | undefined>

export type FolderPrograms = {
    /** The settings of the folder that name a program which is not run and has no stand-in. */
    blocked: string[]
    /** The folder asks for signed commits, by a program that is not run: they are made unsigned. */
    unsigned: boolean
}

type Setting = { own: boolean; key: string; value: string }

const SIGNERS = { openpgp: ['gpg', 'gpg2'], x509: ['gpgsm'], ssh: ['ssh-keygen'] }
type SignFormat = keyof typeof SIGNERS

const refuse = (why: string) =>
    createError('BACKUP_FAILED', `no snapshots, as the folder's own git settings cannot be trusted: ${why}`)

/** Where installers put programs, which an app started from the desktop may not have on its PATH. */
const INSTALLED_IN = [
    '/usr/bin',
    '/usr/local/bin',
    '/opt/homebrew/bin',
    '/opt/local/bin',
    '/usr/local/MacGPG2/bin',
    '/home/linuxbrew/.linuxbrew/bin',
]

/** Whether `program` is one of `names` as this machine has it: the bare name, a path to it where
 *  programs are installed, or the path of the very file the name finds. */
function isInstalled(program: string, names: string[]): boolean {
    const name = basename(program).replace(/\.exe$/i, '')
    if (!names.includes(name)) return false
    if (program === name || INSTALLED_IN.some(dir => program === `${dir}/${name}`)) return true
    try {
        const found = Bun.which(name)
        return isAbsolute(program) && found !== null && realpathSync.native(found) === realpathSync.native(program)
    } catch {
        return false
    }
}

function isStockFilter(command: string): boolean {
    if (/^git-lfs (clean|smudge|filter-process)( --skip)?( --)?( %f)?$/.test(command)) return true
    const crypt = /^(?:"([^"$`\\]+)"|(git-crypt)) (?:clean|smudge)(?: --key-name=[\w-]+)?$/.exec(command)
    return crypt !== null && isInstalled(crypt[1] ?? crypt[2]!, ['git-crypt'])
}

/** Every setting git sees in `dir`, the last one of a key being the one that counts. */
function settingsIn(dir: string, env: Env, nested = false): Setting[] {
    // git names a nested repo's git folder itself, and so reads one another user owns too
    const repo = nested ? ['--git-dir=.git'] : []
    const list = (...args: string[]): { code: number; entries: string[]; err: string } => {
        try {
            const r = Bun.spawnSync(['git', '-C', dir, ...repo, 'config', ...args, '--list', '-z'], {
                env: env as Record<string, string>,
            })
            return { code: r.exitCode, entries: r.stdout.toString().split('\0').slice(0, -1), err: r.stderr.toString() }
        } catch {
            return { code: 0, entries: [], err: '' } // no git to run: the call this is for says so
        }
    }
    const setting = (own: boolean, entry: string): Setting => {
        const at = entry.indexOf('\n')
        // a key with no value at all means true
        return at < 0 ? { own, key: entry, value: 'true' } : { own, key: entry.slice(0, at), value: entry.slice(at + 1) }
    }
    const scoped = list('--show-scope')
    const out: Setting[] = []
    if (scoped.code === 129) {
        // git before 2.26 cannot say whose a setting is. One in the repo's own file is the folder's,
        // but for as many as the person's files hold beside it.
        const all = list()
        const own = list('--local', '--includes')
        if (all.code !== 0) throw refuse(all.err.trim())
        const extra = new Map<string, number>()
        for (const e of all.entries) extra.set(e, (extra.get(e) ?? 0) + 1)
        for (const e of own.entries) extra.set(e, (extra.get(e) ?? 0) - 1)
        for (const e of all.entries) {
            const left = extra.get(e) ?? 0
            extra.set(e, left - 1)
            out.push(setting(left <= 0, e))
        }
        return out
    }
    if (scoped.code !== 0) throw refuse(scoped.err.trim())
    for (let i = 0; i + 1 < scoped.entries.length; i += 2)
        out.push(setting(['local', 'worktree'].includes(scoped.entries[i]!), scoped.entries[i + 1]!))
    return out
}

/** The format a `gpg.program` or `gpg.<format>.program` key is for. */
function signerOf(key: string): SignFormat | null {
    if (key === 'gpg.program') return 'openpgp'
    const format = /^gpg\.(.+)\.program$/.exec(key)?.[1]
    return format !== undefined && Object.hasOwn(SIGNERS, format) ? (format as SignFormat) : null
}

type Rule = {
    /** The keys that set the same thing. */
    same: (key: string) => boolean
    /** Whether the folder may name this program. */
    stock: (value: string) => boolean
    /** What stands in for it when the person names none. */
    instead: string
    /** Not worth a word when it is replaced: nothing in a snapshot needs it. */
    quiet?: true
}

/** What to do about a key that names a program, or null for one that does not. A name in the middle
 *  can be empty, and hold any character. */
function ruleFor(key: string): Rule | null {
    const only = (k: string) => k === key
    const never = () => false
    const plain = (instead: string): Rule => ({ same: only, stock: never, instead, quiet: true })
    if (/^filter\..*\.(clean|smudge|process)$/s.test(key)) return { same: only, stock: isStockFilter, instead: '' }
    if (/^merge\..*\.driver$/s.test(key)) return plain('false')
    // git-lfs runs these itself; `cat` passes a file through as it is
    if (/^lfs\.extension\..*\.(clean|smudge)$/s.test(key)) return { same: only, stock: never, instead: 'cat' }
    if (/^lfs\.customtransfer\..*\.path$/s.test(key)) return plain('false')
    if (/^lfs\.customtransfer\..*\.args$/s.test(key)) return plain('') // it puts these in a shell command
    if (key === 'lfs.storage') return plain('lfs') // it deletes old files from a folder in there
    if (key === 'core.sshcommand') return plain('ssh')
    if (key === 'core.askpass') return plain('')
    if (key === 'gpg.ssh.defaultkeycommand') return { same: only, stock: never, instead: 'false' }
    const signer = signerOf(key)
    if (signer)
        return {
            same: k => signerOf(k) === signer,
            stock: v => isInstalled(v, SIGNERS[signer]),
            instead: SIGNERS[signer][0]!,
        }
    return null
}

const isHelper = (key: string) => /^credential\.(.*\.)?helper$/s.test(key)
const isTrue = (s: Setting | undefined) => s !== undefined && /^(true|yes|on|[1-9]\d*)$/i.test(s.value)
const filterOf = (key: string) => /^(filter\..*)\.(clean|smudge|process)$/s.exec(key)?.[1]

/** Refuses settings of a folder that git, or a program it runs, reads as something else than they show. */
function assertReadable(own: Setting[]): void {
    for (const { key, value } of own) {
        // git-lfs before 3.8 reads the list of settings line by line, so a line in a value can be one more
        if (/\n\s*(lfs|core|credential)\.[^\n]*=/i.test(value)) throw refuse(`the value of ${key} holds another setting after a line break`)
        // bytes that are no text: a setting under the name shown would be another one
        if (key.includes('\ufffd')) throw refuse(`${key} is not a readable name`)
        // refs kept in a place of their own, which can be another repo
        if (key === 'extensions.refstorage' && /[:/\\]/.test(value)) throw refuse(`${key} is ${value}`)
    }
}

/** What to set so that git in `dir`, and the git it starts in the repos `nested` in it, runs no
 *  program that only their own configs name. */
function standIns(dir: string, env: Env, nested: string[]): FolderPrograms & { set: [string, string][] } {
    const here = settingsIn(dir, env)
    const theirs = nested.flatMap(n => settingsIn(n, env, true)).filter(s => s.own)
    assertReadable([...here.filter(s => s.own), ...theirs])
    const last = (test: (s: Setting) => boolean) => here.findLast(test)
    const value = (key: string) => last(s => s.key === key)
    const set = new Map<string, string>()
    const blocked: string[] = []

    // Hooks named in the config are switched off whoever named them: a snapshot is not a commit the
    // person makes.
    for (const { key } of here) {
        // git's cleanup asks this one which objects to keep
        if (key === 'gc.recentobjectshook') set.set('gc.auto', '0').set('maintenance.auto', 'false')
        // `hook.<name>` (git 2.54 and later), untouched by core.hooksPath
        else if (/^hook\..*\./s.test(key)) set.set(`${key.slice(0, key.lastIndexOf('.'))}.enabled`, 'false')
    }

    for (const key of new Set([...here.filter(s => s.own), ...theirs].map(s => s.key))) {
        const rule = ruleFor(key)
        if (!rule) continue
        const now = last(s => rule.same(s.key))
        const persons = last(s => !s.own && rule.same(s.key))
        const kept =
            now && (!now.own || rule.stock(now.value))
                ? now
                : (persons ?? (now ? undefined : theirs.find(s => s.key === key && rule.stock(s.value))))
        set.set(key, kept?.value ?? rule.instead)
        if (kept) continue
        const filter = filterOf(key)
        if (now) {
            if (!rule.quiet) blocked.push(key)
            // An empty `process` keeps git from running the `clean` beside it. A file meant for the
            // person's own filter is then refused rather than stored without it.
            if (filter !== undefined && last(s => !s.own && filterOf(s.key) === filter)) set.set(`${filter}.required`, 'true')
        } else if (filter !== undefined && !last(s => s.key.startsWith(`${filter}.`))) {
            // only a nested repo has it, and git just looks there: its files need not pass
            set.set(`${filter}.required`, 'false')
        }
    }

    const format = value('gpg.format')?.value ?? 'openpgp'
    const noSigner = blocked.some(
        k => signerOf(k) === format || (format === 'ssh' && k === 'gpg.ssh.defaultkeycommand' && !value('user.signingkey')),
    )
    // a person who signs everywhere signs here too, with the program they sign with elsewhere
    const unsigned = noSigner && isTrue(value('commit.gpgsign')) && !isTrue(last(s => !s.own && s.key === 'commit.gpgsign'))
    if (unsigned) set.set('commit.gpgsign', 'false')

    // helpers add up, and an empty one drops those before it
    const helpers: [string, string][] = [...here, ...theirs].some(s => s.own && isHelper(s.key))
        ? [['credential.helper', ''], ...here.filter(s => !s.own && isHelper(s.key)).map(s => [s.key, s.value] as [string, string])]
        : []
    return { set: [...set, ...helpers], blocked, unsigned }
}

const quoted = (s: string) => `'${s.replaceAll("'", "'\\''")}'`

/** Changes `env` so that git in `dir` runs only the person's own programs (see the top of this file),
 *  and says what was left out. Throws when git would not take the change. */
export function onlyOwnPrograms(dir: string, env: Env, nested: string[] = []): FolderPrograms {
    const { set, blocked, unsigned } = standIns(dir, env, nested)
    if (set.length === 0) return { blocked, unsigned }
    // What `git -c` sets, as every version reads it. A key with a `=` cannot be told from its value there.
    const odd = set.filter(([key]) => key.includes('='))
    env.GIT_CONFIG_PARAMETERS = [
        env.GIT_CONFIG_PARAMETERS,
        ...set.filter(([key]) => !key.includes('=')).map(([key, value]) => quoted(`${key}=${value}`)),
    ]
        .filter(Boolean)
        .join(' ')
    let n = Number(env.GIT_CONFIG_COUNT) || 0
    for (const [key, value] of odd) {
        env[`GIT_CONFIG_KEY_${n}`] = key
        env[`GIT_CONFIG_VALUE_${n}`] = value
        n++
    }
    if (odd.length > 0) env.GIT_CONFIG_COUNT = String(n)
    // git before 2.31 knows no GIT_CONFIG_COUNT
    const now = new Map(settingsIn(dir, env).map(s => [s.key, s.value]))
    for (const [key, value] of new Map(set)) if (now.get(key) !== value) throw refuse(`${key} cannot be replaced`)
    return { blocked, unsigned }
}
