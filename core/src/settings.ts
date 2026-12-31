// core/src/settings.ts
// Lifecycle for the single vault `settings.yaml`. Backend-only (Bun fs OK).
// Reads/writes ride the existing files.ts path-traversal guard; the property
// registry is parsed by the shared pure schema engine so frontmatter and
// settings validation share one source of truth.
import { join } from 'node:path'
import {
    existsSync,
    renameSync,
    copyFileSync,
    statSync,
    rmSync,
    readdirSync,
} from 'node:fs'
import {
    parse,
    parseDocument,
    Document,
    Pair,
    Scalar,
    YAMLMap,
    isAlias,
    isMap,
    isNode,
    isPair,
    isScalar,
    isSeq,
} from 'yaml'
import { lostSettingsLink, readPlainSync, yamlErrorLine } from '@bismuth/memory'
import { AppError } from './error'
import { toPosix } from './posixPath'
import { normalizeFolderKey } from './folderVisibility'
import { isSameFolder } from './diskNames'
import { hasThemeProperty, movedThemePaths } from './fileThemes'
import { readNote, writeNote } from './files'
import { holdNote } from './noteWriteLock'
import { worksForAgent } from './outsideWrite'
import { isOwnCrons } from './ownCrons'
import { settingsChangeRefusal } from './settingsGuard'
import { isDreamSwitchKept, migrateDreamSwitch } from './seededCronSwitch'
import { loadRegistry, BUILTIN_PROPERTIES } from './schema/registry'
import { loadSchemaSet, type PropertySchemaSet } from './schema/namedSchemas'
import { SETTINGS_SCHEMA, DEFAULTS } from './schema/settingsSchema'
import { THEMES_DIR } from './theme/customTheme'
import { listCustomThemes } from './theme/themeFiles'
import {
    parseSettingsText,
    readDailyNotesFrom,
    readFileThemesFrom,
    serializeSettingsFromText,
} from './settingsSerialize'
import { KEYED_ENTRIES } from './settingsKeyPlaces'
import { carryKeys, stowedText, stowKeys } from './settingsKeys'
import { keepSecrets } from './settingsSecrets'
import type { Schema, SchemaEntry } from './schema/types'
import type { DailyNoteConfig } from './dailyNote'
import type { SrsConfig } from './srs/scheduler'

/** The vault's settings live in a single hidden file `.settings` (YAML), at the vault root. */
export const SETTINGS_FILE = '.settings'
/** Legacy location (vault root) — migrated into `.settings` on first open. */
export const LEGACY_SETTINGS_FILE = 'settings.yaml'

export interface ReadSettingsResult {
    raw: string
    data: Record<string, unknown>
    /**
     * Set when the file EXISTS but its YAML did not parse — `data` is then `{}` for the same reason a
     * missing file yields `{}`, and the two cases are indistinguishable from `data` alone.
     *
     * Almost every reader is right to ignore this: the app must boot, and the editor must open the
     * file to be fixed, even when a stray character has broken it. It exists for the one reader whose
     * `{}` is not a harmless fallback — the visibility walk, where an empty `folderVisibility` map is
     * the difference between "this folder is hidden from agents" and "nothing here is hidden".
     */
    parseError?: string
}

/**
 * One-time relocation of older settings layouts into the single `.settings` file. Handles two
 * legacy shapes: a vault-root `settings.yaml`, and the interim `.settings/settings.yaml` folder
 * from an earlier build of this branch. Idempotent (no-op once a `.settings` FILE exists). Uses
 * filesystem renames so user comments/values are preserved verbatim. Best-effort throughout.
 * A `.settings` that is a link to none is left: it says where the settings were.
 */
export function migrateSettingsLocation(vault: string): void {
    const next = join(vault, SETTINGS_FILE) // ".settings" (a file)
    if (lostSettingsLink(vault)) return
    // Already migrated — a `.settings` FILE exists. (Guard: an interim `.settings/` DIR also makes
    // existsSync true, so require isFile before bailing.)
    try {
        if (existsSync(next) && statSync(next).isFile()) return
    } catch {
        /* fall through */
    }

    // Interim layout: `.settings/settings.yaml` (a DIR). Collapse it to the `.settings` file via a
    // temp name (a file and a dir can't share the name `.settings`), then drop the empty dir.
    const interim = join(vault, '.settings', 'settings.yaml')
    if (existsSync(interim)) {
        try {
            const tmp = join(vault, '.settings.migrating')
            renameSync(interim, tmp)
            rmSync(join(vault, '.settings'), { recursive: true, force: true })
            renameSync(tmp, next)
            return
        } catch {
            /* fall through to the legacy-root path */
        }
    }

    // Legacy layout: a vault-root `settings.yaml` → `.settings`.
    const legacy = join(vault, LEGACY_SETTINGS_FILE)
    if (existsSync(legacy) && !existsSync(next)) {
        try {
            renameSync(legacy, next)
        } catch {
            // rename can fail (a lock, an odd filesystem state). Fall back to a COPY so `.settings`
            // exists with the user's real settings — reconcile reads only SETTINGS_FILE, so without
            // this a failed move silently resets the vault to defaults. Legacy left as a backup.
            try {
                copyFileSync(legacy, next)
            } catch {
                /* give up — reconcile seeds defaults */
            }
        }
    }
}

/** One `.settings` writer at a time, across the app, the CLI and the daemon. Not re-entrant: code
 *  already inside calls `reconcilePass`. */
const holdSettings = <T>(vault: string, fn: () => Promise<T>): Promise<T> => holdNote(vault, SETTINGS_FILE, fn)

/** Read settings.yaml. Returns null if absent; tolerant of malformed YAML (data → {}, and
 *  `parseError` set so a reader that must not treat corrupt as empty can tell — see
 *  {@link ReadSettingsResult.parseError}, and folderVisibility.ts's readFolderVisibilityResult). */
export async function readSettings(
    vault: string,
): Promise<ReadSettingsResult | null> {
    const full = join(vault, SETTINGS_FILE)
    if (!(await Bun.file(full).exists())) return null
    const raw = await readNote(vault, SETTINGS_FILE)
    const { data, parseError } = parseSettingsText(raw)
    return { raw, data, ...(parseError === undefined ? {} : { parseError }) }
}

/**
 * Synchronously read just `daemon.enabled` from the vault's `.settings` file. Needed on the
 * NARROW boot window before the async {@link loadAppConfig} resolves: the tree gates the
 * `.daemon` folder and the graph gates the 3rd brain on this flag, so the FIRST cached /tree +
 * /graph build must already see the real value — otherwise `.daemon` (and the 3rd brain) pop in a
 * beat late once the async load lands. Mirrors the sync identity.md read in daemonIdentityName.
 * Degrades to the schema default (false) on a missing/corrupt/partial file; never throws.
 */
export function readDaemonEnabledSync(vault: string): boolean {
    const fallback =
        (DEFAULTS as { daemon?: { enabled?: boolean } }).daemon?.enabled ===
        true
    try {
        const full = join(vault, SETTINGS_FILE)
        if (!existsSync(full)) return fallback
        const parsed = parse(readPlainSync(full)) as Record<
            string,
            unknown
        > | null
        const daemon =
            parsed && typeof parsed === 'object' ? parsed.daemon : undefined
        if (
            daemon &&
            typeof daemon === 'object' &&
            typeof (daemon as Record<string, unknown>).enabled === 'boolean'
        ) {
            return (daemon as { enabled: boolean }).enabled
        }
    } catch {
        // missing/corrupt/unreadable → fall through to the schema default
    }
    return fallback
}

/** Whether agents are given memory without asking (`daemon.enabled` and `daemon.recall.enabled`), read fresh. */
export function readRecallEnabledSync(vault: string): boolean {
    if (!readDaemonEnabledSync(vault)) return false
    try {
        const parsed = parse(readPlainSync(join(vault, SETTINGS_FILE))) as { daemon?: { recall?: { enabled?: unknown } } } | null
        return parsed?.daemon?.recall?.enabled === true
    } catch {
        return false
    }
}

