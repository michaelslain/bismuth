import { tempDir } from './helpers'
import { parseFrontmatter } from '../../daemon/src/lib/frontmatter.ts'
import { parseCronExpression } from '../../daemon/src/daemon/cron.ts'
// core/test/daemon.test.ts
// Unit-tests core/src/daemon.ts against a TEMP BISMUTH_DAEMON_DIR. Each test points
// BISMUTH_DAEMON_DIR at a fresh tmp dir and writes fake state files (device-id /
// devices.json / owner.json), then asserts the contract-exact shapes.
import { test, expect, afterEach } from 'bun:test'
import {
    writeFileSync,
    readFileSync,
    rmSync,
    mkdirSync,
    existsSync,
    symlinkSync,
    statSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { bismuthHome } from '../src/bismuthHome'
import { join } from 'node:path'
import {
    listDevices,
    getOwner,
    setOwner,
    thisDeviceId,
    daemonStatus,
    setCronEnabled,
    setProcessEnabled,
    runCron,
    createCron,
    createCronFromTemplate,
    createProcess,
    deleteCron,
    deleteProcess,
    daemonMachineDir,
    migrateDaemonState,
    registerVaultRoot,
    daemonOptIn,
    vaultRegistryLogFile,
    vaultsSeenFile,
    readVaultsSeen,
    readDaemonSessionIds,
    vaultSessionIdsFile,
    parseSessionIds,
    isEphemeralVaultRoot,
    isDevVaultRoot,
    vaultRootPresence,
} from '../src/daemon'
import { daemonSnapshot } from '../src/daemonGraph'
import { readRegisteredVaultRoots } from '../src/vaultRegistry'

const created: string[] = []

/** Make a tmp daemon machine dir, point BISMUTH_DAEMON_DIR at it, and return the path. */
function makeHome(files: Record<string, string>): string {
    const home = tempDir('bismuth-daemon-')
    created.push(home)
    process.env.BISMUTH_DAEMON_DIR = home
    for (const [name, contents] of Object.entries(files)) {
        writeFileSync(join(home, name), contents)
    }
    return home
}

afterEach(() => {
    delete process.env.BISMUTH_DAEMON_DIR
    for (const home of created.splice(0)) {
        try {
            rmSync(home, { recursive: true, force: true })
        } catch {
            /* */
        }
    }
})

test('migrateDaemonState copies a legacy claude-bot brain into the vault, COPY-ONLY + machine-gated', () => {
    const home = makeHome({}) // points BISMUTH_DAEMON_DIR at a temp machine dir (holds the marker)
    // Fake legacy ~/.claude-bot with memory + crons.
    const legacy = tempDir('legacy-cb-')
    created.push(legacy)
    mkdirSync(join(legacy, 'memory'), { recursive: true })
    writeFileSync(join(legacy, 'memory', 'note.md'), 'old memory')
    mkdirSync(join(legacy, 'crons'), { recursive: true })
    writeFileSync(join(legacy, 'crons', 'dream.md'), 'schedule')
    const vaultA = tempDir('vaultA-')
    created.push(vaultA)

    // Migrates into vault A: content copied, source preserved, marker records the destination.
    expect(migrateDaemonState(vaultA, legacy)).toBe(true)
    expect(
        readFileSync(join(vaultA, '.daemon', 'memory', 'note.md'), 'utf8'),
    ).toBe('old memory')
    expect(existsSync(join(vaultA, '.daemon', 'crons', 'dream.md'))).toBe(true)
    expect(existsSync(join(legacy, 'memory', 'note.md'))).toBe(true) // COPY-ONLY: source never deleted
    expect(readFileSync(join(home, '.claude-bot-migrated'), 'utf8')).toBe(
        vaultA,
    )

    // Idempotent for vault A; a SECOND vault does NOT get the brain (machine-gated to one).
    expect(migrateDaemonState(vaultA, legacy)).toBe(true)
    const vaultB = tempDir('vaultB-')
    created.push(vaultB)
    expect(migrateDaemonState(vaultB, legacy)).toBe(false)
    expect(existsSync(join(vaultB, '.daemon', 'memory'))).toBe(false)
})

test("migrateDaemonState merges per-file — a pre-created empty .daemon/memory + a seeded cron don't block it", () => {
    // Regression: the migration used to skip a whole subdir if it already existed, so the daemon
    // pre-creating an empty .daemon/memory (or reconcileSeeds seeding a default cron) stranded the
    // user's real memory/crons in ~/.claude-bot. Per-file merge fixes it.
    makeHome({})
    const legacy = tempDir('legacy-cb-')
    created.push(legacy)
    mkdirSync(join(legacy, 'memory'), { recursive: true })
    writeFileSync(join(legacy, 'memory', 'a.md'), 'note a')
    writeFileSync(join(legacy, 'memory', 'b.md'), 'note b')
    mkdirSync(join(legacy, 'crons'), { recursive: true })
    writeFileSync(join(legacy, 'crons', 'dream.md'), 'LEGACY dream')
    writeFileSync(join(legacy, 'crons', 'book-quotes.md'), 'legacy custom cron')

    const vault = tempDir('vault-')
    created.push(vault)
    // Simulate the daemon having already booted this vault: an EMPTY .daemon/memory + a SEEDED cron.
    mkdirSync(join(vault, '.daemon', 'memory'), { recursive: true })
    mkdirSync(join(vault, '.daemon', 'crons'), { recursive: true })
    writeFileSync(join(vault, '.daemon', 'crons', 'dream.md'), 'SEEDED dream')

    expect(migrateDaemonState(vault, legacy)).toBe(true)
    // Memory now migrates despite the pre-existing empty dir (the bug).
    expect(readFileSync(join(vault, '.daemon', 'memory', 'a.md'), 'utf8')).toBe(
        'note a',
    )
    expect(readFileSync(join(vault, '.daemon', 'memory', 'b.md'), 'utf8')).toBe(
        'note b',
    )
    // The user's other legacy cron is brought over...
    expect(existsSync(join(vault, '.daemon', 'crons', 'book-quotes.md'))).toBe(
        true,
    )
    // ...but the already-present (seeded) default is NOT clobbered.
    expect(
        readFileSync(join(vault, '.daemon', 'crons', 'dream.md'), 'utf8'),
    ).toBe('SEEDED dream')
})

test('migrateDaemonState is a no-op when there is no legacy claude-bot dir', () => {
    makeHome({})
    const vault = tempDir('vaultC-')
    created.push(vault)
    expect(
        migrateDaemonState(vault, join(tmpdir(), 'does-not-exist-claude-bot')),
    ).toBe(false)
    expect(existsSync(join(vault, '.daemon'))).toBe(false)
})

/** vaults.json as it is on disk — a plain array of absolute path strings, in write order. */
function readVaultPaths(home: string): string[] {
    return JSON.parse(
        readFileSync(join(home, 'vaults.json'), 'utf8'),
    ) as string[]
}

test('registerVaultRoot writes an absolute path into vaults.json, creating it if absent', () => {
    const home = makeHome({})
    const vault = tempDir('vaultRoot-')
    created.push(vault)
    registerVaultRoot(vault, home)
    const written = JSON.parse(readFileSync(join(home, 'vaults.json'), 'utf8'))
    expect(written).toEqual([vault])
})

// ── vaults.json's element shape is a FROZEN cross-process contract ──────────────────────────────
//
// vaults.json is not core's private file. The daemon that reads it is a separately installed,
// long-lived binary (~/.bismuth/bin/bismuth-daemon under launchd) that the user updates on their
// own schedule, and it parses the array as plain path STRINGS
// (`arr.filter(r => typeof r === "string")`). Enrich the elements into objects and the FIRST boot
// of the new core leaves the already-running old binary seeing ZERO vaults — every cron in every
// vault stops firing, with no log line, no toast, and DaemonList still drawing them as enabled.
// Per-vault metadata therefore goes in a SIDECAR (vaults-seen.json), never in these elements.

test('vaults.json elements stay plain strings — an older installed daemon binary can still read it', () => {
    const home = makeHome({})
    const vaultA = tempDir('vaultRoot-a-')
    const vaultB = tempDir('vaultRoot-b-')
    created.push(vaultA, vaultB)
    registerVaultRoot(vaultA, home)
    registerVaultRoot(vaultB, home)
    const written = JSON.parse(
        readFileSync(join(home, 'vaults.json'), 'utf8'),
    ) as unknown[]
    expect(Array.isArray(written)).toBe(true)
    for (const entry of written) expect(typeof entry).toBe('string')
    // The exact filter an old binary applies must keep every vault.
    expect(
        written.filter((r): r is string => typeof r === 'string').sort(),
    ).toEqual([vaultA, vaultB].sort())
})

test('registerVaultRoot records lastSeen in the vaults-seen.json sidecar, not in vaults.json', () => {
    const home = makeHome({})
    const vault = tempDir('vaultRoot-')
    created.push(vault)
    registerVaultRoot(vault, home)
    expect(readFileSync(join(home, 'vaults.json'), 'utf8')).not.toContain(
        'lastSeenISO',
    )
    const seen = readVaultsSeen(home)!
    expect(Object.keys(seen)).toEqual([vault])
    expect(Number.isNaN(Date.parse(seen[vault]))).toBe(false)
})

test('registerVaultRoot leaves an already-correct vaults.json byte-identical (no needless rewrite)', () => {
    const home = makeHome({})
    const vault = tempDir('vaultRoot-')
    created.push(vault)
    registerVaultRoot(vault, home)
    const first = readFileSync(join(home, 'vaults.json'), 'utf8')
    registerVaultRoot(vault, home)
    expect(readFileSync(join(home, 'vaults.json'), 'utf8')).toBe(first)
})

test("registerVaultRoot is idempotent — dedupes on the resolved path, doesn't duplicate", () => {
    const home = makeHome({})
    const vault = tempDir('vaultRoot-')
    created.push(vault)
    registerVaultRoot(vault, home)
    registerVaultRoot(vault, home)
    registerVaultRoot(join(vault, '.', '.'), home) // same root, spelled differently
    expect(readVaultPaths(home)).toEqual([vault])
})

test('registerVaultRoot appends to an existing registry without clobbering other vaults', () => {
    const home = makeHome({})
    const vaultA = tempDir('vaultA-')
    const vaultB = tempDir('vaultB-')
    created.push(vaultA, vaultB)
    registerVaultRoot(vaultA, home)
    registerVaultRoot(vaultB, home)
    expect(readVaultPaths(home).sort()).toEqual([vaultA, vaultB].sort())
})

const DAMAGED = ['', 'not json{{{', '["/a", "/b', '{"vaults":[]}', 'null']

test('registerVaultRoot makes a damaged vaults.json again from the stamps, every vault in it', () => {
    for (const text of [...DAMAGED, '[7]']) {
        const home = makeHome({})
        const [a, b, c] = ['a', 'b', 'c'].map(n => tempDir(`vaultRoot-${n}-`)) as [string, string, string]
        created.push(a, b, c)
        registerVaultRoot(a, home)
        registerVaultRoot(b, home)
        writeFileSync(join(home, 'vaults.json'), text)
        registerVaultRoot(c, home)
        expect(readVaultPaths(home).sort()).toEqual([a, b, c].sort())
        expect(readFileSync(vaultRegistryLogFile(home), 'utf8')).toContain('was damaged')
    }
})

test('registerVaultRoot takes a vaults.json that is a link to nothing for a damaged one', () => {
    const home = makeHome({})
    const [a, b] = ['a', 'b'].map(n => tempDir(`vaultRoot-${n}-`)) as [string, string]
    created.push(a, b)
    registerVaultRoot(a, home)
    rmSync(join(home, 'vaults.json'))
    symlinkSync('/nowhere/vaults.json', join(home, 'vaults.json'))
    expect(() => readRegisteredVaultRoots(home)).toThrow()
    registerVaultRoot(b, home)
    expect(readVaultPaths(home).sort()).toEqual([a, b].sort())
})

test('registerVaultRoot keeps what a partly damaged vaults.json still names, stamped or not', () => {
    const home = makeHome({})
    const [a, b, c] = ['a', 'b', 'c'].map(n => tempDir(`vaultRoot-${n}-`)) as [string, string, string]
    created.push(a, b, c)
    registerVaultRoot(a, home)
    writeFileSync(join(home, 'vaults.json'), JSON.stringify([b, null]))
    registerVaultRoot(c, home)
    expect(readVaultPaths(home).sort()).toEqual([a, b, c].sort())
    // each has a stamp now, so the list can be made again from them
    expect(Object.keys(readVaultsSeen(home)!).sort()).toEqual([a, b, c].sort())
})

test('registerVaultRoot leaves a damaged vaults.json when nothing tells which vaults it named', () => {
    for (const text of DAMAGED) {
        const home = makeHome({ 'vaults.json': text })
        const vault = tempDir('vaultRoot-')
        created.push(vault)
        expect(() => registerVaultRoot(vault, home)).not.toThrow()
        expect(readFileSync(join(home, 'vaults.json'), 'utf8')).toBe(text)
        expect(() => readRegisteredVaultRoots(home)).toThrow()
        expect(existsSync(vaultsSeenFile(home))).toBe(false)
        expect(readFileSync(vaultRegistryLogFile(home), 'utf8')).toContain('open each of your vaults')
    }
})

test('daemonMachineDir honors BISMUTH_DAEMON_DIR, else falls back to ~/.bismuth/daemon', () => {
    delete process.env.BISMUTH_DAEMON_DIR
    expect(daemonMachineDir()).toBe(join(bismuthHome(), 'daemon'))
    process.env.BISMUTH_DAEMON_DIR = '/custom/daemon/dir'
    expect(daemonMachineDir()).toBe('/custom/daemon/dir')
    delete process.env.BISMUTH_DAEMON_DIR
})

test('missing files: everything degrades to empty/null, never throws', () => {
    makeHome({}) // empty home — no device-id, no devices.json, no owner.json
    expect(thisDeviceId()).toBeNull()
    expect(getOwner()).toBeNull()
    expect(listDevices()).toEqual({ devices: [], ownerDeviceId: null })
    const status = daemonStatus()
    expect(status.running).toBe(false)
    expect(status.thisDeviceId).toBeNull()
    expect(status.owner).toBeNull()
})

test('listDevices reads devices.json and flags owner + this device', () => {
    makeHome({
        'device-id': 'dev-a\n',
        'devices.json': JSON.stringify({
            'dev-a': {
                label: 'laptop',
                lastSeenISO: '2026-06-01T00:00:00.000Z',
            },
            'dev-b': {
                label: 'desktop',
                lastSeenISO: '2026-06-02T00:00:00.000Z',
            },
        }),
        'owner.json': JSON.stringify({
            ownerDeviceId: 'dev-b',
            ownerLabel: 'desktop',
            updatedAt: '2026-06-02T00:00:00.000Z',
        }),
    })

    const { devices, ownerDeviceId } = listDevices()
    expect(ownerDeviceId).toBe('dev-b')
    expect(devices).toContainEqual({
        deviceId: 'dev-a',
        label: 'laptop',
        lastSeenISO: '2026-06-01T00:00:00.000Z',
        isOwner: false,
        isThis: true,
    })
    expect(devices).toContainEqual({
        deviceId: 'dev-b',
        label: 'desktop',
        lastSeenISO: '2026-06-02T00:00:00.000Z',
        isOwner: true,
        isThis: false,
    })
})

test('getOwner returns the parsed owner.json, null when absent', () => {
    makeHome({
        'owner.json': JSON.stringify({
            ownerDeviceId: 'dev-x',
            ownerLabel: 'the-mac',
            updatedAt: '2026-06-03T12:00:00.000Z',
        }),
    })
    expect(getOwner()).toEqual({
        ownerDeviceId: 'dev-x',
        ownerLabel: 'the-mac',
        updatedAt: '2026-06-03T12:00:00.000Z',
    })
})

test('setOwner round-trips and writes a contract-exact owner.json', () => {
    const home = makeHome({
        'device-id': 'dev-a',
        'devices.json': JSON.stringify({
            'dev-a': {
                label: 'laptop',
                lastSeenISO: '2026-06-01T00:00:00.000Z',
            },
            'dev-b': {
                label: 'desktop',
                lastSeenISO: '2026-06-02T00:00:00.000Z',
            },
        }),
    })

    const owner = setOwner('dev-b')
    // Return value: exactly the contract keys, label looked up from devices.json.
    expect(owner.ownerDeviceId).toBe('dev-b')
    expect(owner.ownerLabel).toBe('desktop')
    expect(typeof owner.updatedAt).toBe('string')
    expect(Number.isNaN(Date.parse(owner.updatedAt))).toBe(false)

    // On disk: owner.json parses back to exactly { ownerDeviceId, ownerLabel, updatedAt }.
    const onDisk = JSON.parse(readFileSync(join(home, 'owner.json'), 'utf8'))
    expect(Object.keys(onDisk).sort()).toEqual([
        'ownerDeviceId',
        'ownerLabel',
        'updatedAt',
    ])
    expect(onDisk).toEqual(owner)

    // And the file is now what getOwner / listDevices read.
    expect(getOwner()).toEqual(owner)
    const { ownerDeviceId, devices } = listDevices()
    expect(ownerDeviceId).toBe('dev-b')
    expect(devices.find(d => d.deviceId === 'dev-b')?.isOwner).toBe(true)
})

test('setOwner replaces owner.json whole, never writing into the file in place', () => {
    const home = makeHome({
        'devices.json': JSON.stringify({ 'dev-a': { label: 'laptop', lastSeenISO: '2026-06-01T00:00:00.000Z' } }),
        'owner.json': '{}',
    })
    const before = statSync(join(home, 'owner.json')).ino
    setOwner('dev-a')
    expect(statSync(join(home, 'owner.json')).ino).not.toBe(before)
})

test('setOwner rejects an unknown device', () => {
    makeHome({
        'devices.json': JSON.stringify({
            'dev-a': {
                label: 'laptop',
                lastSeenISO: '2026-06-01T00:00:00.000Z',
            },
        }),
    })
    expect(() => setOwner('nope')).toThrow()
})

test('setOwner rejects an unknown device with a 400, not a 500', () => {
    makeHome({
        'devices.json': JSON.stringify({
            'dev-a': {
                label: 'laptop',
                lastSeenISO: '2026-06-01T00:00:00.000Z',
            },
        }),
    })
    expect(() => setOwner('nope')).toThrowError(
        expect.objectContaining({ statusCode: 400 }),
    )
})

test('daemonStatus reports running when daemon.pid holds a live pid', () => {
    makeHome({
        'device-id': 'dev-a',
        'daemon.pid': String(process.pid), // this test process is, by definition, alive
    })
    const status = daemonStatus()
    expect(status.running).toBe(true)
    expect(status.thisDeviceId).toBe('dev-a')
})

test('daemonStatus reports not running for a dead pid', () => {
    makeHome({
        // pid 1 exists, but use a very high pid that's almost certainly free instead.
        'daemon.pid': '2147483646',
    })
    expect(daemonStatus().running).toBe(false)
})

// ── enable / disable / run (writes to the shared claude-bot files) ────────────

/** Write `<home>/<subdir>/<name>.md` with the given frontmatter map + body. */
function writeDef(
    home: string,
    subdir: 'crons' | 'processes',
    name: string,
    fm: Record<string, string>,
    body = 'do the thing',
): void {
    mkdirSync(join(home, subdir), { recursive: true })
    const lines = [
        '---',
        ...Object.entries(fm).map(([k, v]) => `${k}: ${v}`),
        '---',
        body,
        '',
    ]
    writeFileSync(join(home, subdir, `${name}.md`), lines.join('\n'))
}

/** The frontmatter block of a written `*.md`, for asserting raw lines claude-bot's
 *  naive parser will read (it splits each `key: value` line as a string). */
function frontmatterText(home: string, subdir: string, base: string): string {
    const md = readFileSync(join(home, subdir, `${base}.md`), 'utf8')
    return md.match(/^---\n([\s\S]*?)\n---/)?.[1] ?? ''
}

test("setCronEnabled flips the cron's enabled frontmatter (claude-bot-readable) both ways", () => {
    const home = makeHome({})
    writeDef(home, 'crons', 'dream', { schedule: '"0 * * * *"' })

    setCronEnabled('dream', false, home)
    // Raw line claude-bot's parser reads: `enabled: false` (bare, not quoted).
    expect(frontmatterText(home, 'crons', 'dream')).toMatch(/^enabled: false$/m)
    // And Bismuth's own reader sees it disabled.
    expect(
        daemonSnapshot(home).crons.find(c => c.name === 'dream')?.enabled,
    ).toBe(false)
    // The schedule (and body) survive the edit.
    expect(
        daemonSnapshot(home).crons.find(c => c.name === 'dream')?.schedule,
    ).toBe('0 * * * *')

    setCronEnabled('dream', true, home)
    expect(frontmatterText(home, 'crons', 'dream')).toMatch(/^enabled: true$/m)
    expect(
        daemonSnapshot(home).crons.find(c => c.name === 'dream')?.enabled,
    ).toBe(true)
})

test('setCronEnabled does NOT write a trigger (crons re-read each tick)', () => {
    const home = makeHome({})
    writeDef(home, 'crons', 'dream', { schedule: '"0 * * * *"' })
    setCronEnabled('dream', false, home)
    expect(existsSync(join(home, 'crons', '.triggers'))).toBe(false)
})

test('setProcessEnabled flips frontmatter AND drops a reconcile trigger named by basename', () => {
    const home = makeHome({})
    writeDef(home, 'processes', 'engage-loop', { command: '"bun run loop.ts"' })

    setProcessEnabled('engage-loop', false, home)
    expect(frontmatterText(home, 'processes', 'engage-loop')).toMatch(
        /^enabled: false$/m,
    )
    // The general process-trigger port: a file named by the FILE basename.
    expect(
        existsSync(join(home, 'processes', '.triggers', 'engage-loop')),
    ).toBe(true)
    expect(
        daemonSnapshot(home).processes.find(p => p.name === 'engage-loop')
            ?.enabled,
    ).toBe(false)
})

test("runCron writes a trigger file named by the cron's basename, validating it exists", () => {
    const home = makeHome({})
    writeDef(home, 'crons', 'vault-review', { schedule: '"0 */4 * * *"' })

    runCron('vault-review', home)
    // claude-bot's processTriggers() loads `<base>.md`, so the trigger MUST be the basename.
    expect(existsSync(join(home, 'crons', '.triggers', 'vault-review'))).toBe(
        true,
    )
    // Content is an ISO timestamp (what a manual cron-run request writes).
    const body = readFileSync(
        join(home, 'crons', '.triggers', 'vault-review'),
        'utf8',
    )
    expect(Number.isNaN(Date.parse(body))).toBe(false)
})

test('resolves by frontmatter `name` when it differs from the filename, but keys the trigger by FILENAME', () => {
    const home = makeHome({})
    // File is `weird.md`, but its display name (the graph node label) is "Pretty Name".
    writeDef(home, 'crons', 'weird', {
        name: '"Pretty Name"',
        schedule: '"0 0 * * *"',
    })

    // Toggle/run by the label (what the UI sends) — resolves the backing file…
    setCronEnabled('Pretty Name', false, home)
    expect(frontmatterText(home, 'crons', 'weird')).toMatch(/^enabled: false$/m)

    runCron('Pretty Name', home)
    // …but the trigger filename is the FILE basename `weird` (what claude-bot loads), not the label.
    expect(existsSync(join(home, 'crons', '.triggers', 'weird'))).toBe(true)
    expect(existsSync(join(home, 'crons', '.triggers', 'Pretty Name'))).toBe(
        false,
    )
})

test('unknown cron/process name throws (404 AppError)', () => {
    const home = makeHome({})
    writeDef(home, 'crons', 'dream', { schedule: '"0 * * * *"' })
    expect(() => setCronEnabled('nope', false, home)).toThrow()
    expect(() => runCron('nope', home)).toThrow()
    expect(() => setProcessEnabled('nope', false, home)).toThrow()
})

// ── create / delete (writes a brand-new cron/process definition) ──────────────

test('createCron slugifies the name for the FILE, but writes the quoted DISPLAY name into frontmatter, and returns the slug as `file`', () => {
    const home = makeHome({})
    const result = createCron('Answer Emails!', home)
    expect(result).toEqual({ file: 'answer-emails' })
    const md = readFileSync(
        join(home, 'crons', 'answer-emails.md'),
        'utf8',
    )
    expect(md).toContain('name: "Answer Emails!"')
    expect(md).toContain('schedule: 0 9 * * *')
    expect(md).toContain('enabled: false')
    // Bismuth's own reader can see the new cron immediately, under its DISPLAY name.
    const snap = daemonSnapshot(home)
    const cron = snap.crons.find(c => c.file === 'answer-emails')
    expect(cron).toMatchObject({
        name: 'Answer Emails!',
        schedule: '0 9 * * *',
        enabled: false,
    })
    // The daemon's own frontmatter reader must see the SAME display name, unquoted — it
    // JSON-decodes a `"…"`-wrapped value (see daemon/src/lib/frontmatter.ts), so the quoted
    // write here round-trips through both readers identically.
    const { frontmatter } = parseFrontmatter(md)
    expect(frontmatter.name).toBe('Answer Emails!')
    expect(parseCronExpression(frontmatter.schedule!)?.minute).toBe('0')
})

test('createCron caps an extremely long name to a ≤100-char slug without throwing', () => {
    const home = makeHome({})
    const longName = 'a'.repeat(300)
    const result = createCron(longName, home)
    expect(result.file.length).toBeLessThanOrEqual(100)
    expect(existsSync(join(home, 'crons', `${result.file}.md`))).toBe(true)
})

test('a new cron where a file sits at .daemon/crons says so, and leaves the file alone', () => {
    const vault = tempDir('vault-crons-file-')
    const home = join(vault, '.daemon')
    mkdirSync(home)
    writeFileSync(join(home, 'crons'), 'mine')
    const words = 'a folder is needed where the file "crons" is. rename or move the file, or choose another folder'
    expect(() => createCron('Answer Emails', home)).toThrowError(words)
    expect(() => createCronFromTemplate('sort-notes', home)).toThrowError(words)
    expect(readFileSync(join(home, 'crons'), 'utf8')).toBe('mine')
})

test('createCron creating the same name twice throws a 409 EEXIST on the second call', () => {
    const home = makeHome({})
    createCron('Answer Emails!', home)
    expect(() => createCron('Answer Emails!', home)).toThrowError(
        expect.objectContaining({ code: 'EEXIST', statusCode: 409 }),
    )
})

test('createCron slug: lowercases, collapses runs of invalid chars into one dash, trims edges', () => {
    const home = makeHome({})
    expect(createCron('  Weekly   Vault Review!!  ', home)).toEqual({
        file: 'weekly-vault-review',
    })
})

test('createCron rejects a name that slugifies to empty with a 400 EINVAL', () => {
    const home = makeHome({})
    expect(() => createCron('!!!', home)).toThrowError(
        expect.objectContaining({ code: 'EINVAL', statusCode: 400 }),
    )
    expect(() => createCron('', home)).toThrowError(
        expect.objectContaining({ code: 'EINVAL', statusCode: 400 }),
    )
})

test('createCron rejects a clashing slug with a 409 EEXIST, leaving the existing file untouched', () => {
    const home = makeHome({})
    writeDef(home, 'crons', 'dream', { schedule: '"0 * * * *"' })
    const before = readFileSync(join(home, 'crons', 'dream.md'), 'utf8')
    expect(() => createCron('dream', home)).toThrowError(
        expect.objectContaining({ code: 'EEXIST', statusCode: 409 }),
    )
    expect(readFileSync(join(home, 'crons', 'dream.md'), 'utf8')).toBe(before)
})

test('createProcess slugifies the name for the FILE, but writes the quoted DISPLAY name, with a command placeholder', () => {
    const home = makeHome({})
    const result = createProcess('Web Search', home)
    expect(result).toEqual({ file: 'web-search' })
    const md = readFileSync(join(home, 'processes', 'web-search.md'), 'utf8')
    expect(md).toContain('name: "Web Search"')
    expect(md).toContain('command: echo')
    expect(md).toContain('args: ["replace me"]')
    expect(md).toContain('enabled: false')
    const { frontmatter } = parseFrontmatter(md)
    expect(frontmatter.name).toBe('Web Search')
    const snap = daemonSnapshot(home)
    expect(
        snap.processes.find(p => p.file === 'web-search'),
    ).toMatchObject({ name: 'Web Search', enabled: false })
})

test('createProcess rejects empty/invalid slug (400) and a clashing slug (409)', () => {
    const home = makeHome({})
    expect(() => createProcess('***', home)).toThrowError(
        expect.objectContaining({ code: 'EINVAL', statusCode: 400 }),
    )
    createProcess('backup-watcher', home)
    expect(() => createProcess('backup-watcher', home)).toThrowError(
        expect.objectContaining({ code: 'EEXIST', statusCode: 409 }),
    )
})

test('createProcess names the file that is where the processes folder goes', () => {
    const home = makeHome({})
    rmSync(join(home, 'processes'), { recursive: true, force: true })
    writeFileSync(join(home, 'processes'), 'mine')
    expect(() => createProcess('web', home)).toThrow('where the file "processes" is')
    expect(readFileSync(join(home, 'processes'), 'utf8')).toBe('mine')
})

test('deleteCron unlinks the definition file', () => {
    const home = makeHome({})
    writeDef(home, 'crons', 'dream', { schedule: '"0 * * * *"' })
    deleteCron('dream', home)
    expect(existsSync(join(home, 'crons', 'dream.md'))).toBe(false)
})

test('deleteCron resolves by frontmatter `name`, unlinking the FILE it backs', () => {
    const home = makeHome({})
    writeDef(home, 'crons', 'weird', {
        name: '"Pretty Name"',
        schedule: '"0 0 * * *"',
    })
    deleteCron('Pretty Name', home)
    expect(existsSync(join(home, 'crons', 'weird.md'))).toBe(false)
})

test('deleteCron on an unknown name throws a 404 ENOENT', () => {
    const home = makeHome({})
    expect(() => deleteCron('nope', home)).toThrowError(
        expect.objectContaining({ code: 'ENOENT', statusCode: 404 }),
    )
})

test('deleteCron refuses a cron listed as running with a 409 EBUSY, leaving it in place', () => {
    const home = makeHome({})
    writeDef(home, 'crons', 'dream', { schedule: '"0 * * * *"' })
    mkdirSync(join(home, 'crons'), { recursive: true })
    writeFileSync(
        join(home, 'crons', '.running.json'),
        JSON.stringify({ dream: { startedAt: new Date().toISOString() } }),
    )
    expect(() => deleteCron('dream', home)).toThrowError(
        expect.objectContaining({ code: 'EBUSY', statusCode: 409 }),
    )
    expect(existsSync(join(home, 'crons', 'dream.md'))).toBe(true)
})

test('deleteProcess unlinks the definition AND drops a reconcile trigger named by basename', () => {
    const home = makeHome({})
    writeDef(home, 'processes', 'engage-loop', {
        command: '"bun run loop.ts"',
    })
    deleteProcess('engage-loop', home)
    expect(existsSync(join(home, 'processes', 'engage-loop.md'))).toBe(false)
    expect(
        existsSync(join(home, 'processes', '.triggers', 'engage-loop')),
    ).toBe(true)
})

test('deleteProcess on an unknown name throws a 404 ENOENT', () => {
    const home = makeHome({})
    expect(() => deleteProcess('nope', home)).toThrowError(
        expect.objectContaining({ code: 'ENOENT', statusCode: 404 }),
    )
})

test('registerVaultRoot keeps throwaway (temp) vaults out of a persistent registry', () => {
    // A NON-temp home stands in for the real machine dir (the guard discriminates on the home
    // being persistent); lives inside the test dir and is removed at the end.
    const home = join(import.meta.dir, `.vaultroot-home-${process.pid}`)
    mkdirSync(home, { recursive: true })
    try {
        const tempVault = tempDir('vaultRoot-')
        created.push(tempVault)
        registerVaultRoot(tempVault, home)
        // A temp vault never enters a persistent registry — not even creating the file.
        expect(existsSync(join(home, 'vaults.json'))).toBe(false)
        // Pre-existing strays (temp entries from before the guard + vanished dirs) are pruned
        // the next time a REAL vault registers.
        writeFileSync(
            join(home, 'vaults.json'),
            JSON.stringify([tempVault, '/nope/never-existed']),
        )
        const realVault = join(
            import.meta.dir,
            `.vaultroot-real-${process.pid}`,
        )
        mkdirSync(realVault, { recursive: true })
        try {
            registerVaultRoot(realVault, home)
            expect(readVaultPaths(home)).toEqual([realVault])
        } finally {
            rmSync(realVault, { recursive: true, force: true })
        }
    } finally {
        rmSync(home, { recursive: true, force: true })
    }
})

// ── The registry TTL: stamps in the SIDECAR, 30-day retirement in vaults.json ─────────────────
//
// registerVaultRoot's self-heal (real home only, see the temp-guard test above) also retires an
// entry nothing has been seen using in VAULT_REGISTRY_TTL_MS — a real-but-abandoned vault used to
// sit in the registry forever, so the daemon kept booting a full brain for it and every cron fired
// against it right alongside every live vault.
//
// "Seen" is recorded in vaults-seen.json, a `{path: iso}` sidecar, so that vaults.json itself never
// changes shape (see the frozen-contract tests above). The sidecar is ADVISORY: every path below
// that costs it — missing, corrupt, unwritable — must degrade to keeping vaults, never to dropping
// them.

/** A non-temp home (see the temp-guard test above for why: registerVaultRoot's self-heal/TTL path
 *  only runs against a REAL, persistent home) inside the test dir, cleaned up by the caller. */
function realHome(name: string): string {
    const home = join(import.meta.dir, `.vaultroot-${name}-${process.pid}`)
    mkdirSync(home, { recursive: true })
    created.push(home)
    return home
}

/** Seed `home`'s sidecar with explicit stamps — i.e. give the TTL a history to judge against. */
function seedSeen(home: string, seen: Record<string, string>): void {
    writeFileSync(vaultsSeenFile(home), JSON.stringify(seen, null, 2))
}

/** An ISO stamp `days` in the past. */
function daysAgo(days: number): string {
    return new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString()
}

test('registerVaultRoot rewrites a plain-string vaults.json as plain strings, seeding the sidecar', () => {
    const home = realHome('migrate')
    const vault = realHome('migrate-vault')
    writeFileSync(join(home, 'vaults.json'), JSON.stringify([vault]))
    expect(() => registerVaultRoot(vault, home)).not.toThrow()
    expect(readVaultPaths(home)).toEqual([vault])
    expect(Number.isNaN(Date.parse(readVaultsSeen(home)![vault]))).toBe(false)
})

test('registerVaultRoot migrates a legacy {path,lastSeenISO} vaults.json back to strings + sidecar', () => {
    // A pre-release build of this feature briefly wrote object elements. Any machine that ran it must
    // heal back to the frozen string shape — carrying the stamps it recorded into the sidecar rather
    // than throwing away that history.
    const home = realHome('legacy-obj')
    const other = realHome('legacy-obj-other')
    const opened = realHome('legacy-obj-opened')
    const stamp = daysAgo(3)
    writeFileSync(
        join(home, 'vaults.json'),
        JSON.stringify([
            { path: other, lastSeenISO: stamp },
            { path: opened, lastSeenISO: daysAgo(1) },
        ]),
    )
    registerVaultRoot(opened, home)

    const written = JSON.parse(
        readFileSync(join(home, 'vaults.json'), 'utf8'),
    ) as unknown[]
    for (const entry of written) expect(typeof entry).toBe('string')
    expect(written.sort()).toEqual([other, opened].sort())
    expect(readVaultsSeen(home)![other]).toBe(stamp) // the legacy stamp survived the move
})

test('registerVaultRoot keeps every entry when there is NO stamp history at all (fresh/wiped sidecar)', () => {
    // The first boot after upgrade, or a deleted sidecar: "no history" must read as "unknown age",
    // never as "everything is 30 days stale". Otherwise one boot silently retires the whole registry.
    const home = realHome('no-history')
    const disabled = realHome('no-history-disabled')
    writeVaultSettings(disabled, false) // the shape that WOULD be retired if it looked expired
    writeFileSync(join(home, 'vaults.json'), JSON.stringify([disabled]))
    expect(existsSync(vaultsSeenFile(home))).toBe(false)

    registerVaultRoot(realHome('no-history-trigger'), home)
    expect(readVaultPaths(home)).toContain(disabled)
    // Baselined, so it now has a real TTL clock instead of being re-judged from nothing forever.
    expect(Number.isNaN(Date.parse(readVaultsSeen(home)![disabled]))).toBe(
        false,
    )
})

test('registerVaultRoot keeps every entry when the sidecar is CORRUPT', () => {
    const home = realHome('corrupt-seen')
    const disabled = realHome('corrupt-seen-vault')
    writeVaultSettings(disabled, false)
    writeFileSync(join(home, 'vaults.json'), JSON.stringify([disabled]))
    writeFileSync(vaultsSeenFile(home), '{{{not json')

    expect(() =>
        registerVaultRoot(realHome('corrupt-seen-trigger'), home),
    ).not.toThrow()
    expect(readVaultPaths(home)).toContain(disabled)
    expect(readVaultsSeen(home)![disabled]).toBeDefined() // rebuilt from scratch, baselined
})

test('registerVaultRoot still registers when the sidecar is UNWRITABLE', () => {
    // The sidecar is advisory; the registry is not. A sidecar we cannot write must cost us a TTL
    // clock, never the registration itself.
    const home = realHome('unwritable-seen')
    const vault = realHome('unwritable-seen-vault')
    mkdirSync(vaultsSeenFile(home), { recursive: true }) // a DIRECTORY where the file goes → EISDIR
    expect(() => registerVaultRoot(vault, home)).not.toThrow()
    expect(readVaultPaths(home)).toContain(vault)
    expect(readVaultsSeen(home)).toBeNull() // unreadable → "no history", the safe reading
})

test('registerVaultRoot keeps an entry seen well within the TTL', () => {
    const home = realHome('ttl-keep')
    const other = realHome('ttl-keep-other')
    writeFileSync(join(home, 'vaults.json'), JSON.stringify([other]))
    seedSeen(home, { [other]: daysAgo(5) })
    registerVaultRoot(realHome('ttl-keep-trigger'), home)
    expect(readVaultPaths(home)).toContain(other)
})

test('registerVaultRoot retires (and LOGS) an entry past the TTL', () => {
    const home = realHome('ttl-prune')
    const stale = realHome('ttl-prune-stale')
    writeFileSync(join(home, 'vaults.json'), JSON.stringify([stale]))
    seedSeen(home, { [stale]: daysAgo(40) })
    // bun:test's spyOn(console, "log") doesn't intercept calls made from other modules in this Bun
    // version (verified: it silently records zero calls) — patch console.log manually instead.
    const logs: unknown[][] = []
    const origLog = console.log
    console.log = (...args: unknown[]) => {
        logs.push(args)
    }
    try {
        registerVaultRoot(realHome('ttl-prune-trigger'), home)
    } finally {
        console.log = origLog
    }
    expect(readVaultPaths(home)).not.toContain(stale)
    expect(readVaultsSeen(home)![stale]).toBeUndefined() // sidecar pruned with the registry
    expect(logs.length).toBeGreaterThan(0)
    expect(logs.some(args => String(args[0]).includes(stale))).toBe(true)
})

test('registerVaultRoot treats a vault MISSING from a populated sidecar as never-seen', () => {
    // The sidecar has real history (so we are not in the fresh/wiped case), just nothing for this
    // vault. With its daemon cleanly off, that is the one combination that retires.
    const home = realHome('ttl-unstamped')
    const disabled = realHome('ttl-unstamped-disabled')
    const known = realHome('ttl-unstamped-known')
    writeVaultSettings(disabled, false)
    writeFileSync(join(home, 'vaults.json'), JSON.stringify([disabled, known]))
    seedSeen(home, { [known]: daysAgo(1) })
    const origLog = console.log
    console.log = () => {}
    try {
        registerVaultRoot(realHome('ttl-unstamped-trigger'), home)
    } finally {
        console.log = origLog
    }
    expect(readVaultPaths(home)).not.toContain(disabled)
    expect(readVaultPaths(home)).toContain(known)
})

// ── Retirement is conservative: an opt-in outranks the clock ───────────────────────────────────
//
// The TTL is a HEURISTIC about disuse; `daemon.enabled: true` is a POSITIVE statement of use. A
// vault firing crons hourly that the user simply hasn't OPENED in 30 days must never be dropped on
// another vault's core boot — every one of its crons would stop forever.

/** Write a `.settings` file into `vault` with the given `daemon.enabled` value. */
function writeVaultSettings(vault: string, enabled: boolean): void {
    writeFileSync(join(vault, '.settings'), `daemon:\n  enabled: ${enabled}\n`)
}

test('registerVaultRoot NEVER retires a daemon-enabled vault, however long since it was opened', () => {
    const home = realHome('ttl-enabled')
    const enabled = realHome('ttl-enabled-vault')
    writeVaultSettings(enabled, true)
    const old = daysAgo(40)
    writeFileSync(join(home, 'vaults.json'), JSON.stringify([enabled]))
    seedSeen(home, { [enabled]: old })
    registerVaultRoot(realHome('ttl-enabled-trigger'), home)
    expect(readVaultPaths(home)).toContain(enabled)
    // Its stamp is left alone — refreshing "last seen" is the DAEMON's job (it is the process that
    // actually serves the brain), not a side effect of another vault's boot.
    expect(readVaultsSeen(home)![enabled]).toBe(old)
})

test('registerVaultRoot NEVER retires a daemon-enabled vault that has NO stamp at all', () => {
    const home = realHome('ttl-enabled-unstamped')
    const enabled = realHome('ttl-enabled-unstamped-vault')
    const known = realHome('ttl-enabled-unstamped-known')
    writeVaultSettings(enabled, true)
    writeFileSync(join(home, 'vaults.json'), JSON.stringify([enabled, known]))
    seedSeen(home, { [known]: daysAgo(1) }) // populated sidecar, but nothing for `enabled`
    registerVaultRoot(realHome('ttl-enabled-unstamped-trigger'), home)
    expect(readVaultPaths(home)).toContain(enabled)
})

test('registerVaultRoot still retires an EXPIRED vault whose daemon is disabled', () => {
    const home = realHome('ttl-disabled')
    const disabled = realHome('ttl-disabled-vault')
    writeVaultSettings(disabled, false)
    writeFileSync(join(home, 'vaults.json'), JSON.stringify([disabled]))
    seedSeen(home, { [disabled]: daysAgo(40) })
    registerVaultRoot(realHome('ttl-disabled-trigger'), home)
    expect(readVaultPaths(home)).not.toContain(disabled)
})

test('registerVaultRoot does not retire an expired vault whose .settings is unreadable (unknown ≠ idle)', () => {
    const home = realHome('ttl-corrupt')
    const corrupt = realHome('ttl-corrupt-vault')
    // Malformed YAML: we cannot tell whether the daemon is on, so we must not delete the pointer.
    writeFileSync(
        join(corrupt, '.settings'),
        'daemon:\n  enabled: [unclosed\n\t\tbad: :\n',
    )
    writeFileSync(join(home, 'vaults.json'), JSON.stringify([corrupt]))
    seedSeen(home, { [corrupt]: daysAgo(40) })
    registerVaultRoot(realHome('ttl-corrupt-trigger'), home)
    expect(readVaultPaths(home)).toContain(corrupt)
})

test('registerVaultRoot does not retire an expired vault whose stamp is UNPARSEABLE (unknown age ≠ old)', () => {
    const home = realHome('ttl-badstamp')
    const vault = realHome('ttl-badstamp-vault')
    writeVaultSettings(vault, false)
    writeFileSync(join(home, 'vaults.json'), JSON.stringify([vault]))
    seedSeen(home, { [vault]: 'yesterday-ish' })
    registerVaultRoot(realHome('ttl-badstamp-trigger'), home)
    expect(readVaultPaths(home)).toContain(vault)
})

test('daemonOptIn: a link that leads to nothing is unknown', () => {
    const vault = realHome('optin-dead')
    symlinkSync('gone/rules', join(vault, '.settings'))
    expect(daemonOptIn(vault)).toBe('unknown')
})

test('daemonOptIn: enabled / disabled / absent / unreadable', () => {
    const on = realHome('optin-on')
    writeVaultSettings(on, true)
    expect(daemonOptIn(on)).toBe('enabled')

    const off = realHome('optin-off')
    writeVaultSettings(off, false)
    expect(daemonOptIn(off)).toBe('disabled')

    const bare = realHome('optin-bare')
    writeFileSync(join(bare, '.settings'), 'appearance:\n  theme: nord\n')
    expect(daemonOptIn(bare)).toBe('disabled') // parsed cleanly, no opt-in → schema default (false)

    const none = realHome('optin-none') // no .settings at all → never configured
    expect(daemonOptIn(none)).toBe('disabled')

    const broken = realHome('optin-broken')
    writeFileSync(
        join(broken, '.settings'),
        'daemon:\n  enabled: [unclosed\n\t\tbad: :\n',
    )
    expect(daemonOptIn(broken)).toBe('unknown')
})

test("a retirement is written to the daemon's OWN log, not just stdout", () => {
    const home = realHome('ttl-logfile')
    const stale = realHome('ttl-logfile-stale')
    writeVaultSettings(stale, false)
    writeFileSync(join(home, 'vaults.json'), JSON.stringify([stale]))
    seedSeen(home, { [stale]: daysAgo(40) })
    const origLog = console.log
    console.log = () => {} // stdout is invisible in the bundled app — that's the whole point
    try {
        registerVaultRoot(realHome('ttl-logfile-trigger'), home)
    } finally {
        console.log = origLog
    }
    const logFile = vaultRegistryLogFile(home)
    expect(existsSync(logFile)).toBe(true)
    expect(readFileSync(logFile, 'utf8')).toContain(stale)
})

test("a vanished vault's removal is logged too (never a silent drop)", () => {
    const home = realHome('gone')
    const gone = join(home, 'never-existed-vault')
    writeFileSync(join(home, 'vaults.json'), JSON.stringify([gone]))
    seedSeen(home, { [gone]: daysAgo(40) })
    const origLog = console.log
    console.log = () => {}
    try {
        registerVaultRoot(realHome('gone-trigger'), home)
    } finally {
        console.log = origLog
    }
    expect(readVaultPaths(home)).not.toContain(gone)
    expect(readFileSync(vaultRegistryLogFile(home), 'utf8')).toContain(gone)
})

test('registering the same vault again refreshes its sidecar stamp', () => {
    const home = realHome('refresh')
    const vault = realHome('refresh-vault')
    writeFileSync(join(home, 'vaults.json'), JSON.stringify([vault]))
    const stale = daysAgo(20)
    seedSeen(home, { [vault]: stale })
    registerVaultRoot(vault, home)
    const stamp = readVaultsSeen(home)![vault]
    expect(stamp).not.toBe(stale)
    expect(Date.parse(stamp)).toBeGreaterThan(Date.parse(stale))
})

// ── The two fast rules in front of the TTL: deleted roots, and roots that were never vaults ────
//
// The TTL is a 30-day heuristic about disuse. Two kinds of entry are certain rather than probable —
// a DELETED directory (nothing to serve, this month or next) and a root that was never a user's
// vault at all (agent scratch, test sandbox) — and making those wait a month costs a cron-tick walk
// over junk plus a vaults.json a human cannot read.
//
// Both rules are biased the same way the TTL is: they fire ONLY on a certainty. The registry is the
// daemon's only pointer at a vault, so a wrong drop stops that vault's crons forever while its data
// sits untouched on disk — which is why "I could not stat it" must never be read as "it is gone".

/** A symlink cycle at `<dir>/loop-a` — stat'ing it fails with ELOOP, i.e. a real, reproducible
 *  "I could not perform this read" that is NOT a plain missing path. Stands in for the production
 *  cases (EACCES behind a locked parent, EIO on a wedged network mount) that cannot be staged
 *  portably in a unit test. */
function makeUnstatablePath(dir: string): string {
    const a = join(dir, 'loop-a')
    symlinkSync('loop-b', a)
    symlinkSync('loop-a', join(dir, 'loop-b'))
    return a
}

test("vaultRootPresence: present / missing / unknown — a failed stat is NEVER 'missing'", () => {
    const dir = realHome('presence')
    expect(vaultRootPresence(dir)).toBe('present')
    expect(vaultRootPresence(join(dir, 'no-such-vault'))).toBe('missing')
    // The distinction the whole prune rests on: `existsSync` reports this one as false (= would be
    // pruned); a three-valued check reports "unknown" (= kept, left to the TTL).
    expect(vaultRootPresence(makeUnstatablePath(dir))).toBe('unknown')
    // A vault on an unplugged external drive is ENOENT too, and indistinguishable from a deleted one.
    // Attaching the drive again must find its crons still registered, so removable mounts never prune.
    expect(vaultRootPresence('/Volumes/NoSuchDrive-9f2a/vault')).toBe('unknown')
    expect(vaultRootPresence('/mnt/nfs-not-mounted-9f2a/vault')).toBe('unknown')
})

test('registerVaultRoot prunes a DELETED vault at once, but keeps one it merely failed to stat', () => {
    const home = realHome('presence-prune')
    const alive = realHome('presence-prune-alive')
    const deleted = realHome('presence-prune-deleted')
    const unstatable = makeUnstatablePath(realHome('presence-prune-loop'))
    rmSync(deleted, { recursive: true, force: true }) // the user deleted this vault
    writeFileSync(
        join(home, 'vaults.json'),
        JSON.stringify([alive, deleted, unstatable]),
    )
    // Recent stamps all round, so the TTL cannot be what removes anything here.
    seedSeen(home, {
        [alive]: daysAgo(1),
        [deleted]: daysAgo(1),
        [unstatable]: daysAgo(1),
    })

    const origLog = console.log
    console.log = () => {}
    try {
        registerVaultRoot(realHome('presence-prune-trigger'), home)
    } finally {
        console.log = origLog
    }
    expect(readVaultPaths(home)).not.toContain(deleted)
    expect(readVaultPaths(home)).toContain(alive)
    expect(readVaultPaths(home)).toContain(unstatable) // unknown ≠ gone
    expect(readFileSync(vaultRegistryLogFile(home), 'utf8')).toContain(deleted)
})

test('isEphemeralVaultRoot: OS temp + .claude/jobs scratch are throwaway; real paths are not', () => {
    expect(isEphemeralVaultRoot(join(tmpdir(), 'vault-abc'))).toBe(true)
    expect(isEphemeralVaultRoot('/private/tmp/vault-abc')).toBe(true)
    expect(
        isEphemeralVaultRoot('/Users/u/.claude/jobs/fe1a462d/tmp/verify-vault'),
    ).toBe(true)
    expect(isEphemeralVaultRoot('/Users/u/.claude/jobs')).toBe(true)
    // `.claude` alone must NOT be the rule: a git worktree under `.claude/worktrees` is a real
    // checkout a user can legitimately open — and this repo itself lives in one.
    expect(
        isEphemeralVaultRoot('/Users/u/dev/bismuth/.claude/worktrees/wt/vault'),
    ).toBe(false)
    expect(
        isEphemeralVaultRoot('/Users/u/Documents/library of alexandria'),
    ).toBe(false)
    expect(isEphemeralVaultRoot('/Users/u/jobs/.claude')).toBe(false) // pair, not two loose segments
})

test('registerVaultRoot refuses ephemeral roots (temp dir, agent scratch) but registers a real one', () => {
    const home = realHome('ephemeral-refuse')
    const tempVault = tempDir('vaultRoot-')
    created.push(tempVault)
    registerVaultRoot(tempVault, home)
    expect(existsSync(join(home, 'vaults.json'))).toBe(false) // not even created for a temp vault

    // The exact shape that leaked into the user's machine registry: a throwaway vault a core booted
    // against once, inside a Claude Code job's scratch tree. It EXISTS on disk, so only the ephemeral
    // rule (not the deleted-directory rule) can be what declines it.
    const scratch = join(
        realHome('ephemeral-refuse-jobs'),
        '.claude',
        'jobs',
        'fe1a462d',
        'tmp',
        'verify-vault',
    )
    mkdirSync(scratch, { recursive: true })
    registerVaultRoot(scratch, home)
    expect(existsSync(join(home, 'vaults.json'))).toBe(false)

    // A normal, persistent vault root under the user's home registers exactly as before.
    const normal = realHome('ephemeral-refuse-normal')
    registerVaultRoot(normal, home)
    expect(readVaultPaths(home)).toEqual([normal])
})

test('registerVaultRoot prunes an agent-scratch stray an earlier build already persisted (and logs it)', () => {
    // The reported defect: ~/.bismuth/daemon/vaults.json carrying
    // "/Users/…/.claude/jobs/<id>/tmp/verify-vault" forever, walked on every cron tick, because the
    // only garbage collector was a 30-day TTL that its recent stamp kept resetting.
    const home = realHome('ephemeral-prune')
    const stray = join(
        realHome('ephemeral-prune-jobs'),
        '.claude',
        'jobs',
        'fe1a462d',
        'tmp',
        'verify-vault',
    )
    mkdirSync(stray, { recursive: true })
    const real = realHome('ephemeral-prune-real')
    writeFileSync(join(home, 'vaults.json'), JSON.stringify([stray, real]))
    seedSeen(home, { [stray]: daysAgo(1), [real]: daysAgo(1) }) // fresh: the TTL would keep both

    const origLog = console.log
    console.log = () => {}
    try {
        registerVaultRoot(real, home)
    } finally {
        console.log = origLog
    }
    expect(readVaultPaths(home)).toEqual([real])
    expect(readVaultsSeen(home)![stray]).toBeUndefined() // sidecar pruned with the registry
    expect(readFileSync(vaultRegistryLogFile(home), 'utf8')).toContain(stray)
})

test("pruning never changes vaults.json's element shape — still a plain array of strings", () => {
    // The contract regression guard for the new rules: the installed daemon binary parses these
    // elements as plain path STRINGS, so a prune pass must rewrite the survivors in exactly that
    // shape. Anything else is a silent machine-wide kill switch for an older binary.
    const home = realHome('prune-shape')
    const alive = realHome('prune-shape-alive')
    const deleted = realHome('prune-shape-deleted')
    const stray = join(
        realHome('prune-shape-jobs'),
        '.claude',
        'jobs',
        'abc',
        'tmp',
        'v',
    )
    mkdirSync(stray, { recursive: true })
    rmSync(deleted, { recursive: true, force: true })
    writeFileSync(
        join(home, 'vaults.json'),
        JSON.stringify([alive, deleted, stray]),
    )

    const origLog = console.log
    console.log = () => {}
    try {
        registerVaultRoot(realHome('prune-shape-trigger'), home)
    } finally {
        console.log = origLog
    }
    const written = JSON.parse(
        readFileSync(join(home, 'vaults.json'), 'utf8'),
    ) as unknown[]
    expect(Array.isArray(written)).toBe(true)
    for (const entry of written) expect(typeof entry).toBe('string')
    expect(readFileSync(join(home, 'vaults.json'), 'utf8')).not.toContain(
        'lastSeenISO',
    )
    // The exact filter an old installed binary applies still yields the surviving vault.
    expect(written.filter((r): r is string => typeof r === 'string')).toContain(
        alive,
    )
})

// ── readDaemonSessionIds: the daemon-session membership test ────────────────────────────────
//
// The READ half of the shared contract written by daemon/src/daemon/sessionIds.ts. It answers
// "did the daemon mint this session?" for EVERY session the daemon ever minted — the property the
// prior, refuted mechanism lacked (it compared against `<vault>/.daemon/session-id`, a moving
// pointer that names only the latest run, so every earlier cron session looked like a user chat).

/** A temp vault whose `.daemon/session-ids` holds `body`. */
function makeVaultWithSessionIds(body: string | null): string {
    const vault = tempDir('bismuth-sessids-')
    created.push(vault)
    mkdirSync(join(vault, '.daemon'), { recursive: true })
    if (body !== null)
        writeFileSync(join(vault, '.daemon', 'session-ids'), body)
    return vault
}

test("readDaemonSessionIds returns every recorded id — not just the latest (the refuted mechanism's bug)", () => {
    const vault = makeVaultWithSessionIds('s1\ns2\ns3\n')
    const ids = readDaemonSessionIds(vault)
    // A pointer-based check would have recognized only s3.
    expect(ids.has('s1')).toBe(true)
    expect(ids.has('s2')).toBe(true)
    expect(ids.has('s3')).toBe(true)
    expect(ids.size).toBe(3)
})

test('readDaemonSessionIds: a session the daemon never minted is NOT a member', () => {
    const vault = makeVaultWithSessionIds('s1\ns2\n')
    expect(readDaemonSessionIds(vault).has('a-chat-the-user-started')).toBe(
        false,
    )
})

test('readDaemonSessionIds ignores the session-id POINTER — only the durable set counts', () => {
    const vault = makeVaultWithSessionIds('s1\n')
    // The pointer names a different (newer) session; it is not the set's business.
    writeFileSync(join(vault, '.daemon', 'session-id'), 's-latest')
    const ids = readDaemonSessionIds(vault)
    expect(ids.has('s1')).toBe(true)
    expect(ids.has('s-latest')).toBe(false)
})

test('readDaemonSessionIds tolerates blank lines / whitespace / duplicates', () => {
    const vault = makeVaultWithSessionIds('\n s1 \n\ns2\ns1\n\n')
    expect([...readDaemonSessionIds(vault)].sort()).toEqual(['s1', 's2'])
})

test('readDaemonSessionIds never throws: no file, no .daemon, no vault → empty set', () => {
    expect(readDaemonSessionIds(makeVaultWithSessionIds(null)).size).toBe(0)
    const bare = tempDir('bismuth-sessids-bare-')
    created.push(bare)
    expect(readDaemonSessionIds(bare).size).toBe(0)
    expect(readDaemonSessionIds(join(bare, 'does-not-exist')).size).toBe(0)
})

test("readDaemonSessionIds: empty file → empty set (never a set containing '')", () => {
    expect(readDaemonSessionIds(makeVaultWithSessionIds('')).size).toBe(0)
    expect(readDaemonSessionIds(makeVaultWithSessionIds('\n\n')).size).toBe(0)
})

test('vaultSessionIdsFile points at <vault>/.daemon/session-ids', () => {
    expect(vaultSessionIdsFile('/v')).toBe(join('/v', '.daemon', 'session-ids'))
})

test("parseSessionIds matches the daemon writer's format (order preserved, deduped)", () => {
    expect(parseSessionIds('a\nb\na\n')).toEqual(['a', 'b'])
    expect(parseSessionIds('')).toEqual([])
})

// ── dev vaults never reach the machine registry ───────────────────────────────────────────────

test('isDevVaultRoot matches a .dev-vault* path segment and nothing lookalike', () => {
    expect(isDevVaultRoot('/x/bismuth/.dev-vault/vault')).toBe(true)
    expect(isDevVaultRoot('/x/wt/.dev-vault-alex/vault')).toBe(true)
    expect(isDevVaultRoot('/Users/a/Documents/library of alexandria')).toBe(
        false,
    )
    expect(isDevVaultRoot('/x/dev-vault/v')).toBe(false)
    expect(isDevVaultRoot('/x/.dev/vault')).toBe(false)
    expect(isEphemeralVaultRoot('/x/bismuth/.dev-vault/vault')).toBe(true)
})

test('registerVaultRoot declines a dev vault and prunes an existing one with a log line', () => {
    const home = realHome('devvault')
    const base = realHome('devvault-repo')
    const dev = join(base, '.dev-vault', 'vault')
    const real = join(base, 'real')
    mkdirSync(dev, { recursive: true })
    mkdirSync(real, { recursive: true })
    registerVaultRoot(dev, home)
    expect(existsSync(join(home, 'vaults.json'))).toBe(false)
    writeFileSync(join(home, 'vaults.json'), JSON.stringify([dev, real]))
    registerVaultRoot(real, home)
    expect(readVaultPaths(home)).toEqual([real])
    expect(readFileSync(vaultRegistryLogFile(home), 'utf-8')).toContain(dev)
})
