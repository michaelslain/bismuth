// app/src/daemon/cronTemplateItems.ts: the daemon's ready-made crons as the template browser lists them,
// and which of them the vault already has.
import type { DaemonCron } from '../../../core/src/daemonGraph'
import { CRON_TEMPLATES } from '../../../core/src/cronTemplates'
import type { TemplateItem } from '../templates/templateItems'

export const CRON_TEMPLATE_ITEMS: readonly TemplateItem[] = CRON_TEMPLATES.map(t => ({
    id: t.id,
    name: t.name,
    group: t.group,
    meta: `runs ${t.when}`,
    does: t.does,
    uses: t.uses,
    example: t.example,
    examplePage: t.makesNote,
    source: t.body.trim(),
}))

/** The cron this template became, or one that already has its name: the server takes neither file
 *  nor name twice. */
export function cronOfTemplate(
    crons: readonly DaemonCron[],
    id: string,
): DaemonCron | undefined {
    const name = CRON_TEMPLATES.find(t => t.id === id)?.name
    return crons.find(c => c.file === id) ?? crons.find(c => c.name === name)
}
