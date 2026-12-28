// The ready-made daemon crons (core/src/cronTemplates.ts): each one must be a cron file the
// daemon's own parser loads, the cron schema lints clean, says when it runs the way its schedule
// does. (The commands a body names are checked in cli/test/cronTemplates.test.ts, which can load the
// CLI registry.) createCronFromTemplate writes one.
import { test, expect } from 'bun:test'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parse } from 'yaml'
import { tempDir } from './helpers'
import { CRON_TEMPLATE_GROUPS, CRON_TEMPLATES, cronFileText, type CronTemplate } from '../src/cronTemplates'
import { createCronFromTemplate } from '../src/daemon'
import { cronSchema } from '../src/schema/cronSchema'
import { validateDocument } from '../src/schema/validate'
import { parseFrontmatter } from '../../daemon/src/lib/frontmatter.ts'
import { loadCronJobs, parseCronExpression } from '../../daemon/src/daemon/cron.ts'
import type { VaultContext } from '../../daemon/src/lib/config.ts'

const IDS = [
    'plan-my-tasks',
    'overdue-tasks',
    'weekly-review',
    'month-review',
    'flashcards',
    'exam-prep',
    'pdf-summary',
    'link-notes',
    'sort-notes',
    'grammar-check',
]

const byId = (id: string): CronTemplate => CRON_TEMPLATES.find(t => t.id === id)!

test('the templates come in order, with plain lowercase words', () => {
    expect(CRON_TEMPLATES.map(t => t.id)).toEqual(IDS)
    for (const t of CRON_TEMPLATES) {
        expect(t.id).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/)
        for (const words of [t.name, t.when]) {
            expect(words).toBe(words.toLowerCase())
            expect(words.trim()).toBe(words)
        }
        // a use is one line on the page: short, and no full stop
        expect(t.uses, t.id).toHaveLength(3)
        for (const use of t.uses) expect(use, t.id).toMatch(/^[a-z].{8,48}[^.]$/)
        expect(t.does, t.id).toMatch(/^[A-Z].*\.$/)
        expect(t.example.trim(), t.id).not.toBe('')
        expect(CRON_TEMPLATE_GROUPS as readonly string[]).toContain(t.group)
        expect(t.name).toBe(t.id.replaceAll('-', ' '))
        // app copy never names the vendor
        expect(`${t.name} ${t.when} ${t.does} ${t.uses.join(' ')} ${t.example} ${t.body}`).not.toMatch(/claude/i)
    }
})

test('every template parses with the daemon parser and loads as a cron job', async () => {
    for (const t of CRON_TEMPLATES) {
        const text = cronFileText(t)
        const { frontmatter, body } = parseFrontmatter(text)
        expect(frontmatter.name).toBe(t.name)
        expect(frontmatter.enabled).toBe('true')
        expect(body).toBe(t.body.trim())
        for (const [k, v] of Object.entries(t.frontmatter))
            expect(frontmatter[k]).toBe(v.replace(/^"(.*)"$/, '$1'))

        const dir = tempDir('bismuth-cron-template-')
        writeFileSync(join(dir, `${t.id}.md`), text)
        const jobs = await loadCronJobs({ cronsDir: dir } as unknown as VaultContext)
        expect(jobs).toHaveLength(1)
        expect(jobs[0]!.name).toBe(t.name)
    }
})

test('every template lints clean against the cron schema', () => {
    for (const t of CRON_TEMPLATES) {
        const yaml = cronFileText(t).split('---')[1]!
        const fm = parse(yaml) as Record<string, unknown>
        const found = validateDocument(fm, cronSchema(fm), { mode: 'frontmatter' }).map(
            d => `${t.id}: ${d.severity} ${d.path.join('.')}: ${d.message}`,
        )
        expect(found).toEqual([])
    }
})

// `when` as the schedule it says: [minute, hour, day of month, day of week]
const WHEN: Record<string, [string, string, string, string]> = {
    'sundays at 18:00': ['0', '18', '*', '0'],
    'weekdays at 17:00': ['0', '17', '*', '1-5'],
    'every night at 21:00': ['0', '21', '*', '*'],
    'every night at 22:00': ['0', '22', '*', '*'],
    'every evening at 20:00': ['0', '20', '*', '*'],
    'every day at 16:00': ['0', '16', '*', '*'],
    'saturdays at 10:00': ['0', '10', '*', '6'],
    'the 1st at 18:00': ['0', '18', '1', '*'],
    'every morning at 07:00, and when a task or event changes': ['0', '7', '*', '*'],
}

