import { tempDir } from '../helpers'
// core/test/upgrade/settingsUpgrade.test.ts
//
// UPGRADE SAFETY: what happens to a REAL user's persisted state when they update Bismuth.
//
// Every other settings test starts from a vault this era's code just created. These start from a
// vault an OLDER Bismuth wrote, and assert the one property that matters across a version jump:
// the user's own data survives. A settings regression is uniquely nasty because it is silent —
// the app still boots, it just boots as if the user had never configured anything.
//
// The three layouts below are real historical shapes, not hypotheticals (see
// core/src/settings.ts's migrateSettingsLocation):
//   1. vault-root `settings.yaml`      — the original
//   2. `.settings/settings.yaml` (DIR) — an interim layout
//   3. `.settings` (FILE)              — current
// migrateSettingsLocation had NO test coverage before this file, despite its own comment noting
// that a failed move "silently resets the vault to defaults".
import { test, expect, describe } from 'bun:test'
import {
    writeFileSync,
    mkdirSync,
    existsSync,
    statSync,
    readFileSync,
    rmSync,
    symlinkSync,
} from 'node:fs'
import { join } from 'node:path'
import {
    SETTINGS_FILE,
    LEGACY_SETTINGS_FILE,
    migrateSettingsLocation,
    reconcileSettings,
    readSettings,
    serializeSettingsForFrontend,
    setSettingInFile,
} from '../../src/settings'

function emptyVault(): string {
    return tempDir('bismuth-upgrade-')
}

/** A settings file as a PRE-REDESIGN Bismuth would have written it: legacy theme + serif editor
 *  font, a hand-written comment, a key this era's schema no longer knows, and only a fraction of
 *  today's keys. Deliberately not generated from the current schema — the whole point is that it
 *  is stale. */
const OLD_ERA_SETTINGS = `# my own notes about this vault — must survive the upgrade
appearance:
  theme: rose-gold
  editorFont: Lora
  editorFontSize: 17
  accent: "#ff8800"
editor:
  autoSaveDelay: 1500
  # a comment nested inside a section
  defaultMode: source
graph:
  spin: false
aVanishedSection:
  someKeyNoCurrentSchemaKnows: keep-me
`

describe('file-location migration (three historical layouts)', () => {
    test('a vault-root settings.yaml is moved to .settings with its contents intact', () => {
        const vault = emptyVault()
        writeFileSync(join(vault, LEGACY_SETTINGS_FILE), OLD_ERA_SETTINGS)

        migrateSettingsLocation(vault)

        const next = join(vault, SETTINGS_FILE)
        expect(existsSync(next)).toBe(true)
        expect(statSync(next).isFile()).toBe(true)
        // Byte-for-byte: the move must not reformat or drop anything.
        expect(readFileSync(next, 'utf8')).toBe(OLD_ERA_SETTINGS)
        rmSync(vault, { recursive: true, force: true })
    })

    test('the interim .settings/settings.yaml DIRECTORY is collapsed into a .settings FILE', () => {
        const vault = emptyVault()
        mkdirSync(join(vault, '.settings'))
        writeFileSync(
            join(vault, '.settings', 'settings.yaml'),
            OLD_ERA_SETTINGS,
        )

        migrateSettingsLocation(vault)

        const next = join(vault, SETTINGS_FILE)
        expect(existsSync(next)).toBe(true)
        // A dir and a file cannot share the name, so this must end as a FILE, not a surviving dir.
        expect(statSync(next).isFile()).toBe(true)
        expect(readFileSync(next, 'utf8')).toBe(OLD_ERA_SETTINGS)
        rmSync(vault, { recursive: true, force: true })
    })

    test('an already-current .settings file is left exactly alone (no re-migration)', () => {
        const vault = emptyVault()
        writeFileSync(join(vault, SETTINGS_FILE), OLD_ERA_SETTINGS)
        // A stale legacy file sitting alongside must NOT overwrite the current one.
        writeFileSync(
            join(vault, LEGACY_SETTINGS_FILE),
            'appearance:\n  theme: stale-loser\n',
        )

        migrateSettingsLocation(vault)

        expect(readFileSync(join(vault, SETTINGS_FILE), 'utf8')).toBe(
            OLD_ERA_SETTINGS,
        )
        rmSync(vault, { recursive: true, force: true })
    })

    test('migration is idempotent — running it repeatedly never degrades the file', () => {
        const vault = emptyVault()
        writeFileSync(join(vault, LEGACY_SETTINGS_FILE), OLD_ERA_SETTINGS)

        migrateSettingsLocation(vault)
        const afterFirst = readFileSync(join(vault, SETTINGS_FILE), 'utf8')
        migrateSettingsLocation(vault)
        migrateSettingsLocation(vault)

        expect(readFileSync(join(vault, SETTINGS_FILE), 'utf8')).toBe(
            afterFirst,
        )
        rmSync(vault, { recursive: true, force: true })
    })

    test('a vault with no settings at all is not given one by the location migration alone', () => {
        const vault = emptyVault()
        migrateSettingsLocation(vault)
        // Seeding defaults is reconcile's job, not the mover's — the mover must not invent a file.
        expect(existsSync(join(vault, SETTINGS_FILE))).toBe(false)
        rmSync(vault, { recursive: true, force: true })
    })
})

