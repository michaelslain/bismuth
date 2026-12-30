// core/src/server/cli.ts

import { resolve } from 'node:path'
import { readMcpRegisterWith } from '../settings'
import { ensureBismuthInstalled } from '../bismuthInstall'
import { bootDoctor } from '../doctor/routes'
import { startOwnerWatchdog } from '../ownerWatch'
import { takeOwnerTokenFromEnv } from '../ownerToken'
import type { CoreConfig } from '../server'
import { isBuiltinTheme } from '../theme/tokens'
import { writeSampleVault } from '../sampleVault/write'
import { runsServer } from '../commandWriter'
import { cliArg } from './cliArg'

/** `--write-sample <folder>`: the setup's sample vault, asked for by the desktop app before any vault is open. Makes
 *  it and ends the process: 0 when it is there, else 1 with the reason as the last line on stderr. */
async function writeSampleAndExit(folder: string): Promise<never> {
    const theme = cliArg('theme') ?? ''
    try {
        await writeSampleVault(folder, { theme: isBuiltinTheme(theme) ? theme : undefined })
        process.exit(0)
    } catch (e) {
        console.error((e as Error).message)
        process.exit(1)
    }
}

/** The standalone entry (`bun core/src/server.ts --vault ...`): boots one server and its owner/installer watchers. */
export function runStandalone(
    createServer: (cfg: CoreConfig) => { port: number | undefined },
): void {
    // First, before anything is spawned: the token must not reach a shell, agent or tool that core starts.
    const ownerToken = takeOwnerTokenFromEnv()
    const sample = cliArg('write-sample')
    if (sample) return void writeSampleAndExit(resolve(sample))
    const vault = cliArg('vault') ?? process.env.BISMUTH_VAULT
    const memory = cliArg('memory') ?? process.env.BISMUTH_MEMORY
    if (!vault || !memory) {
        console.error(
            'usage: server --vault <2nd-brain dir> --memory <3rd-brain dir> [--port n]',
        )
        process.exit(1)
    }
    // the server of the app writes for the person, whatever started the app
    if (!process.env.BISMUTH_APP_PID) runsServer()
    const portArg = cliArg('port')
    const s = createServer({
        // a write that stands in a folder moves the whole process, and a relative path with it (standIn.ts)
        vault: resolve(vault),
        memory: resolve(memory),
        port: portArg ? Number(portArg) : 4321,
        ownerToken,
    })
    console.log(`core listening on http://localhost:${s.port}`)

    // Self-terminate when the owning desktop app process is gone, so we never leave an
    // orphaned core behind a crashed / force-quit app (Tauri's RunEvent::Exit doesn't fire
    // then) or after the window owning an open-folder sibling backend closes. The Tauri shell
    // passes BISMUTH_APP_PID; open-folder siblings inherit it via Bun.spawn's env. Absent in dev
    // (`bun run dev:browser`) → no-op. signal 0 only probes liveness; the timer is unref'd so it never
    // keeps the process alive on its own. This timer runs on the JS thread, so a stuck thread never
    // runs it: the out-of-process watchdog (ownerWatch.ts) SIGKILLs core if it is still alive 20 s
    // after the app is gone.
    const ownerPid = Number(process.env.BISMUTH_APP_PID)
    if (Number.isInteger(ownerPid) && ownerPid > 0) {
        setInterval(() => {
            try {
                process.kill(ownerPid, 0)
            } catch {
                console.log(`core exiting: owner app pid ${ownerPid} is gone`)
                process.exit(0)
            }
        }, 5000).unref()
        startOwnerWatchdog(ownerPid)
    }

    // Bundled app: ensure the machine-wide bismuth CLI + MCP are installed/current from the
    // staged tools resource (BISMUTH_INSTALL_SRC). Version-gated → no-op when unchanged.
    // Best-effort + non-blocking; never crashes the server.
    if (process.env.BISMUTH_INSTALL_SRC) {
        // `mcp.registerWith` names the OTHER agent CLIs the user opted into (Claude always registers).
        // Read here rather than inside the installer so bismuthInstall.ts stays settings-agnostic and
        // unit-testable; an unreadable settings file yields [] and changes nothing.
        readMcpRegisterWith(vault)
            .catch(() => [] as string[])
            .then(registerWith =>
                ensureBismuthInstalled(
                    process.env.BISMUTH_INSTALL_SRC,
                    undefined,
                    { registerWith },
                ),
            )
            .then(r => {
                console.log(`bismuth tools: ${r.action}`)
                for (const w of r.warnings) console.warn(`bismuth tools: ${w}`)
            })
            .catch(e =>
                console.warn(
                    `bismuth tools install failed: ${e?.message ?? e}`,
                ),
            )
            // Then the doctor's SAFE repairs (stale links, old-home service units, orphan files).
            // Destructive ones stay pending for the launch toast. Runs after the ensure settles so
            // it sees the freshly installed state; bootDoctor never throws.
            .then(async () => {
                if (process.env.BISMUTH_NO_BOOT_DOCTOR === '1') return
                for (const line of await bootDoctor(vault)) console.log(line)
            })
    }
}