test('each `when` agrees with the schedule, and the pdf one is a file-change watch', () => {
    for (const t of CRON_TEMPLATES) {
        if (t.id === 'pdf-summary') {
            expect(t.when).toBe('on a new or changed pdf')
            expect(t.frontmatter.on).toBe('file-change')
            expect(t.frontmatter.schedule).toBeUndefined()
            const watch = parseFrontmatter(cronFileText(t)).frontmatter.watch!
            const glob = new Bun.Glob(watch)
            expect(glob.match('a.pdf')).toBe(true)
            expect(glob.match('papers/2026/a.pdf')).toBe(true)
            expect(glob.match('a.pdf.md')).toBe(false)
            expect(glob.match('notes/a.md')).toBe(false)
            continue
        }
        const want = WHEN[t.when]
        expect(want, `no schedule known for "${t.when}"`).toBeDefined()
        const cron = parseCronExpression(t.frontmatter.schedule!)!
        expect([cron.minute, cron.hour, cron.dayOfMonth, cron.dayOfWeek]).toEqual(want!)
        expect(cron.month).toBe('*')
        expect(t.when.includes('when a task or event changes'), t.id).toBe(t.frontmatter.reactTo === 'tasks, events')
    }
})

test('the incremental templates are the ones that use the changed-notes list, and only they', () => {
    for (const t of CRON_TEMPLATES) {
        const uses = t.body.includes('{{changedSinceLastRun}}')
        expect(t.frontmatter.incremental === 'true', t.id).toBe(uses)
    }
    expect(CRON_TEMPLATES.filter(t => t.frontmatter.incremental).map(t => t.id)).toEqual([
        'flashcards',
        'link-notes',
        'sort-notes',
        'grammar-check',
    ])
})