describe('upgrading an old-era settings file through reconcile', () => {
    /** Put an old-era vault-root settings.yaml in place and run the real open-path upgrade. */
    async function upgradeOldVault(): Promise<{ vault: string; text: string }> {
        const vault = emptyVault()
        writeFileSync(join(vault, LEGACY_SETTINGS_FILE), OLD_ERA_SETTINGS)
        await reconcileSettings(vault) // reconcile calls migrateSettingsLocation itself
        return { vault, text: readFileSync(join(vault, SETTINGS_FILE), 'utf8') }
    }

    test("the user's own still-valid values survive the upgrade", async () => {
        const { vault, text } = await upgradeOldVault()
        const data = (await readSettings(vault))!.data as Record<
            string,
            Record<string, unknown>
        >

        expect(data.editor.autoSaveDelay).toBe(1500)
        expect(data.editor.defaultMode).toBeUndefined() // retired — pruned on reconcile
        expect(text).not.toContain('defaultMode')
        expect(data.graph.spin).toBe(false)
        expect(data.appearance.accent).toBe('#ff8800')
        expect(text).toContain('1500')
        rmSync(vault, { recursive: true, force: true })
    })

    test('hand-written comments survive the upgrade', async () => {
        const { vault, text } = await upgradeOldVault()
        expect(text).toContain(
            '# my own notes about this vault — must survive the upgrade',
        )
        expect(text).toContain('# a comment nested inside a section')
        rmSync(vault, { recursive: true, force: true })
    })

    test("keys this era's schema no longer knows are PRESERVED, never silently dropped", async () => {
        const { vault, text } = await upgradeOldVault()
        // Data loss is the one unforgivable upgrade outcome: an unrecognised key might belong to a
        // newer Bismuth (a user downgrading) or to a feature that is coming back.
        expect(text).toContain('aVanishedSection')
        expect(text).toContain('keep-me')
        rmSync(vault, { recursive: true, force: true })
    })

    test('keys added to the schema SINCE the old version read as their defaults, without being written', async () => {
        const { vault } = await upgradeOldVault()
        const data = (await readSettings(vault))!.data as Record<
            string,
            unknown
        >
        const merged = await serializeSettingsForFrontend(vault)
        // `.settings` is sparse: a section the old file never had is NOT written into it, yet every
        // schema top-level key still reads through the merged feed, so the app never sees undefined.
        const { SETTINGS_SCHEMA } =
            await import('../../src/schema/settingsSchema')
        expect(data).not.toHaveProperty('terminal')
        for (const key of Object.keys(SETTINGS_SCHEMA)) {
            // Delivered via GET /schema and GET /property-schemas, never in the feed.
            if (['properties', 'schemas', 'folderSchemas'].includes(key))
                continue
            expect(merged).toHaveProperty(key)
        }
        rmSync(vault, { recursive: true, force: true })
    })

    test('legacy theme is migrated to a current-era value; the legacy editorFont key is gone, not translated', async () => {
        const { vault } = await upgradeOldVault()
        const appearance = (await serializeSettingsForFrontend(vault))
            .appearance as Record<string, unknown>
        expect(appearance.theme).toBe('ink') // "rose-gold" is a retired dark theme
        // editorFont is deleted outright (RETIRED_KEYS), never translated into uiFont — so a
        // vault that once had "Lora" here does NOT end up with uiFont forced to a Monaspace
        // variant. uiFont/proseFont just resolve their own schema defaults, like any absent key.
        expect(appearance.editorFont).toBeUndefined()
        expect(appearance.uiFont).toBe('Monaspace Xenon')
        expect(appearance.proseFont).toBe('Libron')
        rmSync(vault, { recursive: true, force: true })
    })

    test('legacy appearance keys fold into appearance.tokens in the feed; nothing is rewritten on disk', async () => {
        const { vault, text } = await upgradeOldVault()
        const feed = (await serializeSettingsForFrontend(vault)) as any
        expect(typeof feed.appearance.tokens).toBe('object')
        // the fixture's retired theme triggers the type-scale reset, which removed the legacy keys
        expect(feed.appearance.tokens).toEqual({})
        expect(readFileSync(join(vault, SETTINGS_FILE), 'utf8')).toBe(text)
        expect(text).not.toContain('tokens:')
        rmSync(vault, { recursive: true, force: true })
    })

    test('current legacy appearance keys fold into tokens; the file is untouched', async () => {
        const vault = emptyVault()
        const text =
            'appearance:\n  uiFont: Monaspace Neon\n  editorFontSize: 16\n  iconSize: 14\n  cursorBlinkSeconds: 1\n  monoScale: 0.8\neditor:\n  lineHeight: 1.4\n'
        writeFileSync(join(vault, SETTINGS_FILE), text)
        await reconcileSettings(vault)
        const feed = (await serializeSettingsForFrontend(vault)) as any
        expect(readFileSync(join(vault, SETTINGS_FILE), 'utf8')).toBe(text)
        expect(feed.appearance.tokens).toEqual({
            'ui-font-stack': 'Monaspace Neon',
            'mono-scale': '0.8',
            'editor-font-size': '16px',
            'prose-line-height': '1.4',
            icon: '14px',
            'cursor-blink': '1s',
        })
        rmSync(vault, { recursive: true, force: true })
    })

    test('saved graph forces and dot sizes are pruned; the live graph keys and comments stay', async () => {
        const vault = emptyVault()
        writeFileSync(
            join(vault, SETTINGS_FILE),
            '# keep me\ngraph:\n  spin: false\n  # my forces\n  repulsion: -22\n  linkDistance: 9\n  centering: 0.2\n  nodeSize: 9\n  nodeSizeMinMult: 0.5\n  nodeSizeDegreeGain: 0.6\n  nodeSizeMaxMult: 7\n  graphLabelHubCount: 12\nui:\n  paletteTopOffset: 20vh\n',
        )
        await reconcileSettings(vault)
        const text = readFileSync(join(vault, SETTINGS_FILE), 'utf8')
        expect(text).toBe(
            '# keep me\ngraph:\n  spin: false\n  # my forces\n  graphLabelHubCount: 12\nui:\n  paletteTopOffset: 20vh\n',
        )
        const feed = (await serializeSettingsForFrontend(vault)) as any
        expect(feed.graph.repulsion).toBeUndefined()
        expect(feed.ui.paletteTopOffset).toBe('20vh')
        rmSync(vault, { recursive: true, force: true })
    })

    test('a file that held only pruned keys keeps its comments and stays editable by hand', async () => {
        const vault = emptyVault()
        const file = join(vault, SETTINGS_FILE)
        writeFileSync(file, '# mine\n\ngraph:\n  repulsion: -22\n')
        await reconcileSettings(vault)
        expect(readFileSync(file, 'utf8').trim()).toBe('# mine')
        writeFileSync(file, readFileSync(file, 'utf8') + 'ui:\n  paletteTopOffset: 5vh\n')
        const feed = (await serializeSettingsForFrontend(vault)) as any
        expect(feed.ui.paletteTopOffset).toBe('5vh')
        await setSettingInFile(vault, ['graph', 'spin'], false)
        expect(readFileSync(file, 'utf8')).toBe('# mine\n\nui:\n  paletteTopOffset: 5vh\ngraph:\n  spin: false\n')
        rmSync(vault, { recursive: true, force: true })
    })

    test('document markers around only pruned keys go too, so a later write still lands', async () => {
        const body = 'graph:\n  repulsion: -22\n'
        for (const text of [`---\n${body}`, `# a\n---\n${body}`, `--- # a\n${body}`, `%YAML 1.2\n---\n${body}`, `${body}...\n`]) {
            const vault = emptyVault()
            const file = join(vault, SETTINGS_FILE)
            writeFileSync(file, text)
            await reconcileSettings(vault)
            expect(await reconcileSettings(vault)).toBe(false)
            if (text.includes('# a')) expect(readFileSync(file, 'utf8')).toContain('# a')
            await setSettingInFile(vault, ['graph', 'spin'], false)
            const feed = (await serializeSettingsForFrontend(vault)) as any
            expect(feed.graph.spin).toBe(false)
            rmSync(vault, { recursive: true, force: true })
        }
    })

    test('a pruned key holding an anchor in use leaves the file alone and other writes working', async () => {
        const vault = emptyVault()
        const file = join(vault, SETTINGS_FILE)
        const text = 'graph:\n  nodeSize: &x 9\n  graphLabelHubCount: *x\n'
        writeFileSync(file, text)
        expect(await reconcileSettings(vault)).toBe(false)
        expect(readFileSync(file, 'utf8')).toBe(text)
        await setSettingInFile(vault, ['graph', 'spin'], false)
        expect(readFileSync(file, 'utf8')).toBe(text + '  spin: false\n')
        rmSync(vault, { recursive: true, force: true })
    })

    test('a saved appearance.tabFontSize is tolerated: reconcile prunes it, and uiFontSize now reaches the fs-ui token', async () => {
        const vault = emptyVault()
        writeFileSync(
            join(vault, SETTINGS_FILE),
            '# keep me\nappearance:\n  tabFontSize: 13\n  uiFontSize: 14\n',
        )
        // must not throw: the key left the schema but a vault written before still carries it
        await reconcileSettings(vault)
        const text = readFileSync(join(vault, SETTINGS_FILE), 'utf8')
        expect(text).not.toContain('tabFontSize') // RETIRED_KEYS prunes it
        expect(text).toContain('uiFontSize: 14') // the live sibling is untouched
        expect(text).toContain('# keep me')
        const feed = (await serializeSettingsForFrontend(vault)) as any
        expect(feed.appearance.tabFontSize).toBeUndefined()
        expect(feed.appearance.tokens['fs-ui']).toBe('14px')
        expect('tab-font-size' in feed.appearance.tokens).toBe(false)
        expect('ui-font-size' in feed.appearance.tokens).toBe(false)
        rmSync(vault, { recursive: true, force: true })
    })

    test('a saved srs section with the SM-2 keys loads, keeps desiredRetention and loses the SM-2 keys on reconcile', async () => {
        const vault = emptyVault()
        writeFileSync(
            join(vault, SETTINGS_FILE),
            'srs:\n  scheduler: sm2\n  baseEase: 260\n  desiredRetention: 0.85\n',
        )
        const before = (await serializeSettingsForFrontend(vault)) as any
        expect(before.srs).toEqual({ desiredRetention: 0.85 })
        await reconcileSettings(vault)
        const text = readFileSync(join(vault, SETTINGS_FILE), 'utf8')
        expect(text).not.toContain('scheduler')
        expect(text).not.toContain('baseEase')
        expect(text).toContain('desiredRetention: 0.85')
        const feed = (await serializeSettingsForFrontend(vault)) as any
        expect(feed.srs).toEqual({ desiredRetention: 0.85 })
        rmSync(vault, { recursive: true, force: true })
    })

    test('an srs section holding only SM-2 keys is removed whole, and a comment above one keeps it', async () => {
        const vault = emptyVault()
        writeFileSync(join(vault, SETTINGS_FILE), 'srs:\n  scheduler: sm2\n  baseEase: 260\n')
        await reconcileSettings(vault)
        expect(readFileSync(join(vault, SETTINGS_FILE), 'utf8')).not.toContain('srs')
        writeFileSync(join(vault, SETTINGS_FILE), 'srs:\n  # why sm2\n  scheduler: sm2\n')
        await reconcileSettings(vault)
        const text = readFileSync(join(vault, SETTINGS_FILE), 'utf8')
        expect(text).toContain('# why sm2')
        expect(text).not.toContain('scheduler')
        expect((await serializeSettingsForFrontend(vault)) as any).toBeTruthy()
        rmSync(vault, { recursive: true, force: true })
    })

    test('reconcile is idempotent — a second upgrade pass changes nothing', async () => {
        const { vault, text } = await upgradeOldVault()
        await reconcileSettings(vault)
        expect(readFileSync(join(vault, SETTINGS_FILE), 'utf8')).toBe(text)
        rmSync(vault, { recursive: true, force: true })
    })
})

