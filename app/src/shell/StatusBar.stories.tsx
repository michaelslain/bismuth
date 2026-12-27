// Visual spec for <StatusBar> — the field-log line along the bottom of the app shell
// (bismuth-design/ascii/README.md "App shell", §2): a single location readout, connection
// health, and a right-aligned inbox indicator + toned daemon readout, the latter carrying the
// blinking `_` caret that closes the line.
//
// WHY THIS FILE EXISTS: nine `.status-*` rules moved from the global App.css into
// StatusBar.module.css, which HASHES every class name. A name left behind as a string literal
// still compiles and still renders, it just matches nothing. Nothing else in the repo can see
// that: typecheck reads no CSS, and Bun resolves `solid-js/web` to its server build so no unit
// test can mount a Solid component at all. `bench/cssBaseline.ts` reads computed styles off
// Storybook, so these stories ARE the gate — and they were recorded BEFORE the CSS moved, while
// the class names were still the pre-migration global literals. That ordering is the only one
// under which a subsequent "0 changed" means the migration preserved the rendering; a story first
// recorded after the move would have blessed whatever it happened to render, broken included.
//
// NO FIXTURE SEAM NEEDED: the component takes five read-only props and a callback, holds no
// state, fetches nothing, and reads no context. The Storybook-wide setup in .storybook/preview.ts
// already supplies the real theme tokens this needs (`--text-muted`, `--faint`, `--warning`,
// `--fg`) projected onto :root exactly as App.tsx projects them.
//
// STORIES. `Default` is the resting state: a focused file's full absolute path (issue #10 — the
// whole point of this readout is the ABSOLUTE path, since the vault tree already shows the
// relative one). `NoVault` exercises a focused file BEFORE `GET /config` resolves, where
// `vaultPath` is empty and the readout degrades to the bare relative path. `Sentinel` exercises
// the OTHER branch — a sentinel pane (graph/terminal/chat/daemon…) with no file path, which reads
// `vaultPath // label`. `ConnectionLost` is LOAD-BEARING — it is the only story that renders
// `.status-conn` at all, so without it that rule has zero coverage and could be dropped in a CSS
// move with a green gate. `DaemonOff`/`DaemonIdle`/`DaemonWorking` pin all three daemon wordings
// AND all three `.status-daemon--*` tones (grey/orange/green), which nothing else covers.
// `InboxPending`/`InboxSingle`/`InboxMany` are the only stories rendering InboxIndicator's alert
// state (`.status-inbox--pending` + `.status-inbox-dot`) — same load-bearing argument as
// `ConnectionLost`. `LongPath` gives the location a 200-char value inside a fixed-width wrapper
// so its `overflow: hidden; text-overflow: ellipsis` is actually exercised rather than trivially
// passing because the text never overflowed.
//
// THE `mode` PROP IS GONE (2026-08-29) and so is the `.status-mode` element every story used to
// render. Nothing here should reintroduce it — the graph's mode is shown on the graph pane's own
// header toolbar now.
//
// THE `vaultName`/`vaultPath`/`path`/`onCopyVault` PROPS ARE GONE (issue #10, this change) —
// folded into the single `location`/`onCopyLocation` pair, and the `//` separator span with them.
// Because `bench/cssBaseline.ts` records what stories mount, this file's recording MUST be
// re-blessed after this change; a "changed" result on these stories is the intended edit, not a
// regression.
//
// DAEMON GATING IS VISIBLE IN THE FIXTURE: `base` sets `daemon: 'idle'`, not `'off'`, because
// StatusBar hides the inbox indicator entirely while the daemon is off. A base of `'off'` would
// mean the majority of these stories silently exercised none of InboxIndicator, which is how a
// component ends up with stories that prove nothing about it.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, within } from 'storybook/test'
import { StatusBar } from './StatusBar'
import type { RunningJob } from '../running/runningWork'

const noop = () => {}

const meta = {
    title: 'Shell/StatusBar',
    component: StatusBar,
    parameters: { layout: 'padded' },
} satisfies Meta<typeof StatusBar>

export default meta
type Story = StoryObj<typeof meta>

const base = {
    location: '/Users/michaelslain/Documents/notes/projects/roadmap.md',
    connected: true,
    daemon: 'idle' as const,
    inboxCount: 0,
    onCopyLocation: noop,
    onOpenInbox: noop,
}

/** The resting state: a focused file's full absolute path, connected, daemon on and idle, an
 *  empty inbox. */
