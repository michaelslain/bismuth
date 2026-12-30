// Note creation + templates + daily note commands for the `bismuth` CLI.
// All mutations call core functions directly (no HTTP server); the app's file
// watcher picks up the change live.
import type { CommandMap } from '../types'
import { flag, bool, positionals, requireVault, out, fail } from '../args'
import {
    createEntry,
    listTemplates,
    readNote,
    writeNote,
} from '../../../core/src/files'
import { holdNote } from '../../../core/src/noteWriteLock'
import { appendJot, readJotConfig, resolveJotNote, saveJotNote } from '../../../core/src/jot'
import { noteStem } from '../../../core/src/pathUtils'
import {
    findNoteTemplate,
    missingNoteTemplates,
    templateNameKey,
} from '../../../core/src/noteTemplates'
import { expandTemplate } from '../../../core/src/templates'
import {
    dailyNotePath,
    dailyNoteContent,
    type DailyNoteConfig,
} from '../../../core/src/dailyNote'
import { readDailyNotes, loadAppConfig } from '../../../core/src/settings'
import {
    agentChannel,
    agentDenyEntries,
    filterByPath,
    folderRestricted,
    isDeniedPath,
} from '../../../core/src/visibilityFilter'
import { aiLinesOf } from '../../../core/src/aiLines/spans'
import { clearAiLines, isMarkable, readLedger } from '../../../core/src/aiLines/store'
import { worksForAgent } from '../../../core/src/outsideWrite'
import { normalizeVaultRel } from '../../../core/src/writeGate'
import { noteOwn } from '../noteOwn'
import { requireVisibleFile } from '../requireVisibleFile'
import { dirname } from 'node:path'

/** Expand `raw` (now + title derived from `rel`) and write the result to `rel`. Shared by every way
 *  `note new` picks a template: a vault file, a ready-made one, the vault's default. */
async function writeFromTemplate(
    vault: string,
    raw: string,
    rel: string,
): Promise<void> {
    const { text } = expandTemplate(raw, {
        now: new Date(),
        title: noteStem(rel),
    })
    await writeNote(vault, rel, text)
    noteOwn(vault, rel, text)
}

/** `--template-folder`, else the vault's `.settings` `templates.folder` (schema default `Templates`). */
async function templateFolder(vault: string, args: string[]): Promise<string> {
    return (
        flag(args, 'template-folder') ??
        (await loadAppConfig(vault)).templates?.folder ??
        'Templates'
    )
}