describe('editorFont deletion round-trips cleanly: key gone, its comment and an unrelated unknown key intact', () => {
    test('a saved editorFont key with its own leading comment is deleted outright (never translated into uiFont); the comment carries onto the key that takes its slot, and an unrelated unknown key survives untouched', async () => {
        const vault = emptyVault()
        const before = [
            'appearance:',
            '  theme: ink',
            '  # my favorite mono face, kept from ages ago',
            '  editorFont: Georgia',
            '  uiFont: Monaspace Neon',
            'mystery:',
            '  keepMe: yes',
            '',
        ].join('\n')
        writeFileSync(join(vault, SETTINGS_FILE), before)

        await reconcileSettings(vault)
        const text = readFileSync(join(vault, SETTINGS_FILE), 'utf8')

        // 'editorFont:' (with the colon) so this doesn't false-positive on the unrelated,
        // still-valid 'editorFontSize:' key.
        expect(text).not.toContain('editorFont:') // key gone
        // The comment sat directly above the removed key — pruneRetiredKeys carries it onto
        // the key that shifted into that slot rather than dropping it with the key.
        expect(text).toContain('# my favorite mono face, kept from ages ago')
        expect(text).toContain('mystery') // unrelated unknown section untouched
        expect(text).toContain('keepMe: yes') // unrelated unknown key untouched

        const data = (await readSettings(vault))!.data as Record<
            string,
            Record<string, unknown>
        >
        // The explicit uiFont value survives, and is NOT overwritten by the deleted editorFont's
        // "Georgia" — the two keys are handled entirely independently now.
        expect(data.appearance.uiFont).toBe('Monaspace Neon')
        rmSync(vault, { recursive: true, force: true })
    })
})