export const Default: Story = {
    render: () => <StatusBar {...base} />,
    play: async ({ canvasElement }) => {
        // The location is a real button named by its path. Chrome is never a Tab stop, so outside a
        // TabScope it renders tabindex -1: reachable by pointer and by name, not by Tab.
        const location = within(canvasElement).getByRole('button', { name: base.location })
        expect(location.tabIndex).toBe(-1)
        // The bar is a compact ui/Band: one --row-h line, a hairline on its TOP edge, and the band's own
        // --sp-5 side padding — so its text starts where the toolbars above it do, not 4px further in.
        const bar = location.parentElement as HTMLElement
        const cs = getComputedStyle(bar)
        const token = (name: string) =>
            parseFloat(getComputedStyle(document.documentElement).getPropertyValue(name))
        expect(bar.getBoundingClientRect().height).toBe(token('--row-h'))
        expect(cs.borderTopWidth).toBe('1px')
        expect(cs.borderBottomWidth).toBe('0px')
        expect(location.getBoundingClientRect().left - bar.getBoundingClientRect().left).toBe(
            token('--sp-5'),
        )
    },
}

/** Before `GET /config` resolves (or on failure), `vaultPath` is empty — the readout degrades to
 *  the bare relative path rather than rendering blank or a stale vault. */
export const NoVault: Story = {
    render: () => <StatusBar {...base} location="projects/roadmap.md" />,
}

/** The OTHER branch of the location readout: the focused pane is a sentinel (graph, terminal,
 *  chat, daemon…) rather than a file, so there is no file path to show and the readout falls
 *  back to `vaultPath // label` — the same friendly label the tab bar uses. */
export const Sentinel: Story = {
    render: () => (
        <StatusBar
            {...base}
            location="/Users/michaelslain/Documents/notes // graph"
        />
    ),
}

/** The only story rendering `.status-conn` at all — `currentConnectionState() !== "connected"`
 *  (SSE loss, before the `/version` poll recovers it). Without this story the rule has zero
 *  coverage and a CSS move could silently drop it. */
export const ConnectionLost: Story = {
    render: () => <StatusBar {...base} connected={false} />,
}

/** `settings.daemon.enabled` false — reads "daemon: off". The inbox indicator is absent entirely
 *  here (not merely zeroed): with no daemon there is no inbox surface to report on. */
export const DaemonOff: Story = {
    render: () => <StatusBar {...base} daemon="off" />,
}

/** Daemon enabled, nothing in flight — reads "daemon: idle" in --gold. One of the three stories
 *  that together are the ONLY coverage of the toned `.status-daemon--*` rules; drop any one and
 *  that state's colour has no computed-style baseline and could be changed silently. */
export const DaemonIdle: Story = {
    render: () => <StatusBar {...base} daemon="idle" />,
}

/** Enabled in .settings but the machine process is not running — reads "daemon: not running"
 *  in --danger. */
export const DaemonStopped: Story = {
    render: () => <StatusBar {...base} daemon="stopped" />,
}

/** A cron or an inbox page mid-run — reads "daemon: working" in --green. */
export const DaemonWorking: Story = {
    render: () => <StatusBar {...base} daemon="working" />,
}

/** The inbox indicator's ALERT state, and one of only three stories rendering
 *  `.status-inbox--pending` / `.status-inbox-dot` at all. Without these the two rules have zero
 *  computed-style coverage — the same load-bearing role `ConnectionLost` plays for `.status-conn`. */
export const InboxPending: Story = {
    render: () => <StatusBar {...base} inboxCount={3} />,
}

/** Singular — the accessible label says "1 page awaiting review", not "1 pages". Worth a story of
 *  its own because the plural is computed, and an off-by-one in that expression is invisible in
 *  every other story (all of which use a plural count). */
export const InboxSingle: Story = {
    render: () => <StatusBar {...base} inboxCount={1} />,
}

/** A wide count, to prove the indicator grows rather than being clipped by `.status-bar`'s
 *  `overflow: hidden` or shoving the blinking caret off the end of the row. */
export const InboxMany: Story = {
    render: () => <StatusBar {...base} inboxCount={128} daemon="working" />,
}

const longLocation =
    '/Users/michaelslain/' +
    'very-long-nested-folder-name/'.repeat(6) +
    'roadmap.md'

/** A 200-character absolute path inside a fixed-width wrapper, so the location's
 *  `overflow: hidden; text-overflow: ellipsis` (ui/Label.tsx) is actually exercised rather than
 *  trivially passing because the text never overflowed.
 *
 *  THE WRAPPER WIDENED FROM 360px TO 560px ON 2026-08-29, and the reason matters. 360px was
 *  chosen when the bar's right side read `BOTH  daemon: off`. Removing the mode readout but
 *  adding the inbox indicator made the bar's FIXED content wide enough on its own that at
 *  360px there was no room left for a location at all — the story stopped demonstrating
 *  truncation and started demonstrating "the bar does not fit", with the location measuring
 *  0x18. This is not moving the goalposts to get a green: the narrow case did not go away, it
 *  moved to `NarrowBar` below, which pins it explicitly. This story is the ELLIPSIS story and now
 *  has the room to be one. */
