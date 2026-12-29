// app/src/daemon/CronTemplates.tsx: the crons tab of the templates page. Adding a template writes its
// cron file, switched on; removing one deletes the file, and the toast's undo writes back exactly what
// was in it, edits included. A cron of yours that only shares a template's name counts as added and
// is never removed from here.
import { onMount, Show, type Component } from 'solid-js'
import { CRON_TEMPLATE_GROUPS } from '../../../core/src/cronTemplates'
import { api } from '../api'
import { settings } from '../settings'
import TemplateBrowser from '../templates/TemplateBrowser'
import type { TemplateItem } from '../templates/templateItems'
import Text from '../ui/Text'
import { pushFailureToast, pushToast } from '../ui/toastStore'
import { pushUndoToast } from '../undoToast'
import { CRON_TEMPLATE_ITEMS, cronOfTemplate } from './cronTemplateItems'
import { daemonSnapshot, refreshDaemonSnapshot } from './daemonSnapshotStore'
import styles from './CronTemplates.module.css'

export type CronTemplatesProps = { class?: string }

const CronTemplates: Component<CronTemplatesProps> = props => {
    onMount(() => void refreshDaemonSnapshot())
    const cronOf = (id: string) => cronOfTemplate(daemonSnapshot().crons, id)

    const add = async (t: TemplateItem) => {
        try {
            const { name } = await api.addCronTemplate(t.id)
            await refreshDaemonSnapshot()
            pushUndoToast(`added ${t.name} // ${t.meta}`, async () => {
                await api.deleteCron(name)
                await refreshDaemonSnapshot()
            })
        } catch (e) {
            pushFailureToast((e as Error).message || `couldn't add ${t.name}`, e)
        }
    }
    const remove = async (t: TemplateItem) => {
        const cron = cronOf(t.id)
        if (!cron) return
        try {
            const path = `.daemon/crons/${cron.file}.md`
            const text = await api.read(path)
            await api.deleteCron(cron.name)
            await refreshDaemonSnapshot()
            pushUndoToast(`removed ${t.name}`, async () => {
                await refreshDaemonSnapshot()
                // Added again since: that file is the newer one.
                if (cronOf(t.id)) return void pushToast(`${t.name} is already added again`)
                await api.write(path, text)
                await refreshDaemonSnapshot()
            })
        } catch (e) {
            pushFailureToast((e as Error).message || `couldn't remove ${t.name}`, e)
        }
    }
    return (
        <div class={[styles.crons, props.class].filter(Boolean).join(' ')}>
            <Show when={!settings.daemon.enabled}>
                <Text as="div" size="ui" tone="muted" class={styles.off}>
                    the daemon is off // a cron you add runs once you turn it on
                </Text>
            </Show>
            <TemplateBrowser
                class={styles.browser}
                items={CRON_TEMPLATE_ITEMS}
                groups={CRON_TEMPLATE_GROUPS}
                actionLabel="add"
                onAction={add}
                added={id => !!cronOf(id)}
                onRemove={remove}
                removable={id => cronOf(id)?.file === id}
            />
        </div>
    )
}

export default CronTemplates