describe('sidebarIconFontSize renamed to iconSize', () => {
    test('the interim toolbarIconSize key is renamed to iconSize in place, keeping its value', async () => {
        const vault = emptyVault()
        writeFileSync(
            join(vault, SETTINGS_FILE),
            ['appearance:', '  # toolbar glyphs', '  toolbarIconSize: 15', ''].join(
                '\n',
            ),
        )

        await reconcileSettings(vault)
        const text = readFileSync(join(vault, SETTINGS_FILE), 'utf8')
        const lines = text.split('\n')
        const idx = lines.findIndex(l => /^\s*iconSize:/.test(l))

        expect(text).not.toContain('toolbarIconSize')
        expect(lines.filter(l => /^\s*iconSize:/.test(l)).length).toBe(1)
        expect(lines[idx]).toContain('15')
        expect(lines[idx - 1]).toContain('# toolbar glyphs')
        rmSync(vault, { recursive: true, force: true })
    })

    test('a file with only the old key renames it in place, keeping the comment and value', async () => {
        const vault = emptyVault()
        writeFileSync(
            join(vault, SETTINGS_FILE),
            ['appearance:', '  # my icons', '  sidebarIconFontSize: 18', ''].join(
                '\n',
            ),
        )

        await reconcileSettings(vault)
        const text = readFileSync(join(vault, SETTINGS_FILE), 'utf8')
        const lines = text.split('\n')
        const idx = lines.findIndex(l => l.includes('iconSize'))

        expect(text).not.toContain('sidebarIconFontSize')
        expect(lines.filter(l => l.includes('iconSize')).length).toBe(1)
        expect(lines[idx]).toContain('18')
        expect(lines[idx - 1]).toContain('# my icons')
        rmSync(vault, { recursive: true, force: true })
    })

    test('a file with both keys keeps the new value and drops the old key', async () => {
        const vault = emptyVault()
        writeFileSync(
            join(vault, SETTINGS_FILE),
            [
                'appearance:',
                '  sidebarIconFontSize: 18',
                '  iconSize: 15',
                '',
            ].join('\n'),
        )

        await reconcileSettings(vault)
        const text = readFileSync(join(vault, SETTINGS_FILE), 'utf8')

        expect(text).not.toContain('sidebarIconFontSize')
        expect(
            text.split('\n').filter(l => l.includes('iconSize')).length,
        ).toBe(1)
        expect(text).toContain('iconSize: 15')
        rmSync(vault, { recursive: true, force: true })
    })

    test('a second reconcile is a no-op', async () => {
        const vault = emptyVault()
        writeFileSync(
            join(vault, SETTINGS_FILE),
            ['appearance:', '  sidebarIconFontSize: 18', ''].join('\n'),
        )

        await reconcileSettings(vault)
        const second = await reconcileSettings(vault)

        expect(second).toBe(false)
        rmSync(vault, { recursive: true, force: true })
    })

    test("a comment above the old key survives when the old key is the section's last item", async () => {
        const vault = emptyVault()
        writeFileSync(
            join(vault, SETTINGS_FILE),
            [
                'appearance:',
                '  iconSize: 15',
                '  # my icon comment',
                '  sidebarIconFontSize: 18',
                '',
            ].join('\n'),
        )

        await reconcileSettings(vault)
        const text = readFileSync(join(vault, SETTINGS_FILE), 'utf8')

        expect(text).toContain('# my icon comment')
        expect(text).not.toContain('sidebarIconFontSize')
        rmSync(vault, { recursive: true, force: true })
    })

    test('a same-line comment on the old key survives when both keys are present', async () => {
        const vault = emptyVault()
        writeFileSync(
            join(vault, SETTINGS_FILE),
            [
                'appearance:',
                '  iconSize: 15',
                '  sidebarIconFontSize: 18 # note',
                '',
            ].join('\n'),
        )

        await reconcileSettings(vault)
        const text = readFileSync(join(vault, SETTINGS_FILE), 'utf8')

        expect(text).toContain('# note')
        expect(text).not.toContain('sidebarIconFontSize')
        rmSync(vault, { recursive: true, force: true })
    })
})

