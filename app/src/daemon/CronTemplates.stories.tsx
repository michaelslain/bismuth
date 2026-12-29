// Visual spec for <CronTemplates>, the crons tab of the templates page, over the fake transport: a
// press really adds or removes a cron, and the toast's undo really brings it back.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { onCleanup } from 'solid-js'
import { expect, userEvent, waitFor, within } from 'storybook/test'
import { api } from '../api'
import { setSettings, settings } from '../settings'
import { resetFakeDaemon } from '../ui/_fakeTransport'
import { sampleDaemonSnapshot } from '../ui/_daemonFixtures'
import { dismissToast, ToastHost, toasts } from '../ui/ToastHost'
import CronTemplates from './CronTemplates'

const meta = {
    title: 'Daemon/CronTemplates',
    component: CronTemplates,
    parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof CronTemplates>

export default meta
type Story = StoryObj<typeof meta>

const fresh = (opts: { off?: boolean; own?: boolean } = {}) => () => {
    const base = sampleDaemonSnapshot()
    resetFakeDaemon(
        opts.own
            ? { ...base, crons: [{ ...base.crons[0]!, file: 'mine', name: 'weekly review' }] }
            : sampleDaemonSnapshot({ crons: [] }),
    )
    toasts().forEach(t => dismissToast(t.id))
    const previous = settings.daemon.enabled
    setSettings('daemon', 'enabled', !opts.off)
    onCleanup(() => setSettings('daemon', 'enabled', previous))
    return (
        <div style={{ height: '100vh', background: 'var(--editor)' }}>
            <CronTemplates />
            <ToastHost />
        </div>
    )
}
const undo = () => toasts().at(-1)!.action!.onClick()

/** Add puts the cron in, the button turns into `remove`, and the toast's undo takes it out. */
export const AddAndUndo: Story = {
    render: fresh(),
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await userEvent.click(await canvas.findByRole('button', { name: 'add: weekly review' }))
        await canvas.findByRole('button', { name: 'remove: weekly review' })
        await expect(toasts().at(-1)!.message).toBe('added weekly review // runs sundays at 18:00')
        await expect(canvas.getAllByTestId('template-added')).toHaveLength(1)
        undo()
        await canvas.findByRole('button', { name: 'add: weekly review' })
    },
}

/** Remove deletes the cron file; undo writes back what was in it, the user's own edit included. */
export const RemoveKeepsYourEdits: Story = {
    render: fresh(),
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        const path = '.daemon/crons/weekly-review.md'
        await userEvent.click(await canvas.findByRole('button', { name: 'add: weekly review' }))
        const remove = await canvas.findByRole('button', { name: 'remove: weekly review' })
        const edited = `${await api.read(path)}\nAlso list the books I finished.\n`
        await api.write(path, edited)
        // A press right after the add would count as the same one.
        await new Promise(done => setTimeout(done, 700))
        await userEvent.click(remove)
        await canvas.findByRole('button', { name: 'add: weekly review' })
        await waitFor(() => expect(toasts().at(-1)!.message).toBe('removed weekly review'))
        await expect(await api.read(path)).toBe('')
        undo()
        await canvas.findByRole('button', { name: 'remove: weekly review' })
        await expect(await api.read(path)).toBe(edited)
    },
}

/** A cron of the user's own with a template's name: added, with nothing here that removes it. */
export const YourOwnCron: Story = {
    render: fresh({ own: true }),
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await canvas.findByTestId('template-added')
        await expect(canvas.queryByRole('button', { name: 'remove: weekly review' })).toBeNull()
        await expect(canvas.queryByRole('button', { name: 'add: weekly review' })).toBeNull()
    },
}

/** The daemon is off: a line says what that means for a cron you add. */
export const DaemonOff: Story = {
    render: fresh({ off: true }),
    play: async ({ canvasElement }) => {
        await expect(within(canvasElement).getByText(/the daemon is off/)).toBeInTheDocument()
    },
}

/** The grammar check: its words name the tag that marks a note, and adding it switches it on. */
export const GrammarCheck: Story = {
    render: fresh(),
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await expect(await canvas.findByText(/notes tagged grammar-check/)).toBeInTheDocument()
        await userEvent.click(canvas.getByRole('button', { name: 'add: grammar check' }))
        await canvas.findByRole('button', { name: 'remove: grammar check' })
        await expect(await api.read('.daemon/crons/grammar-check.md')).toContain('enabled: true')
    },
}