/**
 * The `mcp.registerWith` list: which OTHER agent CLIs the user opted into registering Bismuth's
 * MCP server with (Claude Code always registers; see core/src/bismuthInstall.ts). Naming a CLI
 * there is the consent, so boot acts on it — a setting that only recorded the choice would silently
 * ignore a user who added one and restarted.
 *
 * Tolerant by design: a missing/corrupt file, a non-list value, or non-string entries all yield the
 * safe empty list rather than throwing. Unknown ids are harmless — they simply match no registrar.
 */
export async function readMcpRegisterWith(vault: string): Promise<string[]> {
    try {
        const res = await readSettings(vault)
        const mcp = res?.data?.mcp as { registerWith?: unknown } | undefined
        const list = mcp?.registerWith
        if (!Array.isArray(list)) return []
        return list.filter(
            (v): v is string => typeof v === 'string' && v.trim() !== '',
        )
    } catch {
        return []
    }
}

/**
 * The `codex.*` opt-ins (core/src/agentBackends/agentsMd.ts + codexHooks.ts): whether Bismuth may
 * write a managed AGENTS.md block and/or a project-scoped `.codex/hooks.json` into this vault.
 * Naming precedent: `readMcpRegisterWith` above — writing into a file the user may hand-edit is
 * opt-in, so a missing/corrupt file or a non-boolean value all degrade to "off" rather than "on".
 */
export interface CodexOptIns {
    writeAgentsMd: boolean
    installRelayHooks: boolean
}

export async function readCodexOptIns(vault: string): Promise<CodexOptIns> {
    try {
        const res = await readSettings(vault)
        const codex = res?.data?.codex as
            { writeAgentsMd?: unknown; installRelayHooks?: unknown } | undefined
        return {
            writeAgentsMd: codex?.writeAgentsMd === true,
            installRelayHooks: codex?.installRelayHooks === true,
        }
    } catch {
        return { writeAgentsMd: false, installRelayHooks: false }
    }
}

/** Parse the `properties:` section of settings.yaml into a validation Schema,
 *  merged over the built-in properties (tags/aliases/cssclasses). */
export async function getVaultSchema(vault: string): Promise<Schema> {
    const res = await readSettings(vault)
    if (!res) return { ...BUILTIN_PROPERTIES }
    return { ...BUILTIN_PROPERTIES, ...loadRegistry(res.data.properties) }
}

/** The vault registry, the named `schemas:` and the `folderSchemas:` bindings, parsed together. */
export async function getPropertySchemaSet(
    vault: string,
): Promise<PropertySchemaSet> {
    const res = await readSettings(vault)
    return loadSchemaSet(res?.data ?? null)
}

/** What a brand-new vault's `.settings` holds: no keys at all. `.settings` is SPARSE — it carries
 *  only what the user changed, and every absent key reads as its schema default (every reader
 *  merges over DEFAULTS: serializeSettingsForFrontend, readDaemonEnabledSync, the daemon's
 *  vaultSettings.ts, …). A value equal to its default is still allowed and is never pruned once
 *  written by hand — only a whole materialized dump is, see stripMaterializedDefaults. */
export const SETTINGS_SEED = `# Only the settings you change live here; every key left out uses its default.
# Ctrl-Space lists every key with its doc and default value.
`

/** Give the vault a `.settings` file: an older layout's file moved into place (a seed beside it would
 *  hide every setting in it), else the sparse seed. No-op if present. Throws for a link that leads to
 *  no settings: a seed written there would say that the vault hides nothing. */
export async function initializeSettings(vault: string): Promise<void> {
    const lost = lostSettingsLink(vault)
    if (lost)
        throw new AppError('EINVAL', `${toPosix(lost.rel)} is a link that ${lost.problem}. Put the settings back where it leads, or remove the link`, 409)
    migrateSettingsLocation(vault)
    const full = join(vault, SETTINGS_FILE)
    if (await Bun.file(full).exists()) return
    await writeNote(vault, SETTINGS_FILE, SETTINGS_SEED)
}

function objectFields(entry: SchemaEntry): Schema | undefined {
    return typeof entry.type === 'object' && entry.type.kind === 'object'
        ? entry.type.fields
        : undefined
}

function isTokenEntry(entry: SchemaEntry): boolean {
    return typeof entry.type === 'object' && entry.type.kind === 'token'
}

function schemaLeafCount(schema: Schema): number {
    let n = 0
    for (const entry of Object.values(schema) as SchemaEntry[]) {
        if (isTokenEntry(entry)) continue // sparse overrides: no default, never part of a dump
        const fields = objectFields(entry)
        n += fields ? schemaLeafCount(fields) : 1
    }
    return n
}

/** True if `node` or anything inside it carries a comment — such a pair is the user's, not a seed. */
function hasComment(node: unknown): boolean {
    if (!isNode(node)) return false
    if (node.commentBefore || node.comment) return true
    if (isMap(node) || isSeq(node))
        return node.items.some(item =>
            isPair(item)
                ? hasComment(item.key) || hasComment(item.value)
                : hasComment(item),
        )
    return false
}

/** Defaults a materialized dump was seeded with that the schema has since replaced, by dotted path: in
 *  a dump the old value is no more the user's choice than today's default is. */
const SEEDED_DEFAULTS: Readonly<Record<string, unknown>> = {
    'ui.paletteTopOffset': '12vh',
    'appearance.uiFont': 'Monaspace Xenon',
    'appearance.proseFont': 'Libron',
    'calendar.defaultCategoryColor': '#8296C6',
}

/** Paths of every schema leaf present in `map` still at its schema default, today's or the one it was
 *  seeded with. */
function defaultLeafPaths(
    map: YAMLMap,
    schema: Schema,
    path: string[],
    out: string[][],
): string[][] {
    for (const [key, entry] of Object.entries(schema) as [
        string,
        SchemaEntry,
    ][]) {
        const pair = findPair(map, key)
        if (!pair || isTokenEntry(entry)) continue
        const fields = objectFields(entry)
        if (fields) {
            if (isMap(pair.value))
                defaultLeafPaths(
                    pair.value as YAMLMap,
                    fields,
                    [...path, key],
                    out,
                )
            continue
        }
        const value = isNode(pair.value) ? pair.value.toJSON() : pair.value
        const seeded = SEEDED_DEFAULTS[[...path, key].join('.')]
        if (
            Bun.deepEquals(value, entry.default ?? null) ||
            (seeded !== undefined && Bun.deepEquals(value, seeded))
        )
            out.push([...path, key])
    }
    return out
}

/** What an emptied section holds: nothing, and the comments it had. yaml prints an empty map as `{}`, and
 *  a line typed under `graph: {}` is a parse error; under a bare `graph:` it is a setting. */
function blankSection(map: YAMLMap): Scalar {
    const blank = new Scalar(null)
    blank.source = '' // printed as nothing, not as `null`
    blank.commentBefore = joinComments(map.commentBefore, map.comment)
    return blank
}

const joinComments = (...comments: (string | null | undefined)[]): string | undefined =>
    comments.filter(Boolean).join('\n') || undefined

/** Drop every empty map left under `map` once its leaves were stripped; one with a comment stays, blank. */
function dropEmptySections(map: YAMLMap): void {
    for (const pair of [...map.items]) {
        if (!isMap(pair.value)) continue
        dropEmptySections(pair.value as YAMLMap)
        const section = pair.value as YAMLMap
        if (section.items.length) continue
        if (hasComment(pair.key) || hasComment(section)) pair.value = blankSection(section)
        else map.items.splice(map.items.indexOf(pair), 1)
    }
}

// A file is a MATERIALIZED dump — the full-defaults file every vault was seeded with before
// `.settings` went sparse, then kept topped up by the old fillMissing — when at least this share of
// all schema leaves sit in it at exactly their default. A hand-written override file never comes
// close, so this fires once per vault: after the strip the file holds only real overrides.
const MATERIALIZED_DUMP_RATIO = 0.5

/**
 * One-time cleanup for a pre-sparse `.settings`: when the file is a materialized dump, delete every
 * leaf still at its schema default, then every section left empty. A pair carrying a comment is
 * kept (the comment is the user's), as are unknown keys and every non-default value. Returns true
 * if anything was removed. A sparse file is never touched, so a default value the user writes by
 * hand stays put.
 */