describe('terminal cursor settings moved to appearance', () => {
    test('a saved terminal.cursorBlinkSeconds moves to appearance with its value and comment', async () => {
        const vault = emptyVault()
        writeFileSync(
            join(vault, SETTINGS_FILE),
            [
                'appearance:',
                '  theme: ink',
                'terminal:',
                '  fontSize: 14',
                '  # slow blink please',
                '  cursorBlinkSeconds: 1.8',
                '  cursorGlideMs: 120 # floaty',
                '',
            ].join('\n'),
        )

        await reconcileSettings(vault)
        const text = readFileSync(join(vault, SETTINGS_FILE), 'utf8')
        const settings = (await readSettings(vault))!.data as Record<
            string,
            Record<string, unknown>
        >

        expect(settings.appearance.cursorBlinkSeconds).toBe(1.8)
        expect(settings.appearance.cursorGlideMs).toBe(120)
        expect(settings.appearance.cursorWidth).toBeUndefined() // never set → stays absent (default)
        expect(settings.terminal).toBeUndefined() // the whole section is retired once its keys move
        expect(text).toContain('# slow blink please')
        expect(text).toContain('# floaty')
        const lines = text.split('\n')
        const idx = lines.findIndex(l => /^\s*cursorBlinkSeconds:/.test(l))
        expect(lines.filter(l => /^\s*cursorBlinkSeconds:/.test(l)).length).toBe(1)
        expect(lines[idx - 1]).toContain('# slow blink please')
        // it landed under appearance, not terminal
        const appearanceAt = lines.indexOf('appearance:')
        const terminalAt = lines.indexOf('terminal:')
        expect(idx > appearanceAt && (idx < terminalAt || terminalAt < appearanceAt)).toBe(true)
        rmSync(vault, { recursive: true, force: true })
    })

    test('an appearance value already present wins over the stale terminal one', async () => {
        const vault = emptyVault()
        writeFileSync(
            join(vault, SETTINGS_FILE),
            [
                'appearance:',
                '  cursorWidth: 3',
                'terminal:',
                '  cursorWidth: 1',
                '',
            ].join('\n'),
        )

        await reconcileSettings(vault)
        const settings = (await readSettings(vault))!.data as Record<
            string,
            Record<string, unknown>
        >

        expect(settings.appearance.cursorWidth).toBe(3)
        expect(settings.terminal).toBeUndefined()
        rmSync(vault, { recursive: true, force: true })
    })
})