export const commands: CommandMap = {
    'note check': {
        summary:
            'Check a page (a note built from columns, query blocks, plots, buttons and other parts): name each part that does not draw, and each colour, font or size that does not follow the theme, with its line; exits 1 on any error',
        usage: '<note> [--vault <dir>] [--pretty]',
        args: { positionals: ['path'], flags: { vault: 'value', pretty: 'bool' } },
        async run(args) {
            const vault = requireVault(args)
            const [given] = positionals(args)
            if (!given) fail(`usage: note check ${commands['note check'].usage}`)
            const path = /\.md$/i.test(given) ? given : `${given}.md`
            requireVisibleFile(vault, await agentDenyEntries(vault), path, 'note check')
            const { checkPage } = await import('../pageCheck')
            const { parts, errors, warnings } = await checkPage(vault, path, await readNote(vault, path))
            out({ ok: errors.length === 0, path, parts, errors, warnings }, args)
            if (errors.length) process.exitCode = 1
        },
    },
    'note ai-lines': {
        summary: 'List the lines of a note that ai wrote, with who and when; --clear takes the marks away (the person only)',
        usage: '<note> [--clear [--line <n>]] [--vault <dir>] [--pretty]',
        async run(args) {
            const vault = requireVault(args)
            const [given] = positionals(args)
            if (!given) fail(`usage: note ai-lines ${commands['note ai-lines'].usage}`)
            const path = normalizeVaultRel(/\.md$/i.test(given) ? given : `${given}.md`)
            requireVisibleFile(vault, await agentDenyEntries(vault), path, 'note ai-lines')
            const text = await readNote(vault, path)
            if (bool(args, 'clear')) {
                if (worksForAgent()) fail('refused: only the person takes the marks of ai lines away')
                const line = flag(args, 'line')
                const n = Number(line)
                if ((line === undefined && args.includes('--line')) || (line !== undefined && !(Number.isInteger(n) && n > 0))) fail('note ai-lines: --line is a line number, counted from 1')
                clearAiLines(vault, path, text, line === undefined ? undefined : [n])
            }
            const lines = isMarkable(path) ? aiLinesOf(readLedger(vault, path), text) : []
            out({ path, lines: lines.map(({ line, source }) => ({ line, ...source })) }, args)
        },
    },
    'note new': {
        summary: 'Create a new note, optionally from a template',
        usage: '<path> [--template NAME] [--no-template]',
        async run(args) {
            const vault = requireVault(args)
            const [path] = positionals(args)
            if (!path) fail('note new: <path> required')
            const rel = path.endsWith('.md') ? path : `${path}.md`

            // Fail closed: throws when visibility is undeterminable ([] = the owner).
            const entries = await agentDenyEntries(vault)

            // An agent may not create inside a hidden folder or at a hidden path. Checked BEFORE the
            // exists check so `already exists` can never answer for a note the agent cannot see.
            const channel = agentChannel()
            if (
                channel &&
                (isDeniedPath(entries, rel) ||
                    (await folderRestricted(vault, channel))(dirname(rel)))
            )
                fail('refused: that path is not visible to this agent')

            // Resolve which template (if any) this note is made from BEFORE creating anything, so a
            // refusal leaves no empty note behind.
            let templateRaw: string | undefined
            const templateName = flag(args, 'template')
            if (templateName) {
                const folder = await templateFolder(vault, args)
                const templates = await listTemplates(vault, folder)
                // Only visible templates are looked at, so for an agent a hidden one answers exactly as
                // a missing one does: the ready-made template of that name, or the refusal.
                const own = filterByPath(templates, entries, t => t.path)
                // A vault's `Book Template` is its Book, so it wins over the ready-made one.
                const match =
                    own.find(t => t.name === templateName || t.path === templateName) ??
                    own.find(
                        t => templateNameKey(t.name) === templateNameKey(templateName),
                    )
                const readyMade = match ? undefined : findNoteTemplate(templateName)
                if (!match && !readyMade)
                    fail(
                        agentChannel()
                            ? 'refused: that template is not visible to this agent'
                            : `note new: template not found: ${templateName}`,
                    )
                templateRaw = match
                    ? await readNote(vault, match.path)
                    : readyMade!.body
            } else if (!bool(args, 'no-template')) {
                // No explicit --template: fall back to the vault's configured default
                // (settings.templates.newNote), mirroring the app's FileTree "New File" action.
                const templatesCfg:
                    { folder?: string; newNote?: string } | undefined = (
                    await loadAppConfig(vault)
                ).templates
                const def = templatesCfg?.newNote
                if (def && isDeniedPath(entries, def)) {
                    // Not an error: the agent asked for a plain note. Never name the template.
                    console.error(
                        'warning: the default new-note template is not visible to this agent; created a blank note',
                    )
                } else if (
                    def &&
                    (await Bun.file(`${vault}/${def}`).exists())
                ) {
                    templateRaw = await readNote(vault, def)
                }
            }

            await holdNote(vault, rel, async () => {
                createEntry(vault, rel, 'file')
                noteOwn(vault, rel, '')
                if (templateRaw) await writeFromTemplate(vault, templateRaw, rel)
            })

            out({ path: rel, created: true }, args)
        },
    },

    jot: {
        summary: 'Bismuth Jots: file a thought, as a bullet at the end of the jot note or as its own note in the jot folder (jot.separateNotes)',
        usage: '<text>',
        async run(args) {
            const vault = requireVault(args)
            const text = positionals(args).join(' ').trim()
            if (!text) fail('jot: <text> required')

            const jot = await readJotConfig(vault)
            const at = jot.dateTime ? new Date() : undefined
            if (jot.separateNotes) {
                // Refuses an agent a folder it cannot see.
                out({ path: await saveJotNote(vault, jot.folder, text, at) }, args)
                return
            }

            // Fail closed: throws when visibility is undeterminable ([] = the owner).
            const entries = await agentDenyEntries(vault)
            const path = await resolveJotNote(vault, jot.note)
            const channel = agentChannel()
            // The note's name is not in the message: an agent is never told what it cannot see.
            if (
                channel &&
                (isDeniedPath(entries, path) ||
                    (await folderRestricted(vault, channel))(dirname(path)))
            )
                fail('refused: the jot note is not visible to this agent')
            await holdNote(vault, path, async () => appendJot(vault, path, text, at))
            out({ path }, args)
        },
    },

    templates: {
        summary: "List the vault's note templates, or the ready-made ones",
        usage: '[--ready-made]',
        async run(args) {
            const vault = requireVault(args)
            const folder = await templateFolder(vault, args)
            const own = filterByPath(
                await listTemplates(vault, folder),
                await agentDenyEntries(vault),
                t => t.path,
            )
            out(
                bool(args, 'ready-made')
                    ? missingNoteTemplates(own).map(({ name, summary }) => ({
                          name,
                          summary,
                      }))
                    : own,
                args,
            )
        },
    },

    daily: {
        summary: "Open (creating if needed) today's daily note",
        usage: '[--id <id|n>]',
        async run(args) {
            const vault = requireVault(args)
            const configs = await readDailyNotes(vault)
            const idFlag = flag(args, 'id')
            // An integer is the index into the configured list; anything else is a config `id`.
            const isIndex =
                idFlag === undefined || /^-?\d+$/.test(idFlag.trim())
            const index = idFlag === undefined ? 0 : Number(idFlag)

            const fallback: DailyNoteConfig = {
                id: 'daily',
                label: 'Daily',
                icon: 'CalendarDays',
                folder: '',
                fileName: '{{date}}',
                template: '',
            }

            let config: DailyNoteConfig
            if (!isIndex) {
                const known = configs.length ? configs : [fallback]
                const match = known.find(c => c.id === idFlag)
                if (!match)
                    fail(
                        `daily: no daily-note type with id "${idFlag}" — configured ids: ${known.map(c => c.id).join(', ')}`,
                    )
                config = match
            } else if (configs.length === 0) {
                if (index !== 0)
                    fail(
                        `daily: --id ${index} out of range — this vault configures 0 daily-note types`,
                    )
                config = fallback
            } else {
                if (index < 0 || index >= configs.length) {
                    fail(
                        `daily: --id ${index} out of range — this vault configures ${configs.length} daily-note type(s) (valid range: 0-${configs.length - 1})`,
                    )
                }
                config = configs[index]
            }

            const now = new Date()
            const path = dailyNotePath(config, now)

            // An agent may not touch, or learn the state of, a daily note it cannot see. Also
            // covers a not-yet-existing file in a hidden folder (the deny list names existing files).
            const entries = await agentDenyEntries(vault)
            const channel = agentChannel()
            if (
                isDeniedPath(entries, path) ||
                (channel &&
                    (await folderRestricted(vault, channel))(dirname(path)))
            )
                fail('refused: that daily note is not visible to this agent')

            // The exists check and the create are one step: the app opening today's note at the same
            // moment must not have one of the two overwrite the other.
            const created = await holdNote(vault, path, async () => {
                if (await Bun.file(`${vault}/${path}`).exists()) return false

                let templateRaw: string | null = null
                if (config.template && isDeniedPath(entries, config.template)) {
                    console.error(
                        'warning: the template for this daily note is not visible to this agent; created without it',
                    )
                } else if (
                    config.template &&
                    (await Bun.file(`${vault}/${config.template}`).exists())
                ) {
                    templateRaw = await readNote(vault, config.template)
                }
                await writeNote(
                    vault,
                    path,
                    dailyNoteContent(config, now, templateRaw),
                )
                return true
            })
            out({ path, created }, args)
        },
    },
}