function stripMaterializedDefaults(doc: Document): boolean {
    const root = doc.contents as YAMLMap
    const paths = defaultLeafPaths(root, SETTINGS_SCHEMA, [], [])
    if (
        paths.length <
        schemaLeafCount(SETTINGS_SCHEMA) * MATERIALIZED_DUMP_RATIO
    )
        return false
    let mutated = false
    for (const path of paths) {
        const parent =
            path.length > 1 ? doc.getIn(path.slice(0, -1), true) : root
        if (!isMap(parent)) continue
        const pair = findPair(parent as YAMLMap, path[path.length - 1])
        if (!pair || hasComment(pair.key) || hasComment(pair.value)) continue
        ;(parent as YAMLMap).items.splice(
            (parent as YAMLMap).items.indexOf(pair),
            1,
        )
        mutated = true
    }
    if (mutated) {
        dropEmptySections(root)
        // the blank line that separated a stripped first section rides on the new first key
        const first = root.items[0]
        if (first && isScalar(first.key) && !first.key.commentBefore)
            first.key.spaceBefore = false
    }
    return mutated
}

// The 12 pre-ASCII-redesign theme names (6 bases × dark/`-light`), still-valid-looking
// strings that `resolveTheme()` silently falls back to `ink` for but that a saved
// `.settings` file keeps verbatim. Drives migrateLegacyAppearance below.
const LEGACY_THEME_BASES = [
    'oxide-duotone',
    'gunmetal-teal',
    'rose-gold',
    'indigo-oxide',
    'forest-oxide',
    'full-sheen',
]
const LEGACY_THEMES = new Set<string>([
    ...LEGACY_THEME_BASES,
    ...LEGACY_THEME_BASES.map(n => `${n}-light`),
])
/**
 * One-time migration for a `.settings` file saved under the pre-ASCII-redesign theme
 * system + type scale. `appearance.theme` already degrades to a schema default at READ
 * time (serializeSettingsForFrontend: an unknown enum value never overlays DEFAULTS) —
 * but the FILE keeps the stale value, and the redesign's new type-scale numbers (font
 * sizes, mono scale, sidebar width, line height) are all still schema-VALID, so they'd
 * keep winning over the new defaults forever without an explicit rewrite. The redesign
 * is a clean break, so those keys are reset outright rather than best-effort translated.
 *
 * Trigger: `appearance.theme` is one of the 12 legacy names. (This used to also trigger
 * on a legacy serif/system `appearance.editorFont` value and rewrite it to a Monaspace
 * variant — that branch is gone now that `editorFont` itself is retired: RETIRED_KEYS /
 * pruneRetiredKeys below deletes the key outright, for EVERY saved value, not just the
 * old serif/system ones. Translating it into `uiFont` here would silently override an
 * explicit `uiFont` the same file already sets, and "Lora" is a valid choice again
 * anyway — just on `proseFont`, which is never written by this migration and resolves
 * from its own schema default like any other absent key.)
 */
function migrateLegacyAppearance(doc: Document): boolean {
    const appearance = doc.getIn(['appearance'])
    if (!isMap(appearance)) return false
    const theme = doc.getIn(['appearance', 'theme'])
    const legacyTheme =
        typeof theme === 'string' && LEGACY_THEMES.has(theme)
            ? theme
            : undefined
    if (!legacyTheme) return false

    doc.setIn(
        ['appearance', 'theme'],
        legacyTheme.endsWith('-light') ? 'paper' : 'ink',
    )
    // The redesign's clean type-scale break: reset regardless of the saved value.
    const RESET_PATHS: Array<[string, string]> = [
        ['appearance', 'editorFontSize'],
        ['appearance', 'uiFontSize'],
        ['appearance', 'tabFontSize'],
        ['appearance', 'iconSize'],
        ['appearance', 'monoScale'],
        ['appearance', 'sidebarWidth'],
        ['editor', 'lineHeight'],
    ]
    // `.settings` is sparse, so "reset to default" is "remove the key".
    for (const [section, key] of RESET_PATHS) {
        const parent = doc.getIn([section], true)
        if (isMap(parent)) (parent as YAMLMap).delete(key)
    }
    dropEmptiedSections(doc, ['editor']) // lineHeight may have been its only key
    return true
}

/** The first theme names, which read as an unknown theme and so as `ink`: a vault set to `light` would
 *  open dark. Only the name changes. A theme file whose name starts that way is the user's own, and
 *  `theme: dark` may be `dark-academia` half typed: the file is left alone then. */
const FIRST_THEMES: Readonly<Record<string, string>> = { light: 'paper', dark: 'ink' }

function migrateFirstThemes(vault: string, doc: Document): boolean {
    if (!isMap(doc.getIn(['appearance']))) return false
    const theme = doc.getIn(['appearance', 'theme'])
    if (typeof theme !== 'string' || !Object.hasOwn(FIRST_THEMES, theme)) return false
    let files: string[] = []
    try {
        files = readdirSync(join(vault, THEMES_DIR))
    } catch (e) {
        // No folder: no themes of the user's own. One that cannot be read may hold them.
        const code = (e as NodeJS.ErrnoException).code
        if (code !== 'ENOENT' && code !== 'ENOTDIR') return false
    }
    if (files.some(f => f.startsWith(theme))) return false
    doc.setIn(['appearance', 'theme'], FIRST_THEMES[theme])
    return true
}

// Logo marks that left the `appearance.icon` enum. The first-run intro wrote `hopper-crystal`, then the
// default, into every vault it made, so the saved value is not a choice: the key goes, and the vault
// follows the default.
const RETIRED_ICONS: readonly string[] = ['hopper-crystal']

function dropRetiredIcon(doc: Document): boolean {
    const path = ['appearance', 'icon']
    if (!RETIRED_ICONS.includes(doc.getIn(path) as string)) return false
    if (!deleteKey(doc, path, true)) return false
    dropEmptiedSections(doc, ['appearance'])
    return true
}

// Schema keys removed from SETTINGS_SCHEMA that a persisted `.settings` may still carry from an
// older Bismuth. Each entry is a full path (section, ..., leaf key); pruneRetiredKeys below deletes
// whichever of these are still present on reconcile, so a retired key doesn't linger forever once
// nothing reads it. `appearance.editorFont` is deleted outright here, for every saved value —
// never translated into `uiFont`, since the two have always defaulted to the same thing and every
// shipped value was already a Monaspace variant (see migrateLegacyAppearance's doc comment above).
// `appearance.paletteInputFontSize` went when the search fields took their results' type size
// (ui/SearchBar.module.css's densities change padding, never text size — DESIGN.md).
const RETIRED_KEYS: readonly (readonly string[])[] = [
    ['editor', 'defaultMode'],
    ['appearance', 'editorFont'],
    ['appearance', 'paletteInputFontSize'],
    // The tint and edge of a boxed surface waiting on the user; no surface draws that box.
    ['appearance', 'tokens', 'warning-soft'],
    ['appearance', 'tokens', 'warning-edge'],
    // `daemon.home` and `daemon.autoUpdate` left the schema in 4270a076 (the daemon's machine home is
    // fixed at ~/.bismuth/daemon, and updates moved to `update.autoUpdate`) but were never listed
    // here, so they survived in every old `.settings` as unknown keys. NOT `update.autoUpdate`,
    // which is live.
    ['daemon', 'home'],
    ['daemon', 'autoUpdate'],
    // `appearance.tabFontSize` fed a `--tab-font-size` var that no stylesheet ever read; tab labels
    // are `--fs-ui` like the rest of the chrome.
    ['appearance', 'tabFontSize'],
    // The whole `terminal` section (fontSize, lineHeight): a terminal's text is a note's code
    // (--code-font-size on a --prose-row line), so it follows appearance.editorFontSize / monoScale
    // and editor.lineHeight. Its cursor keys are moved to `appearance` by renameKeys, which runs
    // before this prune.
    ['terminal'],
    // `daemon.dream` held the dream cron off on top of its own `enabled:` line; the cron's line is
    // now the one switch. reconcileSettings copies the value into dream.md before this prune.
    ['daemon', 'dream'],
    // The `srs` SM-2 keys: every review runs FSRS, which reads only `desiredRetention`.
    // `scheduler` picked between the two algorithms.
    ['srs', 'scheduler'],
    // Starting ease of a new card; the `ease` column now only seeds a card with no memory state.
    ['srs', 'baseEase'],
    // Interval multiplier on an `easy` review.
    ['srs', 'easyBonus'],
    // Interval multiplier on a `hard` review.
    ['srs', 'lapsesIntervalChange'],
    // Floor on a card's ease.
    ['srs', 'minEase'],
    // Ease change per review.
    ['srs', 'easeStep'],
    // Days until a new card rated `easy` is next due.
    ['srs', 'easyGraduatingInterval'],
    // Days until a new card rated `good` or `hard` is next due.
    ['srs', 'goodGraduatingInterval'],
    // Forces of the graph's layout and sizes of its dots. The layout runs on its own constants and is
    // rescaled to one spacing (app/src/graph/respace.ts), and a node's weight is its glyph, never a size.
    ['graph', 'repulsion'],
    ['graph', 'linkDistance'],
    ['graph', 'centering'],
    ['graph', 'nodeSize'],
    ['graph', 'nodeSizeMinMult'],
    ['graph', 'nodeSizeDegreeGain'],
    ['graph', 'nodeSizeMaxMult'],
]

