// Visual spec for <ToastHost> — the fixed top-center toast stack. ToastHost itself takes
// no props; it reads a MODULE-LEVEL signal (`toasts`) that only `pushToast()` populates, so
// each story calls it imperatively before rendering the host (the same pattern the daemon
// inbox's "N pages ready for review" toast uses in production — see serverVersion.ts / App.tsx).
//
// `reset()` clears any toast left over from a PREVIOUS story view in this session — every
// story here pushes with ttl=0 (pushToast's documented "persistent, no auto-dismiss" mode) so
// it stays on screen for the spec, which would otherwise stack up indefinitely across repeated
// visits in one Storybook session.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, waitFor, within } from 'storybook/test'
import { ToastHost, pushToast, dismissToast, toasts } from './ToastHost'
import { showUpdateFailureWith } from '../updateFailure'
import { TopStrip } from '../shell/TopStrip'
import TextButton from './TextButton'
import Band from './Band'
import * as AppFrameStories from '../shell/AppFrame.stories'

function reset(): void {
    for (const t of toasts()) dismissToast(t.id)
}

const meta = {
    title: 'UI/ToastHost',
    component: ToastHost,
    parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof ToastHost>

export default meta
type Story = StoryObj<typeof meta>

/** A single plain toast. */
export const Default: Story = {
    render: () => {
        reset()
        pushToast('Enabled dream', { ttl: 0 })
        return <ToastHost />
    },
}

/** A stack of two, the top one carrying an action button (the daemon inbox's
 *  "N pages ready for review" → "review" shape). */
export const StackWithAction: Story = {
    render: () => {
        reset()
        pushToast("Couldn't run vault-review", { ttl: 0 })
        pushToast('3 reply drafts ready for review', {
            ttl: 0,
            action: { label: 'review', onClick: () => {} },
        })
        return <ToastHost />
    },
}

/** A failure toast. It must NOT read like the info toast above it: danger ink + hairline. */
export const Danger: Story = {
    render: () => {
        reset()
        pushToast('Enabled dream', { ttl: 0 })
        pushToast('Rename failed: EEXIST', { ttl: 0, tone: 'danger' })
        return <ToastHost />
    },
}

/** A timed toast (no dismiss control — it leaves on its own) above a persistent progress toast
 *  (carries a dismiss control, since nothing else would ever take it off screen). */
export const PersistentProgress: Story = {
    render: () => {
        reset()
        pushToast('Saved', { ttl: 3_600_000 })
        pushToast('Syncing Google Calendar…', { ttl: 0 })
        return <ToastHost />
    },
}

/** A self-update stopped because the source clone and origin/main diverged: a danger toast whose
 *  action resets to upstream. Pushed through the real `showUpdateFailureWith`, so it carries that
 *  toast's own 20 s ttl rather than this file's ttl=0. */
export const UpdateDiverged: Story = {
    render: () => {
        reset()
        showUpdateFailureWith(
            {
                result: 'error',
                message:
                    'the Bismuth clone has 3 commits origin/main lacks — reset saves them on a backup branch and moves to origin/main',
                diverged: true,
            },
            { reapply: async () => ({ result: 'up-to-date' }) },
        )
        return <ToastHost />
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await expect(
            canvas.getByText(/^Update failed: the Bismuth clone has 3 commits/),
        ).toBeInTheDocument()
        await expect(canvas.getByText('reset')).toBeInTheDocument()
    },
}

/** Where toasts sit in the window: the first one centred inside the top strip (whose middle is empty),
 *  the rest stacking down over the pane below. The buttons push real toasts, so stacking, an action,
 *  a failure and the timed dismiss can all be tried here. */
export const InWindow: Story = {
    render: () => {
        reset()
        pushToast('Copied', { ttl: 0 })
        let n = 0
        return (
            <div
                style={{
                    height: '100vh',
                    display: 'flex',
                    'flex-direction': 'column',
                }}
            >
                <TopStrip mac dragRegion={false} />
                <Band>
                    <div style={{ display: 'flex', gap: 'var(--sp-4)' }}>
                        <TextButton onClick={() => pushToast(`Copied ${++n}`)}>
                            copy
                        </TextButton>
                        <TextButton
                            onClick={() =>
                                pushToast(`Deleted note ${++n}`, {
                                    action: {
                                        label: 'undo',
                                        onClick: () => {},
                                    },
                                })
                            }
                        >
                            delete
                        </TextButton>
                        <TextButton
                            onClick={() =>
                                pushToast('Rename failed: EEXIST', {
                                    tone: 'danger',
                                })
                            }
                        >
                            fail
                        </TextButton>
                    </div>
                </Band>
                <ToastHost />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await expect(canvas.getByText('Copied')).toBeInTheDocument()
    },
}

/** Over the real shell (AppFrame's Default: sidebar on the left, tab rail on the right): the stack
 *  centres on the pane area between them, not on the window, so it reads as the middle of the note
 *  below it. */
export const InShell: Story = {
    render: () => {
        reset()
        pushToast('Copied', { ttl: 0 })
        pushToast('3 reply drafts ready for review', {
            ttl: 0,
            action: { label: 'review', onClick: () => {} },
        })
        const shell = (AppFrameStories.Default.render as () => unknown)()
        return (
            <>
                {shell as never}
                <ToastHost />
            </>
        )
    },
    play: async ({ canvasElement }) => {
        const main = canvasElement.querySelector('[data-shell-cell="main"]')!
        const host = canvasElement.querySelector('[aria-live="polite"]')!
        await waitFor(() => {
            const m = main.getBoundingClientRect()
            const mainCentre = m.left + m.width / 2
            // The sidebar is wider than the rail, so the pane's centre is right of the window's;
            // without that the check below would pass on a window-centred stack too.
            expect(mainCentre - window.innerWidth / 2).toBeGreaterThan(50)
            for (const pill of Array.from(host.children)) {
                const r = pill.getBoundingClientRect()
                expect(Math.abs(r.left + r.width / 2 - mainCentre)).toBeLessThan(1)
            }
        })
    },
}

/** A longer message with its undo stays on one line in the top strip, clear of the note below it; one that is wider than
 *  the pane area wraps inside it. */
export const LongInShell: Story = {
    render: () => {
        reset()
        for (const message of [
            'Moved research into archive, updated links in 2 notes',
            'Update failed: the Bismuth clone has 3 commits origin/main lacks — reset saves them on a backup branch and moves to origin/main',
        ])
            pushToast(message, { ttl: 0, action: { label: 'undo', onClick: () => {} } })
        const shell = (AppFrameStories.Default.render as () => unknown)()
        return (
            <>
                {shell as never}
                <ToastHost />
            </>
        )
    },
    play: async ({ canvasElement }) => {
        const main = canvasElement.querySelector('[data-shell-cell="main"]')!.getBoundingClientRect()
        const host = canvasElement.querySelector('[aria-live="polite"]')!
        await waitFor(() => {
            const [short, long] = Array.from(host.children).map(pill => pill.getBoundingClientRect())
            for (const r of [short!, long!]) expect(r.left >= main.left && r.right <= main.right).toBe(true)
            // one line where the pane has the room for it
            if (main.width > 540) expect(short!.height).toBeLessThan(40)
        })
    },
}
