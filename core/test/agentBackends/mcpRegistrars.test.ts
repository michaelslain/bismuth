import { tempDir } from '../helpers'
// core/test/agentBackends/mcpRegistrars.test.ts
// Unit-tests core/src/agentBackends/mcpRegistrars.ts: the pure JSON/YAML merge helpers directly
// (plain strings, no fs at all), plus every registrar end-to-end through a REAL-fs-backed
// RegistrarIO whose `homedir()` points at a fresh mkdtemp dir per test — so `readFile`/`writeFile`
// are the actual disk implementations (exercising mkdirSync/JSON.stringify/etc. for real) while
// never touching the user's actual ~/.codex, ~/.cline, ~/.openclaw, ~/.gemini, ~/.qwen,
// ~/.copilot, ~/.config/amp, ~/.factory, ~/.config/crush, or ~/.config/goose. `which`/`run` are
// always fully faked — no test spawns a real agent CLI.
import { test, expect, beforeEach, afterEach } from 'bun:test'
import { rmSync, existsSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parse as parseYaml } from 'yaml'
import {
    createCodexRegistrar,
    createClineRegistrar,
    createOpenClawRegistrar,
    createGeminiRegistrar,
    createQwenRegistrar,
    createCopilotRegistrar,
    createAmpRegistrar,
    createDroidRegistrar,
    createCrushRegistrar,
    createGooseRegistrar,
    ensureClineMcp,
    MCP_REGISTRARS,
    defaultRegistrarIO,
    patchJsonMcpServerEnv,
    removeJsonMcpServer,
    upsertJsonMcpServer,
    upsertYamlExtension,
    removeYamlExtension,
    type RegistrarIO,
    type BismuthMcpSpec,
    type McpRegistrar,
} from '../../src/agentBackends/mcpRegistrars'

// ------------------------------------------------------------------------------------------------
// Group 1: pure JSON helpers — plain strings in, plain strings out, no fs/subprocess involved.
// ------------------------------------------------------------------------------------------------

test("patchJsonMcpServerEnv sets only the target entry's env, preserving unrelated keys + other servers", () => {
    const before = JSON.stringify(
        {
            someUnrelatedTopLevelKey: { nested: true },
            mcpServers: {
                other: { command: 'npx', args: ['-y', 'other-mcp'] },
                bismuth: {
                    command: '/old/bismuth-mcp',
                    args: [],
                    disabled: false,
                },
            },
        },
        null,
        2,
    )
    const { text } = patchJsonMcpServerEnv(before, ['mcpServers'], 'bismuth', {
        BISMUTH_CLI: '/x',
    })
    expect(text).not.toBeNull()
    const parsed = JSON.parse(text!)
    expect(parsed.someUnrelatedTopLevelKey).toEqual({ nested: true })
    expect(parsed.mcpServers.other).toEqual({
        command: 'npx',
        args: ['-y', 'other-mcp'],
    })
    expect(parsed.mcpServers.bismuth).toEqual({
        command: '/old/bismuth-mcp',
        args: [],
        disabled: false,
        env: { BISMUTH_CLI: '/x' },
    })
})

test("patchJsonMcpServerEnv is a no-op signal (null text) when the target entry doesn't exist yet or JSON is unparseable", () => {
    expect(
        patchJsonMcpServerEnv(
            JSON.stringify({ mcpServers: {} }),
            ['mcpServers'],
            'bismuth',
            {},
        ).text,
    ).toBeNull()
    expect(
        patchJsonMcpServerEnv('{not valid json', ['mcpServers'], 'bismuth', {})
            .text,
    ).toBeNull()
})

test('removeJsonMcpServer removes only OUR entry, leaving a foreign one + unrelated keys untouched', () => {
    const isOurs = (e: unknown) =>
        (e as any)?.command === '/home/.bismuth/bin/bismuth-mcp'
    const before = JSON.stringify({
        unrelated: 1,
        mcpServers: {
            other: { command: 'npx' },
            bismuth: { command: '/home/.bismuth/bin/bismuth-mcp' },
        },
    })
    const ours = removeJsonMcpServer(before, ['mcpServers'], 'bismuth', isOurs)
    expect(ours.removed).toBe(true)
    const parsedOurs = JSON.parse(ours.text!)
    expect(parsedOurs.mcpServers.bismuth).toBeUndefined()
    expect(parsedOurs.mcpServers.other).toEqual({ command: 'npx' })
    expect(parsedOurs.unrelated).toBe(1)

    const foreignBefore = JSON.stringify({
        mcpServers: { bismuth: { command: '/some/other/tool' } },
    })
    const foreign = removeJsonMcpServer(
        foreignBefore,
        ['mcpServers'],
        'bismuth',
        isOurs,
    )
    expect(foreign.removed).toBe(false)
    expect(foreign.text).toBe(foreignBefore)
})

