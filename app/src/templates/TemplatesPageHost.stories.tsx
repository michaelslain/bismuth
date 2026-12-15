// Visual spec for <TemplatesPageHost>: the whole templates page as the app opens it, over a fake
// daemon whose crons really change.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { createSignal, onCleanup } from 'solid-js'
import { expect, userEvent, within } from 'storybook/test'
import { setSettings, settings } from '../settings'
import { sampleDaemonSnapshot } from '../ui/_daemonFixtures'
import { resetFakeDaemon } from '../ui/_fakeTransport'
import { dismissToast, ToastHost, toasts } from '../ui/ToastHost'
import CronTemplates from '../daemon/CronTemplates'
import TemplateBrowser from './TemplateBrowser'
import TemplatesPage from './TemplatesPage'
import TemplatesPageHost from './TemplatesPageHost'
import { NOTE_GROUPS, NOTE_ITEMS } from './_templateFixtures'

const meta = {
    title: 'Templates/TemplatesPageHost',
    component: TemplatesPageHost,
    parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof TemplatesPageHost>

export default meta
type Story = StoryObj<typeof meta>

/** Pick a template and add it, with only the crons tab, as the page is until note templates arrive. */
export const CronsOnly: Story = {
    render: () => {
        resetFakeDaemon(sampleDaemonSnapshot({ crons: [] }))
        toasts().forEach(t => dismissToast(t.id))
        const previous = settings.daemon.enabled
        setSettings('daemon', 'enabled', true)
        onCleanup(() => setSettings('daemon', 'enabled', previous))
        return (
            <div style={{ height: '100vh', background: 'var(--editor)' }}>
                <TemplatesPageHost />
                <ToastHost />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await userEvent.click(await canvas.findByRole('button', { name: 'exam prep' }))
        await expect(canvas.getByRole('button', { name: 'add' })).toBeInTheDocument()
    },
}

/** The page with both tabs, crons and notes, as it will sit once note templates arrive: the four note
 *  templates are stand-ins, and `use` only marks one as used. */
export const Page: Story = {
    render: () => {
        resetFakeDaemon(sampleDaemonSnapshot({ crons: [] }))
        const previous = settings.daemon.enabled
        setSettings('daemon', 'enabled', true)
        onCleanup(() => setSettings('daemon', 'enabled', previous))
        const [tab, setTab] = createSignal('crons')
        const [used, setUsed] = createSignal<string[]>([])
        const Notes = () => (
            <TemplateBrowser
                items={NOTE_ITEMS}
                groups={NOTE_GROUPS}
                actionLabel="use"
                onAction={t => {
                    setUsed(u => [...u, t.id])
                }}
                added={id => used().includes(id)}
            />
        )
        return (
            <div style={{ height: '100vh', background: 'var(--editor)' }}>
                <TemplatesPage
                    tabs={[
                        { id: 'crons', label: 'crons', component: CronTemplates },
                        { id: 'notes', label: 'notes', component: Notes },
                    ]}
                    tab={tab()}
                    onTab={setTab}
                />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await userEvent.click(await canvas.findByRole('button', { name: 'notes' }))
        await userEvent.click(await canvas.findByRole('button', { name: 'lecture' }))
        await expect(canvas.getByRole('button', { name: 'use' })).toBeInTheDocument()
    },
}
