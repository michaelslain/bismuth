// core/src/openAtLogin.ts
// The `app.openAtLogin` setting: whether macOS opens the Bismuth window when the user logs in.
// The daemon has its own login item (daemon/src/lib/appAgent.ts) and starts at login either way;
// this one registers Bismuth.app itself, through the bundle's bismuth-service helper
// (`bismuth-service <command> app`, SMAppService.mainApp). Core applies the setting at boot and
// whenever `.settings` changes. A login item belongs to the machine, so the last vault whose
// setting was applied decides. darwin with a bundled app only; a no-op in dev and elsewhere.
// Never throws: a failed registration must never block the app.
import { basename, join } from 'node:path'
import { existsSync } from 'node:fs'
import { defaultExec, type Exec } from './serviceUnit'

/** What bismuth-service reports for the app. `requires-approval` means the user turned Bismuth
 *  off in System Settings → Login Items; `unknown` covers a failed or unparseable run. */
export type LoginItemStatus =
    | 'enabled'
    | 'not-registered'
    | 'requires-approval'
    | 'not-found'
    | 'unknown'

const STATUSES: LoginItemStatus[] = [
    'enabled',
    'not-registered',
    'requires-approval',
    'not-found',
]

/** The helper's one-word status line (its last line of stdout). */
export function parseLoginItemStatus(stdout: string): LoginItemStatus {
    const word = stdout.trim().split('\n').pop()?.trim() ?? ''
    return (STATUSES as string[]).includes(word)
        ? (word as LoginItemStatus)
        : 'unknown'
}

/** The setting's value from a loaded config: true only for a literal `true`. */
export function wantsOpenAtLogin(config: unknown): boolean {
    const app = (config as { app?: { openAtLogin?: unknown } } | null)?.app
    return app?.openAtLogin === true
}

/**
 * What to do, from the setting and the app's current status. PURE.
 * - `register`: the setting is on and the app is not a login item yet.
 * - `unregister`: the setting is off and the app is registered (enabled, or turned off by the
 *   user in Login Items, which still leaves it registered).
 * - `skip`: already as asked; or the setting is on but the user turned Bismuth off in Login Items,
 *   whose choice stands; or the status is unknown, so nothing is touched.
 */
export type LoginItemPlan = 'register' | 'unregister' | 'skip'

export function planOpenAtLogin(
    want: boolean,
    status: LoginItemStatus,
): LoginItemPlan {
    if (status === 'unknown') return 'skip'
    const registered = status === 'enabled' || status === 'requires-approval'
    if (want) return registered ? 'skip' : 'register'
    return registered ? 'unregister' : 'skip'
}

/** <app>/Contents/MacOS/bismuth-service when this process is the app's own core (the compiled
 *  bismuth-core sidecar, which the Tauri shell starts with BISMUTH_APP_PATH), else null. A test
 *  run or a terminal that inherited the app's environment is not the app and never touches the
 *  user's login items. */
export function loginItemHelper(
    env: NodeJS.ProcessEnv = process.env,
    execPath: string = process.execPath,
): string | null {
    const app = env.BISMUTH_APP_PATH
    if (!app || !/^bismuth-core/.test(basename(execPath))) return null
    return join(app, 'Contents', 'MacOS', 'bismuth-service')
}

export interface ApplyResult {
    plan: LoginItemPlan
    status: LoginItemStatus
    error?: string
}

/** Read the app's status and register or unregister it to match `want`. Null when there is
 *  nothing to apply (not macOS, no bundled app, helper missing). Never throws. */
export async function applyOpenAtLogin(
    want: boolean,
    opts: {
        platform?: NodeJS.Platform
        helper?: string | null
        exec?: Exec
        exists?: (path: string) => boolean
    } = {},
): Promise<ApplyResult | null> {
    const platform = opts.platform ?? process.platform
    const helper = opts.helper === undefined ? loginItemHelper() : opts.helper
    const exec = opts.exec ?? defaultExec
    const exists = opts.exists ?? existsSync
    if (platform !== 'darwin' || !helper || !exists(helper)) return null
    try {
        const read = await exec([helper, 'status', 'app'])
        const status =
            read.code === 0 ? parseLoginItemStatus(read.stdout) : 'unknown'
        const plan = planOpenAtLogin(want, status)
        if (plan === 'skip') return { plan, status }
        const r = await exec([helper, plan, 'app'])
        return r.code === 0
            ? { plan, status: parseLoginItemStatus(r.stdout) }
            : {
                  plan,
                  status: parseLoginItemStatus(r.stdout),
                  error: r.stderr.trim() || `exit ${r.code}`,
              }
    } catch (e) {
        return {
            plan: 'skip',
            status: 'unknown',
            error: e instanceof Error ? e.message : String(e),
        }
    }
}

/** Apply calls one at a time, so a quick on → off edit cannot finish out of order. */
let queue: Promise<unknown> = Promise.resolve()
export async function syncOpenAtLogin(
    config: unknown,
): Promise<ApplyResult | null> {
    const want = wantsOpenAtLogin(config)
    const run = queue.then(() => applyOpenAtLogin(want))
    queue = run.catch(() => {})
    const r = await run
    if (r?.error) console.warn(`[open-at-login] ${r.plan} failed: ${r.error}`)
    return r
}