test('upsertJsonMcpServer creates a fresh entry (and container) when absent, preserving unrelated keys', () => {
    const before = JSON.stringify({
        unrelated: { a: 1 },
        mcp: { other: { command: 'npx' } },
    })
    const isOurs = (e: unknown) =>
        (e as any)?.command?.startsWith?.('/home/.bismuth')
    const result = upsertJsonMcpServer(
        before,
        ['mcp'],
        'bismuth',
        {
            type: 'stdio',
            command: '/home/.bismuth/bin/bismuth-mcp',
            args: [],
            env: {},
        },
        isOurs,
    )
    const parsed = JSON.parse(result.text!)
    expect(parsed.unrelated).toEqual({ a: 1 })
    expect(parsed.mcp.other).toEqual({ command: 'npx' })
    expect(parsed.mcp.bismuth.command).toBe('/home/.bismuth/bin/bismuth-mcp')
})

test('upsertJsonMcpServer refuses to clobber a foreign entry', () => {
    const isOurs = (e: unknown) =>
        (e as any)?.command?.startsWith?.('/home/.bismuth')
    const before = JSON.stringify({
        mcp: { bismuth: { command: '/somewhere/else' } },
    })
    const result = upsertJsonMcpServer(
        before,
        ['mcp'],
        'bismuth',
        { command: '/home/.bismuth/bin/bismuth-mcp' },
        isOurs,
    )
    expect(result.text).toBeNull()
    expect(result.warning).toMatch(/wasn't created by Bismuth/)
})

// ------------------------------------------------------------------------------------------------
// Group 2: pure YAML helpers (Goose's `extensions:` map, keyed by extension name).
// ------------------------------------------------------------------------------------------------

const gooseIsOurs = (e: unknown) => {
    const c = (e as any)?.cmd ?? (e as any)?.transport?.command
    return !!c?.startsWith?.('/home/.bismuth')
}

const OUR_ENTRY = {
    name: 'bismuth',
    type: 'stdio',
    enabled: true,
    cmd: '/home/.bismuth/bin/bismuth-mcp',
    args: [],
}

/** A list item as earlier Bismuth versions wrote it. */
const OUR_ITEM =
    '  - name: bismuth\n    enabled: true\n    transport:\n      type: stdio\n      command: /home/.bismuth/bin/bismuth-mcp\n'

const extensionsOf = (text: string | null) => parseYaml(text ?? '').extensions

test('upsertYamlExtension adds a key to the extensions map, preserving comments and other entries', () => {
    const before =
        'GOOSE_MODEL: claude\n# a comment worth keeping\nextensions:\n  developer:\n    type: builtin\n    name: developer\n    enabled: true\n'
    const result = upsertYamlExtension(before, 'bismuth', OUR_ENTRY, gooseIsOurs)
    expect(result.text).toContain('# a comment worth keeping')
    expect(result.text).toContain('GOOSE_MODEL: claude')
    expect(result.text).not.toContain('? ')
    expect(extensionsOf(result.text)).toEqual({
        developer: { type: 'builtin', name: 'developer', enabled: true },
        bismuth: OUR_ENTRY,
    })
    const again = upsertYamlExtension(result.text, 'bismuth', OUR_ENTRY, gooseIsOurs)
    expect(again.text).toBe(result.text)
})

test('upsertYamlExtension creates the extensions map when absent, empty or a missing file', () => {
    for (const before of [null, 'extensions:\n', 'extensions: {}\n', 'extensions: []\n']) {
        const result = upsertYamlExtension(before, 'bismuth', OUR_ENTRY, gooseIsOurs)
        expect(extensionsOf(result.text)).toEqual({ bismuth: OUR_ENTRY })
        expect(result.text).toContain('extensions:\n  bismuth:')
    }
})

test('upsertYamlExtension refuses to clobber a foreign extension entry', () => {
    const before = 'extensions:\n  bismuth:\n    type: stdio\n    cmd: /somewhere/else\n'
    const result = upsertYamlExtension(before, 'bismuth', OUR_ENTRY, gooseIsOurs)
    expect(result.text).toBeNull()
    expect(result.warning).toMatch(/wasn't created by Bismuth/)
})

test('upsertYamlExtension turns a list holding only our entry into the map goose reads', () => {
    const result = upsertYamlExtension(`extensions:\n${OUR_ITEM}`, 'bismuth', OUR_ENTRY, gooseIsOurs)
    expect(extensionsOf(result.text)).toEqual({ bismuth: OUR_ENTRY })
})

test('upsertYamlExtension leaves a list with someone else\'s entries, and a scalar, untouched', () => {
    for (const before of [`extensions:\n  - name: other\n${OUR_ITEM}`, 'extensions: nope\n']) {
        const result = upsertYamlExtension(before, 'bismuth', OUR_ENTRY, gooseIsOurs)
        expect(result.text).toBeNull()
        expect(result.warning).toMatch(/skipped/)
    }
})

test('upsertYamlExtension removes the mapping-as-key entry an earlier version wrote into a map', () => {
    const before =
        'extensions:\n  developer:\n    enabled: true\n  ? name: bismuth\n    transport:\n      command: /home/.bismuth/bin/bismuth-mcp\n'
    const result = upsertYamlExtension(before, 'bismuth', OUR_ENTRY, gooseIsOurs)
    expect(result.text).not.toContain('? ')
    expect(Object.keys(extensionsOf(result.text))).toEqual(['developer', 'bismuth'])
    const removed = removeYamlExtension(before, 'bismuth', gooseIsOurs)
    expect(removed.removed).toBe(true)
    expect(extensionsOf(removed.text)).toEqual({ developer: { enabled: true } })
})

test('removeYamlExtension removes only OUR entry, leaving a foreign one + siblings untouched', () => {
    const before =
        'extensions:\n  other:\n    cmd: npx\n  bismuth:\n    cmd: /home/.bismuth/bin/bismuth-mcp\n'
    const ours = removeYamlExtension(before, 'bismuth', gooseIsOurs)
    expect(ours.removed).toBe(true)
    expect(extensionsOf(ours.text)).toEqual({ other: { cmd: 'npx' } })

    const foreignBefore = 'extensions:\n  bismuth:\n    cmd: /somewhere/else\n'
    const foreign = removeYamlExtension(foreignBefore, 'bismuth', gooseIsOurs)
    expect(foreign.removed).toBe(false)
    expect(foreign.text).toBe(foreignBefore)
})

test('removeYamlExtension takes our item out of a list and keeps the rest', () => {
    const result = removeYamlExtension(`extensions:\n  - name: other\n${OUR_ITEM}`, 'bismuth', gooseIsOurs)
    expect(extensionsOf(result.text)).toEqual([{ name: 'other' }])
    const only = removeYamlExtension(`GOOSE_MODEL: x\nextensions:\n${OUR_ITEM}`, 'bismuth', gooseIsOurs)
    expect(parseYaml(only.text!)).toEqual({ GOOSE_MODEL: 'x' })
})

// ------------------------------------------------------------------------------------------------
// Group 3: registrars end-to-end, through a real-fs RegistrarIO rooted at a mkdtemp "home".
// ------------------------------------------------------------------------------------------------

let home: string
/** What BISMUTH_HOME names, when a test moves the machine folder out of `home`. */
let machine: string | undefined
let runCalls: Array<{ bin: string; args: string[] }>

beforeEach(() => {
    machine = undefined
    home = tempDir('bismuth-mcpreg-home-')
    runCalls = []
})
afterEach(() => {
    rmSync(home, { recursive: true, force: true })
})

function specFor(h: string): BismuthMcpSpec {
    return {
        mcpBin: join(h, '.bismuth', 'bin', 'bismuth-mcp'),
        docsDir: join(h, '.bismuth', 'docs'),
        cliBin: join(h, '.bismuth', 'bin', 'bismuth'),
    }
}

/** A real-fs IO (readFile/writeFile delegate to defaultRegistrarIO, so mkdirSync/JSON writes are
 *  exercised for real) rooted at `home`, with `which`/`run` fully faked and recorded. */
function makeIO(
    opts: {
        which?: (bin: string) => string | null
        run?: RegistrarIO['run']
    } = {},
): RegistrarIO {
    return {
        which: opts.which ?? (bin => `/usr/local/bin/${bin}`),
        run:
            opts.run ??
            (async (bin, args) => {
                runCalls.push({ bin, args })
                return { code: 0, stdout: '', stderr: '' }
            }),
        readFile: defaultRegistrarIO.readFile,
        writeFile: defaultRegistrarIO.writeFile,
        homedir: () => home,
        bismuthHome: () => machine ?? join(home, '.bismuth'),
        now: () => '2026-01-01T00:00:00.000Z',
    }
}

// --- Missing binary → warning, never a throw (every registrar this build knows) ----------------

test('every registrar yields a warning (not a throw) when its binary is missing', async () => {
    for (const factory of [
        createCodexRegistrar,
        createClineRegistrar,
        createOpenClawRegistrar,
        createGeminiRegistrar,
        createQwenRegistrar,
        createCopilotRegistrar,
        createAmpRegistrar,
        createDroidRegistrar,
        createCrushRegistrar,
        createGooseRegistrar,
    ]) {
        const io = makeIO({ which: () => null })
        const registrar = factory(io)
        const result = await registrar.register(specFor(home))
        expect(result.ok).toBe(false)
        expect(result.warning).toBeTruthy()
        expect(registrar.detect()).toBeNull()
    }
})

test('MCP_REGISTRARS (the real, default-IO singleton list) includes every CLI this build knows', () => {
    const ids = MCP_REGISTRARS.map(r => r.id).sort()
    expect(ids).toEqual(
        [
            'amp',
            'cline',
            'codex',
            'copilot',
            'crush',
            'droid',
            'gemini',
            'goose',
            'openclaw',
            'qwen',
        ].sort(),
    )
})

// --- OpenClaw: verifies the specific "mcp.servers, NOT top-level mcpServers" nesting gotcha -----

test('OpenClaw writes under mcp.servers.bismuth, never top-level mcpServers', async () => {
    const io = makeIO()
    const registrar = createOpenClawRegistrar(io)
    const result = await registrar.register(specFor(home))
    expect(result.ok).toBe(true)
    // register() itself doesn't rewrite the file (the CLI's `mcp set` does that in real life) — but
    // isRegistered()'s file-reading path must agree on the nesting, so simulate what `openclaw mcp
    // set` would have persisted and assert isRegistered() reads it from the right place.
    const configPath = join(home, '.openclaw', 'openclaw.json')
    defaultRegistrarIO.writeFile(
        configPath,
        JSON.stringify({
            mcp: { servers: { bismuth: { command: specFor(home).mcpBin } } },
        }),
    )
    expect(await registrar.isRegistered()).toBe(true)
    const raw = JSON.parse(readFileSync(configPath, 'utf8'))
    expect(raw.mcp.servers.bismuth).toBeDefined()
    expect(raw.mcpServers).toBeUndefined()
})

// --- Foreign "bismuth" entry is never clobbered, across every JSON-precheck registrar -----------

const jsonForeignCases: Array<{
    make: (io: RegistrarIO) => McpRegistrar
    configRelPath: string[]
    keyPath: string[]
}> = [
    {
        make: createClineRegistrar,
        configRelPath: [
            '.cline',
            'data',
            'settings',
            'cline_mcp_settings.json',
        ],
        keyPath: ['mcpServers'],
    },
    {
        make: createOpenClawRegistrar,
        configRelPath: ['.openclaw', 'openclaw.json'],
        keyPath: ['mcp', 'servers'],
    },
    {
        make: createGeminiRegistrar,
        configRelPath: ['.gemini', 'settings.json'],
        keyPath: ['mcpServers'],
    },
    {
        make: createQwenRegistrar,
        configRelPath: ['.qwen', 'settings.json'],
        keyPath: ['mcpServers'],
    },
    {
        make: createCopilotRegistrar,
        configRelPath: ['.copilot', 'mcp-config.json'],
        keyPath: ['mcpServers'],
    },
    {
        make: createAmpRegistrar,
        configRelPath: ['.config', 'amp', 'settings.json'],
        keyPath: ['amp.mcpServers'],
    },
    {
        make: createDroidRegistrar,
        configRelPath: ['.factory', 'mcp.json'],
        keyPath: ['mcpServers'],
    },
]

for (const { make, configRelPath, keyPath } of jsonForeignCases) {
    test(`${make(makeIO()).label}: a foreign "bismuth" entry is never clobbered, and the CLI is never invoked`, async () => {
        const configPath = join(home, ...configRelPath)
        let obj: any = { unrelatedTopLevelKey: true }
        let cur = obj
        for (const k of keyPath) {
            cur[k] = {}
            cur = cur[k]
        }
        cur.bismuth = { command: '/some/foreign/tool' }
        const before = JSON.stringify(obj, null, 2)
        defaultRegistrarIO.writeFile(configPath, before)

        const io = makeIO()
        const registrar = make(io)
        const result = await registrar.register(specFor(home))
        expect(result.ok).toBe(false)
        expect(result.warning).toMatch(/didn't create/)
        expect(runCalls).toEqual([]) // never even tried to spawn the CLI
        expect(readFileSync(configPath, 'utf8')).toBe(before) // byte-for-byte untouched
    })
}

test('a bismuth entry under a .bismuth-dev sibling of the home is foreign — never taken over', async () => {
    const configPath = join(home, '.gemini', 'settings.json')
    const before = JSON.stringify(
        {
            mcpServers: {
                bismuth: {
                    command: join(home, '.bismuth-dev', 'bin', 'bismuth-mcp'),
                },
            },
        },
        null,
        2,
    )
    defaultRegistrarIO.writeFile(configPath, before)
    const result = await createGeminiRegistrar(makeIO()).register(specFor(home))
    expect(result.ok).toBe(false)
    expect(result.warning).toMatch(/didn't create/)
    expect(readFileSync(configPath, 'utf8')).toBe(before)
})

// --- Crush + Goose: file-only fallback (no `mcp add` subcommand exists for either) --------------

test('Crush: registers by writing mcp.bismuth directly (no CLI add subcommand exists), idempotently', async () => {
    const io = makeIO()
    const registrar = createCrushRegistrar(io)
    const spec = specFor(home)
    const r1 = await registrar.register(spec)
    expect(r1.ok).toBe(true)
    expect(runCalls).toEqual([]) // crush is never spawned — file-only
    const configPath = join(home, '.config', 'crush', 'crush.json')
    const afterFirst = readFileSync(configPath, 'utf8')
    expect(JSON.parse(afterFirst).mcp.bismuth).toEqual({
        type: 'stdio',
        command: spec.mcpBin,
        args: [],
        env: expect.any(Object),
    })

    const r2 = await registrar.register(spec)
    expect(r2.ok).toBe(true)
    expect(readFileSync(configPath, 'utf8')).toBe(afterFirst) // byte-identical second time = idempotent

    expect(await registrar.isRegistered()).toBe(true)
    await registrar.unregister()
    expect(await registrar.isRegistered()).toBe(false)
})

test('Crush: a foreign mcp.bismuth entry survives register() untouched', async () => {
    const configPath = join(home, '.config', 'crush', 'crush.json')
    const before = JSON.stringify({
        mcp: { bismuth: { command: '/foreign' }, other: { command: 'npx' } },
    })
    defaultRegistrarIO.writeFile(configPath, before)
    const registrar = createCrushRegistrar(makeIO())
    const result = await registrar.register(specFor(home))
    expect(result.ok).toBe(false)
    expect(readFileSync(configPath, 'utf8')).toBe(before)
})

test('Goose: registers by writing the extensions map directly (no non-interactive add exists), idempotently, preserving other keys', async () => {
    const configPath = join(home, '.config', 'goose', 'config.yaml')
    defaultRegistrarIO.writeFile(
        configPath,
        'provider: anthropic\nmodel: claude\nextensions:\n  other:\n    enabled: true\n',
    )
    const io = makeIO()
    const registrar = createGooseRegistrar(io)
    const spec = specFor(home)
    const r1 = await registrar.register(spec)
    expect(r1.ok).toBe(true)
    expect(runCalls).toEqual([]) // goose is never spawned — file-only
    const afterFirst = readFileSync(configPath, 'utf8')
    expect(afterFirst).toContain('provider: anthropic')
    expect(parseYaml(afterFirst).extensions.other).toEqual({ enabled: true })
    expect(parseYaml(afterFirst).extensions.bismuth).toMatchObject({
        name: 'bismuth',
        type: 'stdio',
        enabled: true,
        cmd: spec.mcpBin,
        args: [],
        envs: { BISMUTH_CLI: spec.cliBin },
    })

    const r2 = await registrar.register(spec)
    expect(r2.ok).toBe(true)
    expect(readFileSync(configPath, 'utf8')).toBe(afterFirst) // idempotent

    expect(await registrar.isRegistered()).toBe(true)
    await registrar.unregister()
    expect(await registrar.isRegistered()).toBe(false)
    expect(readFileSync(configPath, 'utf8')).toContain('other:') // sibling extension survives
})

test('Goose: a foreign bismuth extension entry survives register() untouched', async () => {
    const configPath = join(home, '.config', 'goose', 'config.yaml')
    const before =
        'extensions:\n  bismuth:\n    cmd: /foreign\n'
    defaultRegistrarIO.writeFile(configPath, before)
    const registrar = createGooseRegistrar(makeIO())
    const result = await registrar.register(specFor(home))
    expect(result.ok).toBe(false)
    expect(readFileSync(configPath, 'utf8')).toBe(before)
})

// --- Ownership by shape: a command written under an OLD home is still ours ----------------------

const OLD_HOME_MCP = '/Users/old/.bismuth/bin/bismuth-mcp'

test('Crush: an old-home bismuth-mcp command is ours (register replaces it, unregister removes it)', async () => {
    const configPath = join(home, '.config', 'crush', 'crush.json')
    const seed = () =>
        defaultRegistrarIO.writeFile(
            configPath,
            JSON.stringify({
                mcp: {
                    bismuth: { command: OLD_HOME_MCP },
                    other: { command: 'npx' },
                },
            }),
        )
    seed()
    const registrar = createCrushRegistrar(makeIO())
    const result = await registrar.register(specFor(home))
    expect(result.ok).toBe(true)
    const after = JSON.parse(readFileSync(configPath, 'utf8'))
    expect(after.mcp.bismuth.command).toBe(specFor(home).mcpBin)
    expect(after.mcp.other).toEqual({ command: 'npx' })

    seed()
    await registrar.unregister()
    const removed = JSON.parse(readFileSync(configPath, 'utf8'))
    expect(removed.mcp.bismuth).toBeUndefined()
    expect(removed.mcp.other).toEqual({ command: 'npx' })
})

test('Crush: /opt/other/bismuth-mcp stays foreign (a lookalike basename is not ours)', async () => {
    const configPath = join(home, '.config', 'crush', 'crush.json')
    const before = JSON.stringify({
        mcp: { bismuth: { command: '/opt/other/bismuth-mcp' } },
    })
    defaultRegistrarIO.writeFile(configPath, before)
    const registrar = createCrushRegistrar(makeIO())
    expect((await registrar.register(specFor(home))).ok).toBe(false)
    await registrar.unregister()
    expect(readFileSync(configPath, 'utf8')).toBe(before)
})

test('Goose: an old-home bismuth-mcp command is ours (register replaces it, unregister removes it, sibling survives)', async () => {
    const configPath = join(home, '.config', 'goose', 'config.yaml')
    const seed = () =>
        defaultRegistrarIO.writeFile(
            configPath,
            `extensions:\n  other:\n    enabled: true\n  bismuth:\n    type: stdio\n    cmd: ${OLD_HOME_MCP}\n`,
        )
    seed()
    const registrar = createGooseRegistrar(makeIO())
    expect((await registrar.register(specFor(home))).ok).toBe(true)
    const replaced = readFileSync(configPath, 'utf8')
    expect(replaced).toContain(specFor(home).mcpBin)
    expect(replaced).not.toContain(OLD_HOME_MCP)

    seed() // unregister is ledger-gated, and register just wrote the ledger
    await registrar.unregister()
    const text = readFileSync(configPath, 'utf8')
    expect(text).toContain('other:')
    expect(text).not.toContain('bismuth')
})

// --- Unregister is gated on OUR OWN ledger, never a blind CLI-remove call -----------------------

test('unregister() is a no-op (never spawns the CLI) when we never registered in the first place', async () => {
    for (const factory of [
        createCodexRegistrar,
        createOpenClawRegistrar,
        createGeminiRegistrar,
    ]) {
        runCalls = []
        const registrar = factory(makeIO())
        await registrar.unregister()
        expect(runCalls).toEqual([])
    }
})

test('Codex: register()/unregister() round-trip is ledger-gated (TOML itself is never read or written)', async () => {
    const registrar = createCodexRegistrar(makeIO())
    const spec = specFor(home)
    const reg = await registrar.register(spec)
    expect(reg.ok).toBe(true)
    const addCall = runCalls.find(
        c => c.args[0] === 'mcp' && c.args[1] === 'add',
    )
    expect(addCall).toBeDefined()
    expect(addCall!.args).toContain('--')
    expect(addCall!.args[addCall!.args.length - 1]).toBe(spec.mcpBin)
    // No file of ANY kind was written for Codex — its config is TOML, which this module never touches.
    expect(existsSync(join(home, '.codex'))).toBe(false)

    runCalls = []
    await registrar.unregister()
    const removeCall = runCalls.find(
        c => c.args[0] === 'mcp' && c.args[1] === 'remove',
    )
    expect(removeCall).toBeDefined() // now it DOES call remove, because our own ledger says we own it

    runCalls = []
    await registrar.unregister() // ledger already cleared — second call is a no-op
    expect(runCalls).toEqual([])
})

test('the ledger is kept in the machine folder, wherever BISMUTH_HOME puts it', async () => {
    machine = join(home, 'elsewhere')
    const registrar = createCodexRegistrar(makeIO())
    expect((await registrar.register(specFor(home))).ok).toBe(true)
    expect(existsSync(join(machine, '.mcp-registrations.json'))).toBe(true)
    expect(existsSync(join(home, '.bismuth'))).toBe(false)
})

test('the real IO reads the machine folder from BISMUTH_HOME', () => {
    expect(defaultRegistrarIO.bismuthHome()).toBe(process.env.BISMUTH_HOME!)
})

// --- Cline / Qwen: two-step "CLI creates the entry, we patch in only env" ------------------------

test('Cline: register() patches only the env block onto the entry the CLI (simulated) just created', async () => {
    const configPath = join(
        home,
        '.cline',
        'data',
        'settings',
        'cline_mcp_settings.json',
    )
    const io = makeIO({
        run: async (bin, args) => {
            runCalls.push({ bin, args })
            // Simulate `cline mcp add` persisting a bare entry with no env (verified: no --env flag).
            defaultRegistrarIO.writeFile(
                configPath,
                JSON.stringify({
                    mcpServers: {
                        bismuth: { command: specFor(home).mcpBin, args: [] },
                    },
                }),
            )
            return { code: 0, stdout: '', stderr: '' }
        },
    })
    const registrar = createClineRegistrar(io)
    const spec = specFor(home)
    const result = await registrar.register(spec)
    expect(result.ok).toBe(true)
    const written = JSON.parse(readFileSync(configPath, 'utf8'))
    expect(written.mcpServers.bismuth.env).toEqual({
        BISMUTH_CLI: spec.cliBin,
        BISMUTH_DOCS_DIR: spec.docsDir,
    })
    const addCall = runCalls[0]
    expect(addCall.args).toEqual([
        'mcp',
        'add',
        'bismuth',
        '--transport',
        'stdio',
        '--yes',
        '--',
        spec.mcpBin,
    ])
    expect(addCall.args).not.toContain('--env') // verified: no --env flag on cline mcp add
})

// --- Gemini / Qwen family: verifies the supportsEnvFlag split (Gemini has -e, Qwen doesn't) -----

test("Gemini's add call carries -e env flags directly; Qwen's does not (two-step patch instead)", async () => {
    const spec = specFor(home)

    const geminiIo = makeIO()
    await createGeminiRegistrar(geminiIo).register(spec)
    const geminiArgs = runCalls[0].args
    expect(geminiArgs).toContain('-e')
    expect(geminiArgs).toEqual([
        'mcp',
        'add',
        'bismuth',
        spec.mcpBin,
        '-e',
        `BISMUTH_CLI=${spec.cliBin}`,
        '-e',
        `BISMUTH_DOCS_DIR=${spec.docsDir}`,
        '--scope',
        'user',
    ])

    runCalls = []
    const qwenConfigPath = join(home, '.qwen', 'settings.json')
    const qwenIo = makeIO({
        run: async (bin, args) => {
            runCalls.push({ bin, args })
            defaultRegistrarIO.writeFile(
                qwenConfigPath,
                JSON.stringify({
                    mcpServers: { bismuth: { command: spec.mcpBin } },
                }),
            )
            return { code: 0, stdout: '', stderr: '' }
        },
    })
    await createQwenRegistrar(qwenIo).register(spec)
    const qwenArgs = runCalls[0].args
    expect(qwenArgs).not.toContain('-e')
    expect(qwenArgs).toEqual([
        'mcp',
        'add',
        'bismuth',
        spec.mcpBin,
        '--scope',
        'user',
    ])
    const qwenWritten = JSON.parse(readFileSync(qwenConfigPath, 'utf8'))
    expect(qwenWritten.mcpServers.bismuth.env).toEqual({
        BISMUTH_CLI: spec.cliBin,
        BISMUTH_DOCS_DIR: spec.docsDir,
    })
})

// --- Batch-3 CLI-add registrars: pin the exact verified argv shape per CLI ----------------------

test("Copilot's add call: --env repeated, then -- <mcpBin>", async () => {
    const spec = specFor(home)
    await createCopilotRegistrar(makeIO()).register(spec)
    expect(runCalls[0].args).toEqual([
        'mcp',
        'add',
        'bismuth',
        '--env',
        `BISMUTH_CLI=${spec.cliBin}`,
        '--env',
        `BISMUTH_DOCS_DIR=${spec.docsDir}`,
        '--',
        spec.mcpBin,
    ])
})

test("Amp's add call: --env repeated, then -- <mcpBin>, against the LITERAL dotted key amp.mcpServers", async () => {
    const spec = specFor(home)
    const io = makeIO()
    const registrar = createAmpRegistrar(io)
    await registrar.register(spec)
    expect(runCalls[0].args).toEqual([
        'mcp',
        'add',
        'bismuth',
        '--env',
        `BISMUTH_CLI=${spec.cliBin}`,
        '--env',
        `BISMUTH_DOCS_DIR=${spec.docsDir}`,
        '--',
        spec.mcpBin,
    ])

    // isRegistered() must read the literal one-segment key "amp.mcpServers", not nested amp.mcpServers.
    const configPath = join(home, '.config', 'amp', 'settings.json')
    defaultRegistrarIO.writeFile(
        configPath,
        JSON.stringify({
            'amp.mcpServers': { bismuth: { command: spec.mcpBin } },
        }),
    )
    expect(await registrar.isRegistered()).toBe(true)
    const raw = JSON.parse(readFileSync(configPath, 'utf8'))
    expect(raw['amp.mcpServers'].bismuth).toBeDefined()
    expect(raw.amp).toBeUndefined() // NOT a nested { amp: { mcpServers: {...} } } object
})

test("Droid's add call: the command is a single positional string, not a `-- cmd` split", async () => {
    const spec = specFor(home)
    await createDroidRegistrar(makeIO()).register(spec)
    expect(runCalls[0].args).toEqual([
        'mcp',
        'add',
        'bismuth',
        spec.mcpBin,
        '--env',
        `BISMUTH_CLI=${spec.cliBin}`,
        '--env',
        `BISMUTH_DOCS_DIR=${spec.docsDir}`,
    ])
    expect(runCalls[0].args).not.toContain('--')
})

// --- Codex isRegistered matches a server NAMED bismuth, not a substring of the list -------------

test('Codex isRegistered: bismuth-notes or a ~/.bismuth path alone is not a registration', async () => {
    const list = (stdout: string) =>
        createCodexRegistrar(
            makeIO({ run: async () => ({ code: 0, stdout, stderr: '' }) }),
        ).isRegistered()
    expect(
        await list(
            'Name           Command\nbismuth-notes  /home/x/.bismuth/bin/notes\n',
        ),
    ).toBe(false)
    expect(
        await list('Name   Command\nother  /home/x/.bismuth/bin/bismuth-mcp\n'),
    ).toBe(false)
    expect(
        await list(
            'Name     Command\nbismuth  /home/x/.bismuth/bin/bismuth-mcp\n',
        ),
    ).toBe(true)
})

test('Qwen: an env block that cannot be patched in comes back as a warning', async () => {
    const registrar = createQwenRegistrar(makeIO()) // add succeeds, writes no config
    const result = await registrar.register(specFor(home))
    expect(result).toEqual({
        ok: true,
        warning:
            'qwen mcp add succeeded but its env block could not be patched in',
    })
})

// ── ensureClineMcp ────────────────────────────────────────────────────────────────────────────

const clineServer = {
    name: 'bismuth',
    command: '/bin/bismuth-mcp',
    args: [],
    env: [{ name: 'BISMUTH_CLI', value: '/bin/bismuth' }],
}

test('ensureClineMcp creates cline_mcp_settings.json under the given dir', () => {
    const dir = tempDir('cline-mcp-')
    try {
        ensureClineMcp(dir, clineServer)
        const f = join(dir, 'data', 'settings', 'cline_mcp_settings.json')
        expect(JSON.parse(readFileSync(f, 'utf8'))).toEqual({
            mcpServers: {
                bismuth: {
                    command: '/bin/bismuth-mcp',
                    args: [],
                    env: { BISMUTH_CLI: '/bin/bismuth' },
                },
            },
        })
    } finally {
        rmSync(dir, { recursive: true, force: true })
    }
})

test('ensureClineMcp keeps the user other servers and keys, and replaces a stale bismuth entry', () => {
    const dir = tempDir('cline-mcp-')
    try {
        const f = join(dir, 'data', 'settings', 'cline_mcp_settings.json')
        mkdirSync(join(dir, 'data', 'settings'), { recursive: true })
        writeFileSync(
            f,
            JSON.stringify({ extra: 1, mcpServers: { mine: { command: 'x' }, bismuth: { command: 'old' } } }),
        )
        ensureClineMcp(dir, clineServer)
        const out = JSON.parse(readFileSync(f, 'utf8'))
        expect(out.extra).toBe(1)
        expect(out.mcpServers.mine).toEqual({ command: 'x' })
        expect(out.mcpServers.bismuth.command).toBe('/bin/bismuth-mcp')
    } finally {
        rmSync(dir, { recursive: true, force: true })
    }
})

test('ensureClineMcp leaves an unparseable file untouched and throws', () => {
    const dir = tempDir('cline-mcp-')
    try {
        const f = join(dir, 'data', 'settings', 'cline_mcp_settings.json')
        mkdirSync(join(dir, 'data', 'settings'), { recursive: true })
        writeFileSync(f, '{ nope')
        expect(() => ensureClineMcp(dir, clineServer)).toThrow()
        expect(readFileSync(f, 'utf8')).toBe('{ nope')
    } finally {
        rmSync(dir, { recursive: true, force: true })
    }
})