test('every body is general, says what to do with nothing to do, and states its limit', () => {
    for (const t of CRON_TEMPLATES) {
        expect(t.frontmatter.tier, t.id).toBe('balanced')
        expect(Number(t.frontmatter.timeout), t.id).toBeGreaterThanOrEqual(600)
        expect(t.body, t.id).toMatch(/one line/i)
        expect(t.body, t.id).toMatch(/file no page|add nothing|leave every file|nothing to summarize/i)
        expect(t.body, t.id).toMatch(/never |not change|change nothing|only add|do not (add or )?change/i)
        // nothing personal and no assumed folders
        expect(t.body, t.id).not.toMatch(/\/Users\/|~\//)
        // a template never notifies on its own: the daemon already announces each inbox page
        expect(t.frontmatter.notify, t.id).toBeUndefined()
    }
})

test('a page a template files has valid actions JSON, and approving names the action it runs', () => {
    for (const t of CRON_TEMPLATES) {
        for (const [, json] of t.body.matchAll(/--actions '(\[.*\])'/g)) {
            const actions = JSON.parse(json!) as { id: string; label: string; kind?: string; prompt?: string; model?: string }[]
            expect(actions.length).toBeGreaterThan(0)
            for (const a of actions) {
                expect(a.id).toBeTruthy()
                expect(a.label).toBe(a.label.toLowerCase())
                // an approve button has a prompt, and its model is stronger than the default
                if (a.prompt) expect(a.model).toBe('sonnet')
            }
        }
    }
    // the two templates that change notes do it only through an approved button
    for (const id of ['overdue-tasks', 'sort-notes'])
        expect(byId(id).body).toMatch(/"prompt":"The user approved/)
    for (const id of ['weekly-review', 'exam-prep', 'month-review'])
        expect(byId(id).body).not.toMatch(/"prompt"/)
})

test('the two incremental editors stop when their own edit is all that is new', () => {
    expect(byId('link-notes').body).toContain(
        'A note whose ## related section already has 3 or more links gets nothing. Skip a note that already has a ## related section unless its other text clearly covers something new.',
    )
    expect(byId('flashcards').body).toContain(
        'When the only thing new in the note since its last cards is a ## related section, a comment (%%...%%) or the cards themselves, add nothing. Never bring a note above 30 cards.',
    )
})

test('the grammar check reads marked notes only, and points mistakes out without fixing them', () => {
    const t = byId('grammar-check')
    expect(t.does).toContain('tagged grammar-check')
    expect(t.body).toContain('Look only at the notes listed above that carry the tag grammar-check')
    expect(t.body).toContain("Never fix, reword or delete the user's text yourself.")
    expect(t.body).not.toMatch(/page create|comment (reply|resolve) '/)
    // a comment the person settled is not raised again, and nothing is committed to remember it
    expect(t.body).toContain("bismuth comment seen '<path>' --job grammar-check")
    expect(t.body).toContain('--as ai --job grammar-check')
    expect(t.body).not.toMatch(/\bgit\b|checkpoint/)
    expect(t.body).toContain('flashcards or flashcards/<deck>')
    // the escaped apostrophe reaches the agent as the shell needs it
    expect(t.body).toContain("inside them as '\\''.")
})

test('the planner writes only through the checked command, and leaves alone what is the person\'s', () => {
    const t = byId('plan-my-tasks')
    expect(t.does).toContain('Your own events stay where they are.')
    expect(t.body).toContain('never move, change or delete one')
    expect(t.body).toContain('Write to the calendar with bismuth calendar plan --set only')
    expect(t.body).not.toMatch(/calendar (add|move|delete)\b/)
    expect(t.body).toContain('Move or delete a block in your calendar and it stays that way.')
})

test('every body that files a page says to keep the shell from changing its text', () => {
    for (const t of CRON_TEMPLATES) {
        const files = /page create/.test(t.body)
        expect(t.body.includes('Pass the text so the shell changes nothing in it: single quotes, or a quoted heredoc.'), t.id).toBe(files)
    }
})

// ── createCronFromTemplate ────────────────────────────────────────────────────

function homeDir(): string {
    const home = tempDir('bismuth-cron-from-template-')
    mkdirSync(join(home, 'crons'), { recursive: true })
    return home
}

test('createCronFromTemplate writes the file switched on and returns its file and name', () => {
    const home = homeDir()
    expect(createCronFromTemplate('weekly-review', home)).toEqual({
        file: 'weekly-review',
        name: 'weekly review',
    })
    const text = readFileSync(join(home, 'crons', 'weekly-review.md'), 'utf8')
    const added = new Date(parseFrontmatter(text).frontmatter.added!)
    expect(text).toBe(cronFileText(byId('weekly-review'), added))
    expect(parseFrontmatter(text).frontmatter.enabled).toBe('true')
})

test('createCronFromTemplate makes the crons folder when the vault has none', () => {
    const home = tempDir('bismuth-cron-from-template-')
    createCronFromTemplate('exam-prep', home)
    expect(existsSync(join(home, 'crons', 'exam-prep.md'))).toBe(true)
})

test('createCronFromTemplate: an unknown id is a 404 and writes nothing', () => {
    const home = homeDir()
    expect(() => createCronFromTemplate('nope', home)).toThrow(
        expect.objectContaining({ statusCode: 404 }),
    )
    expect(() => createCronFromTemplate('../evil', home)).toThrow(
        expect.objectContaining({ statusCode: 404 }),
    )
})

test('createCronFromTemplate: an existing file is a 409 and is never overwritten', () => {
    const home = homeDir()
    const mine = '---\nname: "mine"\nschedule: 0 9 * * *\n---\n\nmy own words\n'
    writeFileSync(join(home, 'crons', 'weekly-review.md'), mine)
    expect(() => createCronFromTemplate('weekly-review', home)).toThrow(
        expect.objectContaining({ statusCode: 409 }),
    )
    expect(readFileSync(join(home, 'crons', 'weekly-review.md'), 'utf8')).toBe(mine)
})

test('createCronFromTemplate: a cron with the same display name in another file is a 409', () => {
    const home = homeDir()
    writeFileSync(
        join(home, 'crons', 'my-review.md'),
        '---\nname: "weekly review"\nschedule: 0 9 * * 1\n---\n\nmine\n',
    )
    expect(() => createCronFromTemplate('weekly-review', home)).toThrow(
        expect.objectContaining({ statusCode: 409 }),
    )
    expect(existsSync(join(home, 'crons', 'weekly-review.md'))).toBe(false)
})

test('createCronFromTemplate twice: the second is a 409 and the first file stays', () => {
    const home = homeDir()
    createCronFromTemplate('overdue-tasks', home)
    const first = readFileSync(join(home, 'crons', 'overdue-tasks.md'), 'utf8')
    expect(() => createCronFromTemplate('overdue-tasks', home)).toThrow(
        expect.objectContaining({ statusCode: 409 }),
    )
    expect(readFileSync(join(home, 'crons', 'overdue-tasks.md'), 'utf8')).toBe(first)
})

test('cronTemplates.ts imports nothing from node, so the app can bundle it', () => {
    const src = readFileSync(join(import.meta.dir, '../src/cronTemplates.ts'), 'utf8')
    expect(src).not.toMatch(/^\s*import\s/m)
    expect(src).not.toMatch(/require\(|node:/)
})

test('a schedule template is stamped with when it was added; a file-change one is not', () => {
    const at = new Date(2026, 11, 16, 12, 0)
    const sched = CRON_TEMPLATES.find(t => t.frontmatter.on !== 'file-change')!
    expect(parseFrontmatter(cronFileText(sched, at)).frontmatter.added).toBe(at.toISOString())
    expect(cronFileText(sched)).not.toContain('added:')
    const watch = CRON_TEMPLATES.find(t => t.frontmatter.on === 'file-change')
    if (watch) expect(cronFileText(watch, at)).not.toContain('added:')
    const home = homeDir()
    createCronFromTemplate('weekly-review', home)
    const text = readFileSync(join(home, 'crons', 'weekly-review.md'), 'utf8')
    expect(Number.isFinite(Date.parse(parseFrontmatter(text).frontmatter.added!))).toBe(true)
})
