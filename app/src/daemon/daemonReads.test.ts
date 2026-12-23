// The two stores the daemon pages read through: a failed read is said, a good one clears it, and what
// was read before stays.
import { afterAll, expect, test } from 'bun:test'
import { apiBase, httpTransport, setTransport } from '../api'
import { fakeTransport, resetFakeDaemon } from '../ui/_fakeTransport'
import { inboxPages, inboxPagesFailed, inboxPagesLoaded, refreshDaemonPages } from './daemonInboxApi'
import {
    daemonSnapshot,
    daemonSnapshotFailed,
    daemonSnapshotLoaded,
    refreshDaemonSnapshot,
} from './daemonSnapshotStore'

const base = apiBase()
afterAll(() => setTransport(httpTransport(base)))

test('the snapshot and the inbox say when a read failed, recover, and keep what they had', async () => {
    setTransport(fakeTransport({}))
    const both = () => Promise.all([refreshDaemonSnapshot(), refreshDaemonPages()])

    resetFakeDaemon(undefined, { failReads: true })
    await both()
    expect([daemonSnapshotFailed(), inboxPagesFailed()]).toEqual([true, true])

    resetFakeDaemon()
    await both()
    expect([daemonSnapshotLoaded(), inboxPagesLoaded()]).toEqual([true, true])
    expect([daemonSnapshotFailed(), inboxPagesFailed()]).toEqual([false, false])
    const crons = daemonSnapshot().crons
    const pages = inboxPages()
    expect(crons.length).toBeGreaterThan(0)

    resetFakeDaemon(undefined, { failReads: true })
    await both()
    expect([daemonSnapshotFailed(), inboxPagesFailed()]).toEqual([true, true])
    expect(daemonSnapshot().crons).toBe(crons)
    expect(inboxPages()).toBe(pages)
})