/** The pair for `key` in `map`, or undefined. */
function findPair(map: YAMLMap, key: string) {
    return map.items.find(p => isScalar(p.key) && p.key.value === key)
}

/**
 * Carry a comment onto whatever now sits at `index` in `parent` after a key was
 * deleted from it — the item that shifted into the removed slot, or, if the removed
 * key was the section's last, the section key itself (found via `sectionPath`), or,
 * if it was the file's last, the end of the file. Shared by everything that takes a
 * key out, so all of it handles the "last key" edge the same way.
 */
function carryComment(
    doc: Document,
    parent: YAMLMap,
    sectionPath: readonly string[],
    index: number,
    comment: string,
) {
    const carrier = parent.items[index]
    if (carrier && isScalar(carrier.key)) {
        carrier.key.commentBefore = carrier.key.commentBefore
            ? `${comment}\n${carrier.key.commentBefore}`
            : comment
        return
    }
    if (!sectionPath.length) {
        doc.comment = joinComments(comment, doc.comment) ?? null
        return
    }
    const grandparent = doc.getIn(sectionPath.slice(0, -1), true)
    const sectionPair = isMap(grandparent)
        ? findPair(grandparent as YAMLMap, sectionPath[sectionPath.length - 1])
        : undefined
    if (sectionPair && isScalar(sectionPair.key)) {
        sectionPair.key.commentBefore = sectionPair.key.commentBefore
            ? `${comment}\n${sectionPair.key.commentBefore}`
            : comment
    }
}

// Schema keys renamed since an older Bismuth. Each entry names the OLD full path (section, ...,
// leaf key) and the new leaf key (renames are always within the same section). renameKeys below
// runs FIRST in reconcileSettings, so the strip and the migrations after it see the key under its
// current name.
const RENAMED_KEYS: readonly { from: readonly string[]; to: string }[] = [
    { from: ['appearance', 'sidebarIconFontSize'], to: 'iconSize' },
    { from: ['appearance', 'toolbarIconSize'], to: 'iconSize' },
    // A keybinding key is a command id, so a renamed command renames its keybinding key too.
    { from: ['keybindings', 'new-claude-chat'], to: 'new-chat' },
]

// Command ids renamed since an older Bismuth, OLD -> NEW. renameCommandRefs rewrites them wherever a
// `.settings` list names a command (each COMMAND_BAR_SECTIONS item's `command:` and `commands:`),
// since the schema validates those against today's catalog and an old id would fail. The matching
// `keybindings` key is a RENAMED_KEYS entry above.
const RENAMED_COMMANDS: Readonly<Record<string, string>> = {
    'new-claude-chat': 'new-chat',
    // The daemon page was a chat with the daemon, which every chat tab is.
    'open-daemon': 'new-chat',
}
const COMMAND_BAR_SECTIONS = ['toolbar', 'tabBar', 'statusBar'] as const

/** Rewrite RENAMED_COMMANDS ids in place (the scalar's value only, so comments and quoting stay).
 *  Returns true if anything was rewritten. */
function renameCommandRefs(doc: Document): boolean {
    let mutated = false
    const rename = (node: unknown) => {
        if (!isScalar(node) || typeof node.value !== 'string') return
        const next = RENAMED_COMMANDS[node.value]
        if (next === undefined) return
        node.value = next
        mutated = true
    }
    for (const section of COMMAND_BAR_SECTIONS) {
        const list = doc.getIn([section], true)
        if (!isSeq(list)) continue
        for (const item of list.items) {
            if (!isMap(item)) continue
            rename(item.get('command', true))
            const commands = item.get('commands', true)
            if (isSeq(commands)) for (const c of commands.items) rename(c)
        }
    }
    return mutated
}

/**
 * Rename any RENAMED_KEYS pair still present under its old name, in place. When only the old key
 * exists, the key scalar itself is renamed — which keeps the value, the position and the
 * `commentBefore` untouched. When BOTH the old and new key are present, the new key's value wins
 * (never overwritten) and the old pair is deleted, carrying its comment onto whichever pair
 * shifts into its slot — the same approach `pruneRetiredKeys` uses below. Returns true if
 * anything was renamed or removed.
 */
function renameKeys(doc: Document): boolean {
    let mutated = false
    for (const { from, to } of RENAMED_KEYS) {
        const sectionPath = from.slice(0, -1)
        const oldKey = from[from.length - 1]
        const parent = sectionPath.length
            ? doc.getIn(sectionPath, true)
            : doc.contents
        if (!isMap(parent)) continue
        const oldPair = findPair(parent as YAMLMap, oldKey)
        if (!oldPair) continue
        const newPair = findPair(parent as YAMLMap, to)
        if (newPair) {
            const comment = [
                isScalar(oldPair.key) ? oldPair.key.commentBefore : undefined,
                isScalar(oldPair.value) ? oldPair.value.comment : undefined,
            ]
                .filter(Boolean)
                .join('\n')
            const index = (parent as YAMLMap).items.indexOf(oldPair)
            ;(parent as YAMLMap).delete(oldKey)
            if (comment)
                carryComment(doc, parent as YAMLMap, sectionPath, index, comment)
        } else if (isScalar(oldPair.key)) {
            oldPair.key.value = to
        }
        mutated = true
    }
    return mutated
}

// Schema keys that moved to a DIFFERENT section since an older Bismuth (renameKeys handles moves
// within one section). Each entry is the OLD and NEW full path. moveKeys runs early for the same
// reason renameKeys does. The cursor trio was terminal-only until the app's cursors were
// unified onto one definition, when it became app-wide under `appearance`.
const MOVED_KEYS: readonly { from: readonly string[]; to: readonly string[] }[] = [
    { from: ['terminal', 'cursorWidth'], to: ['appearance', 'cursorWidth'] },
    { from: ['terminal', 'cursorGlideMs'], to: ['appearance', 'cursorGlideMs'] },
    {
        from: ['terminal', 'cursorBlinkSeconds'],
        to: ['appearance', 'cursorBlinkSeconds'],
    },
    // The semantic switch left the daemon: it governs vault-note search as well as memory recall.
    { from: ['daemon', 'recall', 'semantic'], to: ['embeddings', 'enabled'] },
]

/**
 * Take the key at `path` out. The comment above it is carried on (see carryComment), and with `inline`
 * so are the ones on its value. Returns whether the key was there.
 */
function deleteKey(doc: Document, path: readonly string[], inline = false): boolean {
    const sectionPath = path.slice(0, -1)
    const parent = sectionPath.length ? doc.getIn(sectionPath, true) : doc.contents
    if (!isMap(parent)) return false
    const map = parent as YAMLMap
    const pair = findPair(map, path[path.length - 1])
    if (!pair) return false
    const comment = joinComments(
        isScalar(pair.key) ? pair.key.commentBefore : undefined,
        inline && isScalar(pair.value) ? pair.value.commentBefore : undefined,
        inline && isScalar(pair.value) ? pair.value.comment : undefined,
    )
    const index = map.items.indexOf(pair)
    map.items.splice(index, 1)
    if (comment) carryComment(doc, map, sectionPath, index, comment)
    return true
}

/** Make every section on the way to a key ready to take one: a header with nothing under it, or a `{}`,
 *  becomes an empty block section, its comments kept. A missing one is left to whoever writes the key. */
