// core/src/server/gcalTicker.ts

import type { AppConfig } from '../settings'
import { status as gcalStatus, sync as gcalSync } from '../gcal'
import { listGcalSyncTargets } from '../gcal/discover'
import { clearWords, gcalAutoSyncEnabled } from '../gcal/manifest'
import { beginLongUserWrite } from '../daemonRuns/userWrites'
import { gcalConnectionArgs, legacyGcalConfig } from '../routes/gcal'
import type { CoreConfig } from '../server'

// Poll period of the background Google-Calendar auto-sync ticker (see createServer's tail). In
// production this is a fixed 60s poll whose EFFECTIVE cadence is the longer
// `googleCalendar.syncIntervalMinutes` debounce applied inside the tick, so shortening it here
// changes when the tick runs, not how often a sync happens.
//
// Overridable via BISMUTH_GCAL_TICK_MS for the same reason reattachGraceMs()/chatGraceMs() are:
// "did a tick happen (or, after stop(), correctly not happen)?" is only observable by waiting one
// out, and 60s is not a wait any test can make. Read fresh on every call so a test can set it
// around a single createServer().
const gcalTickMs = (): number =>
    Number(process.env.BISMUTH_GCAL_TICK_MS) || 60_000

/** Starts the Google Calendar auto-sync ticker for a server; returns its handle (undefined when off) so stop() can clear it. */
export function startGcalTicker(
    cfg: CoreConfig,
    appConfig: () => AppConfig,
): ReturnType<typeof setInterval> | undefined {
    // Background Google Calendar auto-sync (PER-CALENDAR): every `syncIntervalMinutes`, when an
    // account is connected, reconcile EVERY calendar base that has Google sync enabled — each
    // against its OWN Google calendar (resolved from that base's frontmatter, with the legacy
    // global mapping as a migration fallback). Each base-file write is picked up by the vault
    // watcher (cache-invalidate + SSE) so the open calendar refreshes. Best-effort +
    // error-tolerant; the ticker is unref'd so it never keeps the process alive, and is a
    // no-op until an account is connected (fresh test vaults never are). A run-guard prevents overlap.
    //
    // The handle is retained so stop() can clear it (see below). It has to be: this interval is
    // created fresh by every `createServer()` call, and Bun.serve()'s own `.stop()` closes the HTTP
    // listener only — it has no idea this interval exists. An uncleared ticker outlives the server
    // that made it and keeps firing for the remaining life of the PROCESS, against the vault that
    // server was given. `.unref()` does not bound that: unref only lets the process exit once
    // nothing else is pending, and says nothing about a process that stays alive for other reasons.
    // Concretely, `bun test core` runs every test file in one process, so a stopped server's ticker
    // fires during a LATER file and scans a vault path that only ever existed as an earlier file's
    // fixture — an ENOENT with no connection to whatever test is running when it lands.
    // Auto-sync writes to the user's REAL Google Calendar (Phase C of sync.ts deletes remote
    // events missing from the vault it's pointed at), so only the installed app — or a human who
    // explicitly opted in — may run this ticker at all. A dev/test/agent core on a vault COPY
    // must never sync unattended. See gcalAutoSyncEnabled (core/src/gcal/manifest.ts).
    let gcalAutoSyncAt = 0
    let gcalAutoSyncRunning = false
    if (gcalAutoSyncEnabled()) void clearWords()
    const gcalTicker = gcalAutoSyncEnabled()
        ? setInterval(() => {
              if (gcalAutoSyncRunning || !gcalStatus().connected) return
              const everyMs =
                  Math.max(
                      1,
                      appConfig().googleCalendar?.syncIntervalMinutes || 15,
                  ) * 60_000
              if (Date.now() - gcalAutoSyncAt < everyMs) return
              gcalAutoSyncAt = Date.now()
              gcalAutoSyncRunning = true
              const { policy, timeZone, theme } =
                  gcalConnectionArgs(appConfig())
              const legacy = legacyGcalConfig(appConfig())
              void (async () => {
                  const targets = await listGcalSyncTargets(cfg.vault, legacy)
                  for (const t of targets) {
                      // What Google sends is never a daemon run's change: putting it back would
                      // remove the row, and the next sync would then delete the event at Google.
                      const endWrite = beginLongUserWrite(cfg.vault, [t.basePath])
                      await gcalSync(
                          cfg.vault,
                          t.basePath,
                          t.calendarId,
                          policy,
                          timeZone,
                          theme,
                      ).catch(e =>
                          console.error(
                              `[gcal] auto-sync failed for ${t.basePath}: ${(e as Error).message}`,
                          ),
                      ).finally(endWrite)
                  }
              })()
                  // The per-base sync above is already error-tolerant; the vault SCAN that produces the
                  // list was not — listGcalSyncTargets rejects outright when the vault dir is unreadable
                  // or gone, and an uncaught rejection here surfaces as a bare process-level error with
                  // no indication of which vault it came from. Name the vault and keep the ticker alive.
                  .catch(e =>
                      console.error(
                          `[gcal] auto-sync scan failed for ${cfg.vault}: ${(e as Error).message}`,
                      ),
                  )
                  .finally(() => {
                      gcalAutoSyncRunning = false
                  })
          }, gcalTickMs())
        : undefined
    if (gcalTicker) gcalTicker.unref()
    else
        console.log(
            '[gcal] auto-sync off outside the installed app (set BISMUTH_GCAL_AUTOSYNC=1 to enable)',
        )
    return gcalTicker
}