describe('upgrade resilience — a damaged or hostile old file must not make things worse', () => {
    test('a corrupt settings file is left untouched for the user to fix, not overwritten', async () => {
        const vault = emptyVault()
        const corrupt = 'appearance:\n  theme: [unclosed\n   nope: : :\n'
        writeFileSync(join(vault, SETTINGS_FILE), corrupt)

        await reconcileSettings(vault)

        // Silently replacing this with defaults would destroy a config the user can still repair.
        expect(readFileSync(join(vault, SETTINGS_FILE), 'utf8')).toBe(corrupt)
        rmSync(vault, { recursive: true, force: true })
    })

    test('out-of-range and wrong-typed values degrade to defaults at READ time without rewriting the file', async () => {
        const vault = emptyVault()
        const hostile =
            'appearance:\n  editorFontSize: 9999\n  theme: not-a-real-theme\n  accent: 12345\n'
        writeFileSync(join(vault, SETTINGS_FILE), hostile)

        const data = await serializeSettingsForFrontend(vault)
        const appearance = data.appearance as Record<string, unknown>
        const { SETTINGS_SCHEMA } =
            await import('../../src/schema/settingsSchema')
        const fields = (
            SETTINGS_SCHEMA.appearance.type as {
                kind: 'object'
                fields: Record<string, { default?: unknown }>
            }
        ).fields

        // Read-time degradation keeps the app usable; it must not silently rewrite the user's file.
        expect(appearance.editorFontSize).toBe(fields.editorFontSize.default)
        expect(appearance.theme).toBe(fields.theme.default)
        expect(readFileSync(join(vault, SETTINGS_FILE), 'utf8')).toBe(hostile)
        rmSync(vault, { recursive: true, force: true })
    })

    test('an empty settings file does not throw and does not lose the file', async () => {
        const vault = emptyVault()
        writeFileSync(join(vault, SETTINGS_FILE), '')
        await reconcileSettings(vault)
        expect(existsSync(join(vault, SETTINGS_FILE))).toBe(true)
        rmSync(vault, { recursive: true, force: true })
    })
})