function openSections(doc: Document, sectionPath: readonly string[]): void {
    const top = doc.contents
    if (isScalar(top) && top.value === null) {
        // `---` over nothing but comments: they are the file's
        doc.commentBefore = joinComments(doc.commentBefore, top.commentBefore, top.comment) ?? null
        doc.contents = null
    }
    for (let depth = 0; depth <= sectionPath.length; depth++) {
        const path = sectionPath.slice(0, depth)
        const node = depth ? doc.getIn(path, true) : doc.contents
        if (isMap(node)) {
            if (!node.items.length) node.flow = false
        } else if (depth && isScalar(node) && node.value === null) {
            const map = new YAMLMap(doc.schema)
            map.commentBefore = joinComments(node.commentBefore, node.comment)
            doc.setIn(path, map)
        }
    }
}

/** After a section lost a key, drop it when it is empty (and any ancestor that leaves empty), so no
 *  `recall: {}` husk stays behind. One that carries a comment stays as a bare header (see blankSection). */
function dropEmptiedSections(doc: Document, sectionPath: readonly string[]) {
    for (let depth = sectionPath.length; depth > 0; depth--) {
        const path = sectionPath.slice(0, depth)
        const node = doc.getIn(path, true)
        if (!isMap(node) || (node as YAMLMap).items.length) return
        // a comment on the section's KEY (`# note` above `recall:`) must survive too
        const holder = depth === 1 ? doc.contents : doc.getIn(path.slice(0, -1), true)
        const last = path[path.length - 1]
        const pair = isMap(holder)
            ? (holder as YAMLMap).items.find(
                  p => (isScalar(p.key) ? p.key.value : p.key) === last,
              )
            : undefined
        if (pair && (hasComment(pair.key) || hasComment(node))) {
            pair.value = blankSection(node as YAMLMap)
            return
        }
        doc.deleteIn(path)
    }
}

/**
 * Move any MOVED_KEYS pair still at its old path to its new one. The value node travels as-is
 * (inline comment included) and the key's `commentBefore` rides along onto the new key. When the
 * new path already holds a value, that value wins and the old pair is just deleted, its comment
 * carried onto whatever shifts into its slot — the same rule renameKeys follows. Returns true if
 * anything moved or was removed.
 */
function moveKeys(doc: Document, warn: boolean): boolean {
    let mutated = false
    for (const { from, to } of MOVED_KEYS) {
        const fromSection = from.slice(0, -1)
        const oldKey = from[from.length - 1]
        const parent = fromSection.length
            ? doc.getIn(fromSection, true)
            : doc.contents
        if (!isMap(parent)) continue
        const oldPair = findPair(parent as YAMLMap, oldKey)
        if (!oldPair) continue
        const index = (parent as YAMLMap).items.indexOf(oldPair)
        // The yaml lib hangs a comment above a section's FIRST key on the section's map, not on
        // the key, so a first-key move takes it from there or it would stay behind on the old section.
        const firstKeyComment =
            index === 0 && fromSection.length
                ? (parent as YAMLMap).commentBefore
                : undefined
        const keyComment =
            [isScalar(oldPair.key) ? oldPair.key.commentBefore : undefined, firstKeyComment]
                .filter(Boolean)
                .join('\n') || undefined
        if (firstKeyComment) (parent as YAMLMap).commentBefore = undefined
        ;(parent as YAMLMap).delete(oldKey)
        mutated = true
        if (doc.hasIn(to)) {
            const comment = [
                keyComment,
                isScalar(oldPair.value) ? oldPair.value.comment : undefined,
            ]
                .filter(Boolean)
                .join('\n')
            if (comment)
                carryComment(doc, parent as YAMLMap, fromSection, index, comment)
            dropEmptiedSections(doc, fromSection)
            continue
        }
        const toSection = to.slice(0, -1)
        openSections(doc, toSection)
        const target = doc.getIn(toSection, true)
        if (isMap(target)) {
            const pair = doc.createPair(to[to.length - 1], oldPair.value)
            if (keyComment && isScalar(pair.key))
                pair.key.commentBefore = keyComment
            ;(target as YAMLMap).items.push(pair)
        } else {
            // A section that exists but is not a map (`embeddings:` null, or a scalar) cannot
            // take a child: swap it for an empty map so setIn has a collection to write into.
            if (doc.hasIn(toSection)) {
                const discarded = doc.getIn(toSection)
                if (warn && discarded !== null && discarded !== undefined)
                    console.warn(
                        `[settings] ${toSection.join('.')} held ${JSON.stringify(discarded)}, not a section: replaced by a section holding ${to[to.length - 1]}`,
                    )
                doc.setIn(toSection, doc.createNode({}))
            }
            doc.setIn(to, oldPair.value)
            // The destination section did not exist, or was just replaced by an empty map, so setIn
            // created the key:
            const created = doc.getIn(toSection, true)
            const newPair = isMap(created)
                ? (created as YAMLMap).items.find(
                      p => (isScalar(p.key) ? p.key.value : p.key) === to[to.length - 1],
                  )
                : undefined
            if (keyComment && newPair) {
                // setIn writes a bare string key; a comment needs a Scalar to sit on.
                const scalarKey = doc.createNode(to[to.length - 1])
                scalarKey.commentBefore = keyComment
                newPair.key = scalarKey
            } else if (keyComment)
                carryComment(doc, parent as YAMLMap, fromSection, index, keyComment)
        }
        dropEmptiedSections(doc, fromSection)
    }
    return mutated
}

/** Whether `daemon.dream` is on in `doc` and the dream cron has no switch yet to hold that, as while a link keeps its
 *  folder closed. The setting waits until it has. */
const owesDream = (vault: string, doc: Document): boolean =>
    doc.getIn(['daemon', 'dream']) === true && !isDreamSwitchKept(join(vault, '.daemon'))

/**
 * Delete any RETIRED_KEYS pair still present in `doc`. A hand-written comment sitting directly
 * above a removed key is not dropped with it: it is carried onto the key that now takes its place
 * in the section, or — if the removed key was the section's last — onto the section itself, or — if it was the
 * file's last — to the end of the file, so it
 * still survives the rewrite (reconcile's "unknown keys are never touched" doesn't apply here,
 * since a retired key is a KNOWN key this era's schema deliberately no longer has). Returns true if
 * anything was removed. `isDreamOwed` keeps `daemon.dream`: its value is nowhere else yet.
 */
function pruneRetiredKeys(doc: Document, isDreamOwed: boolean): boolean {
    let mutated = false
    for (const path of RETIRED_KEYS) {
        if (isDreamOwed && path.join('.') === 'daemon.dream') continue
        if (!deleteKey(doc, path, true)) continue
        dropEmptiedSections(doc, path.slice(0, -1))
        mutated = true
    }
    return mutated
}

/**
 * The dotted paths of RETIRED_KEYS still present in `<vault>/.settings` — what the next
 * `reconcileSettings` would delete. Read-only and never throws: a missing, directory-shaped or
 * unparseable file reports nothing, the same files reconcile itself leaves alone.
 */
export function retiredKeysPresent(vault: string): string[] {
    let doc: Document
    try {
        doc = parseDocument(readPlainSync(join(vault, SETTINGS_FILE)))
    } catch {
        return []
    }
    if (doc.errors.length || !isMap(doc.contents)) return []
    // it stays while the crons are closed
    const isDreamHeld = owesDream(vault, doc) && !isOwnCrons(join(vault, '.daemon'))
    return RETIRED_KEYS.filter(path => {
        if (isDreamHeld && path.join('.') === 'daemon.dream') return false
        const parent = path.length > 1 ? doc.getIn(path.slice(0, -1), true) : doc.contents
        return isMap(parent) && !!findPair(parent as YAMLMap, path[path.length - 1])
    }).map(path => path.join('.'))
}

/**
 * On open: migrate renamed/moved/retired keys and, once, strip a pre-sparse materialized dump down
 * to its real overrides — preserving comments, key order, user values and unknown keys. Missing
 * keys are NEVER filled in: `.settings` is sparse and every absent key reads as its schema default.
 * Absent file → write the sparse seed. Corrupt/empty file, or a link to nothing → left untouched. Writes only when
 * something actually changed, so a settled file produces no spurious write / SSE churn.
 *
 * Returns whether it actually wrote `.settings` — callers that self-write-mark this path
 * (server.ts's boot call) use it to unmark/not-rearm the mark on a no-op run, so a real external
 * `.settings` edit landing in that window isn't mistaken for this call's own (nonexistent) echo.
 */
