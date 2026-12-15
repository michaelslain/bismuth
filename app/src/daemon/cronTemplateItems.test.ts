import { expect, test } from 'bun:test'
import type { DaemonCron } from '../../../core/src/daemonGraph'
import { CRON_TEMPLATE_GROUPS, CRON_TEMPLATES } from '../../../core/src/cronTemplates'
import { CRON_TEMPLATE_ITEMS, cronOfTemplate } from './cronTemplateItems'

const cron = (file: string, name: string) => ({ file, name }) as DaemonCron

test('every cron template is listed, under a heading the page draws', () => {
    expect(CRON_TEMPLATE_ITEMS.map(t => t.id)).toEqual(CRON_TEMPLATES.map(t => t.id))
    for (const t of CRON_TEMPLATE_ITEMS) {
        expect(CRON_TEMPLATE_GROUPS as readonly string[]).toContain(t.group)
        expect(t.uses.length).toBe(3)
        expect(t.example).toBeTruthy()
    }
})

test('a template counts as added by its file, or by a cron that has its name', () => {
    const mine = cron('my-review', 'weekly review')
    const added = cron('weekly-review', 'renamed since')
    expect(cronOfTemplate([], 'weekly-review')).toBeUndefined()
    expect(cronOfTemplate([mine], 'weekly-review')).toBe(mine)
    expect(cronOfTemplate([mine, added], 'weekly-review')).toBe(added)
    expect(cronOfTemplate([mine], 'exam-prep')).toBeUndefined()
})