export const LongPath: Story = {
    render: () => (
        <div style={{ width: '560px', border: '1px solid var(--border-soft)' }}>
            <StatusBar {...base} location={longLocation} />
        </div>
    ),
}

/** The narrow-bar degradation, pinned deliberately (an iPad slide-over or a small window — the
 *  mobile seam in `app/src/mobile/` makes these real widths, not hypothetical ones).
 *
 *  WHAT THIS STORY ASSERTS, in the order things are allowed to be spent. The location goes FIRST
 *  and goes entirely: it is the only shrinkable item here and, for a focused file, the one
 *  duplicated elsewhere on screen (the focused pane's header names the same file; for a sentinel
 *  pane the vault half is duplicated by the vault tree). What goes SECOND is the blinking `_`
 *  caret, which is pure decoration. Every VALUE survives intact: `daemon: idle` and the gold dot
 *  with its full count.
 *
 *  So storyAudit's `clip-x` on this story is EXPECTED, and reviewing it means checking what got
 *  clipped, not that anything did. The regression to watch for is the clip reaching a value —
 *  `128` rendering as `12` reads as a different number rather than as missing data,
 *  which is the one failure here that is worse than showing nothing. `zero-size` on the location
 *  is likewise the intended outcome, not a defect; see StatusBar.module.css for why no floor. */
export const NarrowBar: Story = {
    render: () => (
        <div style={{ width: '360px', border: '1px solid var(--border-soft)' }}>
            <StatusBar {...base} location={longLocation} inboxCount={3} />
        </div>
    ),
}

const customSegments = [
    { id: 'location', builtin: 'location' as const, align: 'left' as const, text: '' },
    { id: 'files', align: 'right' as const, text: 'files: 412' },
    { id: 'due', align: 'right' as const, text: '3 due', tone: 'gold' as const },
    { id: 'daemon', builtin: 'daemon' as const, align: 'right' as const, text: '' },
]

/** Configured segments: location left; `files: 412`, a gold `3 due` and the daemon readout right.
 *  Custom segments read as more `label: value` readouts — faint unless toned, bar gap only. */
export const CustomSegments: Story = {
    render: () => <StatusBar {...base} segments={customSegments} />,
}

/** A `run:` segment the owner has not approved yet — command truncated at 24 characters, then
 *  `[ allow ]` in the accent; the tooltip names the full command. */
export const UntrustedRun: Story = {
    render: () => (
        <StatusBar
            {...base}
            onTrust={noop}
            segments={[
                { id: 'location', builtin: 'location', align: 'left', text: '' },
                {
                    id: 'branch',
                    align: 'left',
                    text: '',
                    untrusted: { command: 'git branch --show-current --verbose' },
                },
                { id: 'daemon', builtin: 'daemon', align: 'right', text: '' },
            ]}
        />
    ),
}

/** 360px with a long location, two custom right-side segments and the daemon readout: the
 *  location yields first; the daemon readout and caret stay whole. */
export const NarrowCustom: Story = {
    render: () => (
        <div style={{ width: '360px', border: '1px solid var(--border-soft)' }}>
            <StatusBar
                {...base}
                location={longLocation}
                segments={[
                    { id: 'location', builtin: 'location', align: 'left', text: '' },
                    { id: 'files', align: 'right', text: 'files: 412' },
                    { id: 'due', align: 'right', text: '3 due', tone: 'gold' },
                    { id: 'daemon', builtin: 'daemon', align: 'right', text: '' },
                ]}
            />
        </div>
    ),
}

/** Segments with no daemon builtin: no `daemon:` readout and so no caret either. */
export const NoDaemonBuiltin: Story = {
    render: () => (
        <StatusBar
            {...base}
            segments={[
                { id: 'location', builtin: 'location', align: 'left', text: '' },
                { id: 'files', align: 'right', text: 'files: 412' },
            ]}
        />
    ),
}

const RUNNING: RunningJob[] = [
    { id: 'merge:thesis.pdf', kind: 'merge', name: 'thesis.pdf', open: 'thesis.pdf', share: 0.37 },
    { id: 'transcribe:lecture 4.pdf', kind: 'transcribe', name: 'lecture 4.pdf', open: 'lecture 4.pdf', share: 0.33 },
    { id: 'chat:::chat:1', kind: 'chat', name: 'garden plan', open: '::chat:1' },
]

/** Work under way beside a waiting inbox: the same mark twice, told apart by its icon and its dot. */
export const Running: Story = {
    render: () => <StatusBar {...base} daemon="working" inboxCount={2} running={RUNNING} />,
}

/** Dictation is on: the path gives way, and the level sits before the daemon's readouts. */
export const Dictating: Story = {
    render: () => <StatusBar {...base} dictation={{ phase: 'listening', level: 0.6, stopKey: 'Escape' }} />,
}