export async function reconcileSettings(vault: string): Promise<boolean> {
    // A settled file takes no hold: a lock file made while the server's watch is starting reads to it
    // as a lost file, and every boot would refetch everything.
    if (!(await reconcilePass(vault, false))) return false
    return holdSettings(vault, () => reconcilePass(vault, true))
}

/** Moves each key typed into `.settings` to the machine folder (settingsKeys.ts), and changes nothing else. True when it
 *  wrote the file. */
export async function stowKeysInFile(vault: string): Promise<boolean> {
    const pass = async (write: boolean): Promise<boolean> => {
        if (lostSettingsLink(vault) || !(await Bun.file(join(vault, SETTINGS_FILE)).exists())) return false
        const raw = await readNote(vault, SETTINGS_FILE)
        const doc = parseDocument(raw)
        if (doc.errors.length || !isMap(doc.contents)) return false
        const { paths: stowed } = stowKeys(vault, doc, write)
        if (stowed.length === 0 || !write) return stowed.length > 0
        const text = stowedText(raw, doc, stowed) ?? settledText(doc)
        // a save of the person's editor meanwhile stays, and is looked at in its turn
        if (text === null || (await readNote(vault, SETTINGS_FILE)) !== raw) return false
        await writeNote(vault, SETTINGS_FILE, text)
        return true
    }
    // a file with none takes no hold, as in `reconcileSettings`
    return (await pass(false)) && holdSettings(vault, () => pass(true))
}

/** The text of a changed file. A file left with no key keeps only its comments: a bare `{}` would make
 *  the next line typed under it a parse error. Null when the document cannot be written, as when a
 *  removed key held the anchor another key points at: that file stays as the user wrote it. */
