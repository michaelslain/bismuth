// The toast a failed self-update leaves, and the one recovery it offers. Pure of JSX and of
// updateCheck.ts (which polls at import time): the pipeline that re-runs the update is injected, so
// a headless test can drive the whole flow.
import type {
    UpdatePhase,
    UpdateProgress,
    UpdateStatus,
} from '../../core/src/selfUpdate'
import { plural } from './plural'
import { pushToast } from './ui/toastStore'

export type UpdateOutcome = {
    result: 'relaunching' | 'up-to-date' | 'error' | 'cancelled'
    message?: string
    /** The error stopped the update because the clone and origin/main diverged. */
    diverged?: boolean
}

export type UpdateFailureDeps = {
    /** Re-run the update with `reset` (backup branch + reset to origin/main). It runs as the shared
     *  update run (updateRun.ts), whose toast reports progress and whose outcome toasts close it. */
    reapply: () => Promise<UpdateOutcome>
}

const ASK_TTL = 20_000

/** The toast text for an update phase; after a reset it names the branch holding the old commits.
 *  A download shows its percent once the size is known. */
export function updatePhaseText(
    p: UpdatePhase | '',
    progress?: UpdateProgress,
): string {
    const kept = progress?.backupBranch
        ? ` (old commits on ${progress.backupBranch})`
        : ''
    if (progress?.relaunchIn) return `Relaunching in ${progress.relaunchIn}s${kept}`
    if (progress?.waitingForIdle)
        return `Update ready, relaunching once agents and chats finish${kept}`
    return p === 'pulling'
        ? 'Pulling update…'
        : p === 'building'
          ? `Building update… (a few min)${kept}`
          : p === 'downloading'
            ? `Downloading update…${percentSuffix(progress?.percent)}`
            : p === 'installing'
              ? 'Installing update…'
              : p === 'ready'
                ? 'Relaunching…'
                : p === 'cancelled'
                  ? 'Update cancelled'
                  : 'Updating…'
}

const percentSuffix = (percent?: number) =>
    percent === undefined ? '' : ` ${Math.round(percent)}%`

/** The banner's phase readout (shorter than the toast's). */
export function updateReadoutText(
    p: UpdatePhase | '',
    progress?: UpdateProgress,
    cancelling = false,
): string {
    if (cancelling) return 'Cancelling…'
    if (progress?.relaunchIn) return `Relaunching in ${progress.relaunchIn}s`
    if (progress?.waitingForIdle) return 'Waiting for agents'
    switch (p) {
        case 'pulling':
            return 'Pulling…'
        case 'building':
            return 'Building… (a few min)'
        case 'downloading':
            return `Downloading…${percentSuffix(progress?.percent)}`
        case 'installing':
            return 'Installing…'
        case 'ready':
            return 'Relaunching…'
        default:
            return ''
    }
}

/** The banner's message: a release build names the version, a source build says how far behind. */
export function updateHeadline(s: UpdateStatus | null | undefined): string {
    if (s?.release)
        return s.release.latest
            ? `Bismuth ${s.release.latest} is available`
            : 'Bismuth update available'
    return `Bismuth update available — ${plural(s?.behind ?? 0, 'commit')} behind`
}

/** What the "Update Bismuth…" command does with a fresh status of a RELEASE build: say something
 *  (with a `download` action when this copy cannot replace itself) or start the update. Null for
 *  a source build, whose wording is the command's own. */
export type ReleaseCommandPlan =
    | { kind: 'say'; text: string; download?: string }
    | { kind: 'apply'; text: string }
export function releaseCommandPlan(s: UpdateStatus): ReleaseCommandPlan | null {
    const r = s.release
    if (!r) return null
    if (s.reason === 'offline')
        return { kind: 'say', text: "Couldn't reach GitHub to check for updates" }
    if (!s.available || !r.latest)
        return { kind: 'say', text: 'Bismuth is up to date' }
    if (r.manual)
        return {
            kind: 'say',
            text: `Bismuth ${r.latest} is available, but this copy can't update itself`,
            download: r.page,
        }
    return { kind: 'apply', text: `Updating Bismuth to ${r.latest}…` }
}

/**
 * `Update failed: <message>`. A diverged clone gets a `reset` action: it re-runs the
 * update with `reset`, which keeps the clone's own commits on a backup branch; the shared run's
 * toast reports its progress. Nothing resets without that click.
 */
export function showUpdateFailureWith(
    r: UpdateOutcome,
    deps: UpdateFailureDeps,
): void {
    const message = `Update failed: ${r.message ?? 'unknown error'}`
    if (!r.diverged) {
        pushToast(message, { tone: 'danger' })
        return
    }
    pushToast(message, {
        tone: 'danger',
        ttl: ASK_TTL,
        action: {
            label: 'reset',
            onClick: () => void deps.reapply(),
        },
    })
}