describe('new-claude-chat renamed to new-chat', () => {
    test('the keybinding key and every bar button naming the old id are rewritten, keeping comments', async () => {
        const vault = emptyVault()
        writeFileSync(
            join(vault, SETTINGS_FILE),
            [
                'keybindings:',
                '  # my chat key',
                '  new-claude-chat: Mod+Alt+C',
                'toolbar:',
                '  - command: new-claude-chat # chat button',
                '    icon: MessageSquare',
                'tabBar:',
                '  - commands: [new-tab, new-claude-chat]',
                '    icon: SquarePlus',
                'statusBar:',
                '  - text: chat',
                '    command: new-claude-chat',
                '',
            ].join('\n'),
        )

        await reconcileSettings(vault)
        const text = readFileSync(join(vault, SETTINGS_FILE), 'utf8')
        const lines = text.split('\n')
        const idx = lines.findIndex(l => /^\s*new-chat:/.test(l))

        expect(text).not.toContain('new-claude-chat')
        expect(lines[idx]).toContain('Mod+Alt+C')
        expect(lines[idx - 1]).toContain('# my chat key')
        expect(text).toContain('command: new-chat # chat button')
        expect(text).toContain('[new-tab, new-chat]')
        const out = await serializeSettingsForFrontend(vault)
        expect(out.toolbar).toEqual([{ command: 'new-chat', icon: 'MessageSquare' }])
        rmSync(vault, { recursive: true, force: true })
    })
})

describe('open-daemon renamed to new-chat', () => {
    test('a bar button for the daemon page opens a chat and keeps its icon', async () => {
        const vault = emptyVault()
        writeFileSync(
            join(vault, SETTINGS_FILE),
            ['tabBar:', '  - command: open-daemon', '    icon: Bot', ''].join('\n'),
        )

        await reconcileSettings(vault)

        const out = await serializeSettingsForFrontend(vault)
        expect(out.tabBar).toEqual([{ command: 'new-chat', icon: 'Bot' }])
        rmSync(vault, { recursive: true, force: true })
    })
})