function settledText(doc: Document): string | null {
    try {
        const text = doc.toString({ flowCollectionPadding: false })
        if (!isMap(doc.contents) || doc.contents.items.length) return text
        // `---`, `...` and `%YAML` go with the `{}`: on their own they read as a null document, which no
        // later write can add a key to.
        const kept = text
            .split('\n')
            .map(line => line.replace(/^\{\}\s+(?=#)/, '')) // `{} # a comment that was beside the last key`
            .filter(line => !line.trim() || line.startsWith('#'))
            .join('\n')
        return kept.trim() ? kept : SETTINGS_SEED
    } catch {
        return null
    }
}

/** The code of the error a writer throws when `.settings` is not something a key can be written into. */
export const SETTINGS_BROKEN = 'SETTINGS_BROKEN'

/** The code of the error a writer throws for a change that is not an agent's to make (settingsGuard.ts). */
export const SETTINGS_REFUSED = 'SETTINGS_REFUSED'

/** For work that goes on without its settings write: only a broken `.settings`, or a write that an agent may not make, is
 *  let through. */
export function ignoreBrokenSettings(e: unknown): void {
    if (!(e instanceof AppError && (e.code === SETTINGS_BROKEN || e.code === SETTINGS_REFUSED))) throw e
    console.error(`[settings] ${e.message}`)
}

/** Whom a writer writes for. `asAgent` says it where the process does not: the app writes what an agent's `bismuth` asks
 *  of it, or what the person sets. */
export type SettingsWriter = {
    asAgent?: boolean
    /** The person changed no address: one that differs from what is there is somebody else's change, and takes no key along. */
    keepsAddresses?: boolean
}

/** A process that works for an agent: stamped with an agent channel (`cliIsAgentHand`, named here so that the daemon does
 *  not take in the CLI gate), or one whose writes are checked. */
const isAgentProcess = (): boolean =>
    !!process.env.BISMUTH_AGENT_CHANNEL?.trim() || !!process.env.BISMUTH_MCP_CHANNEL || worksForAgent()

/** Throws for a change of `.settings` from `before` to `after` that an agent may not make. */
function checkChange(vault: string, before: string, after: string, { asAgent = isAgentProcess() }: SettingsWriter): void {
    const reason = asAgent ? settingsChangeRefusal(vault, before, after) : undefined
    if (reason !== undefined) throw new AppError(SETTINGS_REFUSED, reason, 403)
}

/** The text never quotes the file, which may name hidden folders. */
const brokenSettings = (what: string): AppError =>
    new AppError(SETTINGS_BROKEN, `nothing was saved: ${what}. Fix ${SETTINGS_FILE}, then try again`, 409)

/** `.settings` parsed for a change under `sectionPath`. Throws, and so leaves the file as the user has it, when it
 *  has a YAML error or its top level is a list or a single value, which hold no keys. */
function editableSettings(raw: string, sectionPath: readonly string[]): Document {
    const doc = parseDocument(raw) as Document
    if (doc.errors.length) {
        const line = yamlErrorLine(doc.errors[0], raw)
        throw brokenSettings(`${SETTINGS_FILE} has a YAML error${line ? ` at or before line ${line}` : ''}`)
    }
    try {
        doc.toJS()
    } catch {
        // an alias to an anchor that is not there parses, and then reads as an error everywhere
        throw brokenSettings(`${SETTINGS_FILE} has a YAML error`)
    }
    openSections(doc, sectionPath)
    if (isSeq(doc.contents))
        throw brokenSettings(`the top level of ${SETTINGS_FILE} is a list, where every line should be "name: value" with no "- " before it`)
    if (doc.contents && !isMap(doc.contents))
        throw brokenSettings(`the top level of ${SETTINGS_FILE} is a single value, where every line should be "name: value"`)
    return doc
}

const notASection = (path: readonly string[]): AppError =>
    brokenSettings(`"${path.join('.')}" in ${SETTINGS_FILE} does not hold "name: value" lines`)

/** Puts what an alias at the top-level `key` stands for in its place: edited, it would change the key it points at. */
function expandAlias(doc: Document, key: string): void {
    const node = doc.get(key, true)
    if (isAlias(node)) doc.set(key, doc.createNode(node.toJS(doc)))
}

/** Set the value at `path`. Throws when a key on the way holds something that takes no key. */
function setKey(doc: Document, path: readonly string[], value: unknown): void {
    try {
        doc.setIn(path, value)
    } catch {
        throw notASection(path.slice(0, -1))
    }
}

/** Why these settings and icons cannot be written into the text `raw`, or null when they can. */
export function settingsRefusal(
    raw: string,
    settings: { path: string[]; value: unknown }[],
    icons: { folder: string; icon: string }[],
): string | null {
    try {
        setKeys(editableSettings(raw, []), settings, icons)
        return null
    } catch (e) {
        if (e instanceof AppError && e.code === SETTINGS_BROKEN) return e.message
        throw e
    }
}

function setKeys(
    doc: Document,
    settings: { path: string[]; value: unknown }[],
    icons: { folder: string; icon: string }[],
): void {
    for (const { path, value } of [...settings, ...icons.map(({ folder, icon }) => ({ path: ['folderIcons', folder], value: icon }))]) {
        openSections(doc, path.slice(0, -1))
        setKey(doc, path, value)
    }
}

const pointedAt = (): AppError =>
    new AppError('EINVAL', `${SETTINGS_FILE} cannot be changed here: another key points at this one`, 400)

/** Write a changed document over `before`; one that cannot be written throws, and the file stays as it was. */
async function writeSettled(vault: string, doc: Document, before: string, writer: SettingsWriter = {}): Promise<void> {
    const text = settledText(doc)
    if (text === null) throw pointedAt()
    // text nothing can read would leave what the vault hides untold
    if (parseDocument(text).errors.length) throw new AppError('EINVAL', `nothing was saved: ${SETTINGS_FILE} could not be read back with this change`, 409)
    checkChange(vault, before, text, writer)
    // the check can look through the whole vault: a save of the person's editor meanwhile stays
    const now = await readNote(vault, SETTINGS_FILE).catch(() => before)
    if (now !== before) throw new AppError('EBUSY', `nothing was saved: ${SETTINGS_FILE} was changed by another program at the same time. Try again`, 409)
    await writeNote(vault, SETTINGS_FILE, text)
}

/** Whether the setting at `path` can hold a key or the address of one. A change of another leaves a key that is being typed
 *  where it is. */
const holdsKeys = (path: readonly string[]): boolean => KEYED_ENTRIES.some(e => e.path[0] === path[0])

/** Has the machine folder hold the keys of `doc`, which the person changed from `was`, before it is written. What it answers
 *  with is for a write that failed. */
function keepKeys(vault: string, doc: Document, was: unknown): () => void {
    const { paths, undo } = stowKeys(vault, doc, true)
    carryKeys(vault, was, doc.toJS(), paths)
    return undo
}

/** {@link reconcileSettings} without the hold. `write: false` only answers whether it would write. */
async function reconcilePass(vault: string, write: boolean): Promise<boolean> {
    migrateSettingsLocation(vault) // move a legacy root settings.yaml into .settings/ (idempotent)
    const full = join(vault, SETTINGS_FILE)
    if (lostSettingsLink(vault)) return false
    if (!(await Bun.file(full).exists())) {
        if (write) await initializeSettings(vault)
        return true
    }
    const raw = await readNote(vault, SETTINGS_FILE)
    let doc: Document
    try {
        doc = parseDocument(raw)
        if (doc.errors.length) return false // corrupt — leave the file for the user to fix
    } catch {
        return false
    }
    if (!isMap(doc.contents)) return false // empty/scalar/corrupt — leave alone
    // the move below would put a section in place of a list the person wrote: theirs to fix
    if (MOVED_KEYS.some(({ from, to }) => doc.hasIn(from) && isSeq(doc.getIn(to.slice(0, -1))))) return false
    const renamed = renameKeys(doc) // first, so everything after sees current key names
    const moved = moveKeys(doc, write) // same ordering constraint as renameKeys
    const renamedCommands = renameCommandRefs(doc)
    const migratedAppearance = migrateLegacyAppearance(doc) || migrateFirstThemes(vault, doc)
    // Before the prune drops daemon.dream: its value moves into the dream cron's own switch.
    migrateDreamSwitch(join(vault, '.daemon'), doc.getIn(['daemon', 'dream']) === true)
    const pruned = [dropRetiredIcon(doc), pruneRetiredKeys(doc, owesDream(vault, doc))].some(Boolean)
    const stripped = stripMaterializedDefaults(doc) // last: counts the migrated values as they now are
    const isMigrated = renamed || moved || renamedCommands || migratedAppearance || pruned || stripped
    if (isMigrated) {
        const text = settledText(doc)
        if (text === null) return false
        if (write) await writeNote(vault, SETTINGS_FILE, text)
        return true
    }
    return false
}

/**
 * Merge a single value at `path` into settings.yaml in place, preserving every
 * other key, all comments, and key order. Reconciles first so the file exists and
 * its keys are current. This is the backend's single write path for settings, so a
 * frontend toggle can never clobber comments or the `properties:` registry.
 *
 * The read and the write are one hold on the file (see {@link holdSettings}). A file that cannot take the key stays
 * as it is, and this throws {@link SETTINGS_BROKEN}.
 */
export async function setSettingInFile(
    vault: string,
    path: string[],
    value: unknown,
    writer: SettingsWriter = {},
): Promise<void> {
    if (!path.length) return
    await holdSettings(vault, async () => {
        await initializeSettings(vault)
        await reconcilePass(vault, true) // ensure its keys are current
        const before = await readNote(vault, SETTINGS_FILE)
        const doc = editableSettings(before, path.slice(0, -1))
        // a scalar `mods:` cannot take a child key: replace it with an empty map
        if (path[0] === 'mods' && path.length > 1) {
            expandAlias(doc, 'mods')
            if (isScalar(doc.get('mods', true))) doc.set('mods', doc.createNode({}))
        }
        // who writes back what they read has the stand-in for a key, not one that is still typed out there
        const isAgent = writer.asAgent ?? isAgentProcess()
        // and an entry they write back can have no id to know it by, but has the address that its key is kept for
        const isKeyed = !isAgent && holdsKeys(path)
        const first = isKeyed ? stowKeys(vault, doc, true) : undefined
        const was: unknown = doc.toJS()
        setKey(doc, path, keepSecrets(path, value, was, isAgent))
        const undo = isKeyed ? keepKeys(vault, doc, writer.keepsAddresses ? {} : was) : undefined
        await writeSettled(vault, doc, before, writer).catch(e => {
            undo?.()
            first?.undo()
            throw e
        })
    })
}

/** {@link setSettingInFile} and {@link setFolderIcon} for several at once, as one write under one hold. `start` runs
 *  before the first change to the file, and what it returns when the file is written, or the write failed: nobody else
 *  writes the settings in between. */
export async function setSettingsInFile(
    vault: string,
    settings: { path: string[]; value: unknown }[],
    icons: { folder: string; icon: string }[],
    start: () => () => void,
): Promise<void> {
    if (settings.length === 0 && icons.length === 0) return
    await holdSettings(vault, async () => {
        const done = start()
        try {
            await initializeSettings(vault)
            await reconcilePass(vault, true)
            const before = await readNote(vault, SETTINGS_FILE)
            const doc = editableSettings(before, [])
            const was: unknown = doc.toJS()
            setKeys(doc, settings, icons)
            const undo = settings.some(s => holdsKeys(s.path)) ? keepKeys(vault, doc, was) : undefined
            await writeSettled(vault, doc, before).catch(e => {
                undo?.()
                throw e
            })
        } finally {
            done()
        }
    })
}

/** Runs `work` while nobody else writes the settings of `vault`. */
export const withSettingsHeld = <T>(vault: string, work: () => T): Promise<T> => holdSettings(vault, async () => work())

/**
 * Remove the key at `path` from settings.yaml, and any parent map it empties (an emptied map is its
 * default, so the sparse file drops it). Comments stay: the one above the key moves on, and an emptied
 * section that has one keeps its header. A missing key or file is a no-op; a broken file throws {@link SETTINGS_BROKEN}.
 * True when a key was removed.
 */
export async function unsetSettingInFile(
    vault: string,
    path: string[],
    writer: SettingsWriter = {},
): Promise<boolean> {
    if (!path.length) return false
    return holdSettings(vault, async () => {
        migrateSettingsLocation(vault) // the file the settings are read from, as for a set
        if (!(await Bun.file(join(vault, SETTINGS_FILE)).exists()) || lostSettingsLink(vault)) return false
        const before = await readNote(vault, SETTINGS_FILE)
        const doc = editableSettings(before, [])
        const was: unknown = doc.toJS()
        if (!deleteKey(doc, path)) return false
        dropEmptiedSections(doc, path.slice(0, -1))
        if (!(writer.asAgent ?? isAgentProcess()) && !writer.keepsAddresses && holdsKeys(path)) carryKeys(vault, was, doc.toJS())
        await writeSettled(vault, doc, before, writer)
        return true
    })
}

/**
 * Merge the settings.yaml file over DEFAULTS via a per-key typeof check, so a
 * corrupt/partial file degrades to defaults. The `properties` registry is
 * delivered separately (GET /schema) and excluded here. The pure merge lives in
 * settingsSerialize.ts (shared with the in-process iPad backend); this is its Bun wrapper. `served` may
 * stand an earlier text in for the file's (`keepLastGood`).
 */
export async function serializeSettingsForFrontend(
    vault: string,
    served: (raw: string | null) => string | null = raw => raw,
): Promise<Record<string, unknown>> {
    const res = await readSettings(vault)
    return serializeSettingsFromText(
        served(res?.raw ?? null),
        (await listCustomThemes(vault)).filter(t => t.theme).map(t => t.name),
    )
}

/** Read the dailyNotes config from settings.yaml. Absent file → seeded default. */
export async function readDailyNotes(
    vault: string,
): Promise<DailyNoteConfig[]> {
    const res = await readSettings(vault)
    return readDailyNotesFrom(res?.data ?? {})
}

/**
 * Shared read-modify-write skeleton behind setFolderIcon and setFolderVisibility: hold the file,
 * ensure a settings.yaml exists, parse it, ensure a top-level YAMLMap node at `mapKey`, then set
 * `entryKey` to `nextValue` or delete it when `nextValue` is undefined.
 *
 * Throws {@link SETTINGS_BROKEN} when the file, or what it holds at `mapKey`, cannot take an entry: it is left
 * untouched rather than clobbered.
 */
async function mutateSettingsStringMap(
    vault: string,
    mapKey: string,
    entryKey: string,
    nextValue: string | undefined,
    writer: SettingsWriter = {},
): Promise<void> {
    return mutateSettingsStringMapMany(vault, mapKey, [[entryKey, nextValue]], undefined, writer)
}

/** {@link mutateSettingsStringMap} for several entries in one read-modify-write. */
async function mutateSettingsStringMapMany(
    vault: string,
    mapKey: string,
    changes:
        | readonly (readonly [string, string | undefined])[]
        | ((keys: string[]) => readonly (readonly [string, string | undefined])[]),
    /** Entries that take another key, value and comment kept, given the map as it stands; before `changes`. */
    renames: (entries: Readonly<Record<string, unknown>>) => readonly (readonly [string, string])[] = () => [],
    writer: SettingsWriter = {},
): Promise<void> {
    return holdSettings(vault, async () => {
        await initializeSettings(vault) // no-op if present; guarantees a file to edit
        const raw = await readNote(vault, SETTINGS_FILE)
        const doc = editableSettings(raw, [mapKey])
        const others = (d: Document) => ({ ...(d.toJS() as Record<string, unknown> | null), [mapKey]: undefined })
        const before = others(doc)
        doc.contents ??= new YAMLMap()
        const there = doc.getIn([mapKey], true)
        if (there === undefined) doc.setIn([mapKey], new YAMLMap())
        expandAlias(doc, mapKey)
        const map = doc.getIn([mapKey])
        if (!isMap(map)) throw notASection([mapKey])
        for (const it of map.items) {
            // a change to the entry an alias points at would change this one too, and lift the rule of another folder
            if (isAlias(it.value)) it.value = doc.createNode(it.value.toJS(doc))
        }
        const nameOf = (it: Pair): string => String(isScalar(it.key) ? it.key.value : it.key)
        const keys = map.items.map(nameOf)
        for (const [oldKey, newKey] of renames(map.toJS(doc) as Record<string, unknown>)) {
            const entry = map.items.findLast(it => nameOf(it) === oldKey)
            if (!entry || !isScalar(entry.key)) continue
            map.items = map.items.filter(it => it === entry || (nameOf(it) !== oldKey && nameOf(it) !== newKey))
            entry.key.value = newKey
        }
        for (const [entryKey, nextValue] of typeof changes === 'function' ? changes(keys) : changes) {
            // a folder named `2024` is a number to YAML, and may stand beside `"2024"`: readers take the last one
            const entry = map.items.findLast(it => nameOf(it) === entryKey)
            map.items = map.items.filter(it => it === entry || nameOf(it) !== entryKey)
            if (entry && isScalar(entry.key)) entry.key.value = entryKey
            if (nextValue !== undefined) map.set(entryKey, nextValue)
            else deleteKey(doc, [mapKey, entryKey])
        }
        // sparse: an emptied map is its default ({}), so the key goes too
        dropEmptiedSections(doc, [mapKey])
        // a key elsewhere that points at a changed entry would change with it
        const text = settledText(doc)
        if (text === null || !Bun.deepEquals(others(parseDocument(text) as Document), before)) throw pointedAt()
        await writeSettled(vault, doc, raw, writer)
    })
}

/**
 * Set or clear a folder's icon and persist settings.yaml in place.
 * A non-empty icon sets folderIcons[path]; an empty/missing icon deletes it.
 * Initializes a fresh settings.yaml first if none exists, then edits only the
 * folderIcons node via the YAML CST so the rest of the file is preserved.
 */
export async function setFolderIcon(
    vault: string,
    path: string,
    icon: string | null | undefined,
    writer: SettingsWriter = {},
): Promise<void> {
    await mutateSettingsStringMap(
        vault,
        'folderIcons',
        path,
        icon && icon.length > 0 ? icon : undefined,
        writer,
    )
}

/** Give a file that holds no properties a theme of its own, or none (null), in settings.yaml's
 *  `fileThemes` map. The theme of any other file is its `theme` property (noteEdits.ts). */
export async function setFileTheme(vault: string, path: string, theme: string | null, writer: SettingsWriter = {}): Promise<void> {
    if (hasThemeProperty(path)) throw new AppError('EINVAL', `the theme of ${path} is its \`theme\` property`, 400)
    await mutateSettingsStringMap(vault, 'fileThemes', path, theme || undefined, writer)
}

/** Have the `fileThemes` entries of the file or folder `from` follow it to `to`. False, with nothing
 *  written, when it has none. */
export async function carryFileThemes(vault: string, from: string, to: string): Promise<boolean> {
    const themes = readFileThemesFrom((await readSettings(vault))?.data ?? {})
    if (!movedThemePaths(themes, from, to).length) return false
    // the move's bookkeeping, not a change of a setting: it goes on where the person locked them
    await mutateSettingsStringMapMany(
        vault,
        'fileThemes',
        [],
        entries => movedThemePaths(readFileThemesFrom({ fileThemes: entries }), from, to),
        { asAgent: false },
    )
    return true
}

/**
 * Set or clear a folder's AI visibility and persist settings.yaml in place.
 * A recognized value ("chat-only"/"hidden") sets folderVisibility[path]; anything
 * else (including "all"/null/undefined) deletes it — same shape as setFolderIcon,
 * restricted to the two-literal union.
 */
export async function setFolderVisibility(
    vault: string,
    path: string,
    visibility: 'chat-only' | 'hidden' | null | undefined,
    writer: SettingsWriter = {},
): Promise<void> {
    // Normalize the key so a trailing-slash path (shell/CLI tab-completion) actually enforces.
    const key = normalizeFolderKey(path)
    // Under the disk's name fold, rules naming the same folder in another spelling (case, Unicode
    // form, a trailing slash) go in the same write, so the folder is left with one rule, or none.
    await mutateSettingsStringMapMany(
        vault,
        'folderVisibility',
        keys => [
            ...keys.filter(k => k !== key && isSameFolder(vault, normalizeFolderKey(k), key)).map(k => [k, undefined] as const),
            [key, visibility === 'chat-only' || visibility === 'hidden' ? visibility : undefined],
        ],
        undefined,
        writer,
    )
}

/**
 * Set or clear chats' AI visibility in settings.yaml's `chatVisibility` map, in one write. A key is a
 * session id or `default`; a level sets it and `undefined` deletes it.
 */
export async function setChatVisibilityEntries(
    vault: string,
    changes: readonly (readonly [
        string,
        'all' | 'chat-only' | 'hidden' | undefined,
    ])[],
    writer: SettingsWriter = {},
): Promise<void> {
    await mutateSettingsStringMapMany(vault, 'chatVisibility', changes, undefined, writer)
}

// The typed, file-merged-over-defaults config the backend reads at runtime (layout
// forces, file-watch debounce, SRS scheduler, …). Same merge as the frontend feed,
// just named + typed for backend consumers. Only the sections the backend actually
// reads are typed here; the full shape is the schema-derived DEFAULTS. The `srs`
// section is an identity match for SrsConfig (see scheduler.ts).
export interface AppConfig {
    server: { fileWatchDebounceMs: number; sseHeartbeatMs: number }
    daemon: { enabled: boolean; inboxRetentionDays: number }
    templates?: { folder: string }
    jot?: { note: string; dateTime: boolean; separateNotes: boolean; folder: string }
    srs: SrsConfig
    googleCalendar?: {
        enabled: boolean
        calendarId: string
        basePath: string
        conflictPolicy: 'lastWriteWins' | 'googleWins' | 'bismuthWins'
        syncIntervalMinutes: number
        timeZone: string
    }
    // Other schema sections (graph, appearance, ui, …) are present at runtime but
    // not read by the backend; expose them loosely so callers can reach them.
    [section: string]: unknown
}

/** Load the backend runtime config (settings.yaml merged over DEFAULTS). */
export async function loadAppConfig(vault: string): Promise<AppConfig> {
    return (await serializeSettingsForFrontend(vault)) as unknown as AppConfig
}