describe('settings an older version wrote in part', () => {
    async function feedOf(text: string, vault = emptyVault()) {
        writeFileSync(join(vault, SETTINGS_FILE), text)
        await reconcileSettings(vault)
        const file = readFileSync(join(vault, SETTINGS_FILE), 'utf8')
        const feed = (await serializeSettingsForFrontend(vault)) as any
        return { feed, file }
    }

    test('a section inside a section keeps the defaults of the keys the file lacks', async () => {
        const { feed: stock } = await feedOf('{}\n')
        const { feed } = await feedOf('daemon:\n  enabled: true\n  recall:\n    chats: false\n')
        expect(feed.daemon.recall).toEqual({ ...stock.daemon.recall, chats: false })
        expect(feed.daemon.email).toEqual(stock.daemon.email)
    })

    test('a value of the wrong type inside a nested section reads as its default', async () => {
        const { feed: stock } = await feedOf('{}\n')
        const { feed } = await feedOf('daemon:\n  recall:\n    chats: sometimes\n  email: []\n')
        expect(feed.daemon.recall).toEqual(stock.daemon.recall)
        expect(feed.daemon.email).toEqual(stock.daemon.email)
    })

    test('a status bar with fewer or more items is exactly the list in the file', async () => {
        for (const n of [1, 9]) {
            const items = Array.from({ length: n }, (_, i) => `  - id: item${i}\n    text: t\n`).join('')
            const { feed } = await feedOf(`statusBar:\n${items}`)
            expect(feed.statusBar).toHaveLength(n)
        }
    })

    test('the first theme names open as their look today, and the sizes stay', async () => {
        const light = await feedOf('appearance:\n  theme: light # mine\n  editorFontSize: 19\n')
        expect(light.feed.appearance.theme).toBe('paper')
        expect(light.feed.appearance.editorFontSize).toBe(19)
        expect(light.file).toContain('# mine')
        expect((await feedOf('appearance:\n  theme: dark\n')).feed.appearance.theme).toBe('ink')
    })

    test('the retired default logo mark gives way to the default, and nothing beside it moves', async () => {
        const text = '# top\nappearance:\n  theme: riso # my look\n  # the logo\n  icon: hopper-crystal # mine\n  editorFontSize: 19\neditor:\n  autoSaveDelay: 1500\nunknown: keep\n'
        const { feed, file } = await feedOf(text)
        expect(feed.appearance.icon).toBe('crystal-lit')
        expect(file).toBe('# top\nappearance:\n  theme: riso # my look\n  # the logo\n  # mine\n  editorFontSize: 19\neditor:\n  autoSaveDelay: 1500\nunknown: keep\n')
    })

    test('a comment between the logo key and its value is kept', async () => {
        const { feed, file } = await feedOf('appearance:\n  icon: # chosen by me\n    hopper-crystal\n  theme: ink\n')
        expect(feed.appearance.icon).toBe('crystal-lit')
        expect(file).toContain('# chosen by me')
        expect(file).toContain('theme: ink')
    })

    test('a file whose only setting is the retired logo mark opens on the defaults', async () => {
        const { feed, file } = await feedOf('appearance:\n  icon: hopper-crystal\n')
        expect(feed.appearance.icon).toBe('crystal-lit')
        expect(file).not.toContain('icon')
    })

    test('a logo mark someone picked is kept, and its file is not rewritten', async () => {
        const text = 'appearance:\n  icon:   pinwheel\n'
        const { feed, file } = await feedOf(text)
        expect(feed.appearance.icon).toBe('pinwheel')
        expect(file).toBe(text)
    })

    test('a name that may be a custom theme half typed is left alone', async () => {
        const vault = emptyVault()
        mkdirSync(join(vault, '.themes'))
        writeFileSync(join(vault, '.themes/dark-academia.yaml'), '')
        const { file } = await feedOf('appearance:\n  theme: dark\n', vault)
        expect(file).toContain('theme: dark')
    })

    test('a .themes that is a file does not stop the settings from opening', async () => {
        const vault = emptyVault()
        writeFileSync(join(vault, '.themes'), '')
        expect((await feedOf('appearance:\n  theme: light\n', vault)).feed.appearance.theme).toBe('paper')
    })

    test('a .themes that cannot be read leaves the name alone', async () => {
        const vault = emptyVault()
        // A link to itself: unreadable for every user, root included.
        symlinkSync('.themes', join(vault, '.themes'))
        const { file } = await feedOf('appearance:\n  theme: light\n', vault)
        expect(file).toContain('theme: light')
    })

    test('a theme file named light is the one the vault opens in', async () => {
        const vault = emptyVault()
        mkdirSync(join(vault, '.themes'))
        writeFileSync(join(vault, '.themes/light.yaml'), 'extends: riso\n')
        const { file } = await feedOf('appearance:\n  theme: light\n', vault)
        expect(file).toContain('theme: light')
    })
})
