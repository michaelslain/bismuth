// Backends command group for the `bismuth` CLI.
//
// `bismuth backends` answers "which agent CLIs work on this machine, and what will Bismuth do with
// each?" The catalog (core/src/agentBackends/catalog.ts) declares what each CLI *can* do; this
// reports what is actually installed here, which is a different question and the one you want when
// a chat tab shows a setup screen.
//
// `bismuth backends` itself is read-only and cheap: it resolves binaries and asks for version strings
// (`--latest` also asks npm or GitHub which is newest). It never runs an agent turn, authenticates,
// spends money, starts a daemon, or writes config. `update`, `config` and `open` act on one provider,
// the same actions the chat's model dialog has, and are the person's alone: they install software,
// show and write a file that can hold keys, and start a program outside any sandbox. Registering Bismuth's MCP
// server with a CLI is deliberately NOT here — that writes to files the user owns, so it stays an
// explicit `bismuth install --mcp <cli>`.
import type { CommandMap } from '../types'
import { bool, fail, flag, out, positionals } from '../args'
import { stdinText } from '../stdin'
import { call, resolveCore } from '../http'
import {
    checkBackends,
    type BackendReport,
} from '../../../core/src/agentBackends/doctor'
import { BACKEND_LIST, type BackendId } from '../../../core/src/agentBackends/catalog'
import { providerId, readProviderConfig, saveProviderConfig } from '../../../core/src/agentBackends/providerConfig'
import { providerStatus, updateProvider } from '../../../core/src/agentBackends/providerUpdates'
import { cliIsAgentHand } from '../../../core/src/visibilityCliGate'
import type { UiReply } from '../../../core/src/uiControl'
import {
    installFreeAgent,
    type FreeAgentProgress,
} from '../../../core/src/freeAgent'

/** The hint shown under "Not installed:". opencode's is overridden HERE, in formatting only —
 *  `catalog.ts`'s `installHint` is also what the chat error frame shows, and must stay untouched. */
export function formatBackendHint(id: string, hint: string): string {
    return id === 'opencode'
        ? 'run `bismuth backends setup-free` for a free agent (no account), or install from opencode.ai'
        : hint
}

/** One human-readable line per backend. `--json` (via `out`) is the machine path; this is the
 *  default because the common use is a person checking why a provider won't start. */
function formatTable(reports: (BackendReport & { latest?: string | null; newer?: boolean })[]): string {
    const rows = reports.map(r => {
        // An adapter is fetched by npx on first use, so it has no installed version to show and must not
        // get a bare ✓ — the runner being present says nothing about whether the bridge will run.
        const state = r.adapterPackage
            ? `adapter → ${r.adapterPackage}`
            : r.installed
              ? r.problem
                  ? `! ${r.problem}`
                  : (r.version ?? 'installed') + (r.newer ? ` (${r.latest} is out)` : '')
              : 'not installed'
        const surfaces = [
            r.surfaces.chat ? 'chat' : null,
            r.surfaces.terminal ? 'terminal' : null,
            r.surfaces.relayReporting !== 'none'
                ? `relay:${r.surfaces.relayReporting}`
                : null,
            r.surfaces.daemon ? 'daemon' : null,
            r.surfaces.mcp !== 'none' ? `mcp:${r.surfaces.mcp}` : null,
            `memory:${r.surfaces.memory}`,
            r.surfaces.localModel ? 'local' : null,
        ]
            .filter(Boolean)
            .join(' ')
        const mark = r.adapterPackage
            ? '~'
            : r.installed && !r.problem
              ? '✓'
              : r.installed
                ? '!'
                : '·'
        return { mark, id: r.id, state, surfaces, hint: r.installHint }
    })
    const idW = Math.max(...rows.map(r => r.id.length), 7)
    const stateW = Math.max(...rows.map(r => r.state.length), 5)
    const lines = rows.map(
        r =>
            `${r.mark} ${r.id.padEnd(idW)}  ${r.state.padEnd(stateW)}  ${r.surfaces}`,
    )
    const missing = rows.filter(r => r.hint)
    if (missing.length) {
        lines.push('')
        lines.push('Not installed:')
        for (const m of missing)
            lines.push(`  ${m.id}: ${formatBackendHint(m.id, m.hint!)}`)
    }
    return lines.join('\n')
}

/** The provider a command names, refusing an ai session. */
function ownProvider(args: string[], command: string, ask: string): BackendId {
    if (cliIsAgentHand()) fail(`backends ${command} is owner-only: ask the person to ${ask}`)
    const [id] = positionals(args, ['json', 'pretty', 'path', 'stdin'])
    const ids = BACKEND_LIST.filter(b => !b.hidden).map(b => b.id)
    if (!id) fail(`usage: bismuth backends ${command} <id>, one of ${ids.join(', ')}`)
    try {
        return providerId(id)
    } catch {
        fail(`no ai provider "${id}": one of ${ids.join(', ')}`)
    }
}

type Install = typeof installFreeAgent

/** `bismuth backends setup-free [--json]`. The installer is injectable so tests never download.
 *  Exit code 1 (via `process.exitCode`, so output flushes) when the install ends in `phase:'error'`. */
export async function runSetupFree(
    args: string[],
    install: Install = installFreeAgent,
): Promise<void> {
    const json = bool(args, 'json')
    let lastPhase = ''
    let lastMb = -1
    const onProgress = (p: FreeAgentProgress) => {
        if (json) return
        if (p.phase === 'downloading') {
            const mb = Math.floor((p.received ?? 0) / 1048576)
            if (lastPhase === 'downloading' && mb === lastMb) return
            lastMb = mb
            lastPhase = p.phase
            const total = p.total ? ` / ${Math.round(p.total / 1048576)}` : ''
            console.log(`downloading opencode ${mb}${total} MB`)
            return
        }
        if (p.phase === lastPhase) return
        lastPhase = p.phase
        if (p.phase === 'verifying') console.log('checking the download…')
        else if (p.phase === 'installing') console.log('installing…')
    }
    const final = await install(undefined, onProgress)
    if (final.phase === 'error') process.exitCode = 1
    if (json) {
        out(final, args)
        return
    }
    if (final.phase === 'error') {
        console.error(`error: ${final.message ?? 'could not set up the free agent'}`)
    } else if (final.action === 'already-installed') {
        console.log(`ready: opencode already installed at ${final.path ?? 'PATH'}`)
    } else {
        console.log(`ready: opencode ${final.version ?? ''} (installed)`.replace('  ', ' '))
    }
}

export const commands: CommandMap = {
    'backends setup-free': {
        summary:
            'Download opencode into ~/.bismuth/agents/bin so chat can run on free models (no account)',
        usage: '[--json]',
        run: async args => runSetupFree(args),
    },
    'backends update': {
        summary: 'Update one agent CLI in place, with the package manager or updater that installed it; owner only',
        usage: '<id> [--json]',
        run: async args => {
            const id = ownProvider(args, 'update', 'run it')
            const before = await providerStatus(id)
            if (!before.installed) fail(`${id} is not installed`)
            if (!bool(args, 'json')) console.log(`updating ${id} ${before.version ?? ''}…`)
            const problem = await updateProvider(id)
            let after = await providerStatus(id)
            // Only an unchanged version needs asking whether it is the newest.
            if (!problem && after.version === before.version) after = await providerStatus(id, { latest: true })
            if (problem) process.exitCode = 1
            if (bool(args, 'json')) return out(after, args)
            if (problem) console.error(`error: ${problem}`)
            else
                console.log(
                    after.version !== before.version
                        ? `${id} ${before.version ?? '(did not start)'} -> ${after.version}`
                        : after.latest && !after.newer
                          ? `${id} ${after.version} is the newest version`
                          : `${id} is still ${after.version}: ${after.latest ? `${after.latest} is out` : 'could not check for a newer version'}`,
                )
        },
    },
    'backends config': {
        summary:
            "Print one agent CLI's own config file, or save it from --content or --stdin; --path prints where it is; owner only",
        usage: '<id> [--path] [--content <text> | --stdin]',
        run: async args => {
            const id = ownProvider(args, 'config', 'open it from the model dialog of a chat')
            const file = await readProviderConfig(id)
            const text = bool(args, 'stdin') ? await stdinText() : flag(args, 'content')
            if (text !== undefined) {
                // a failed command in front of the pipe sends nothing
                if (!text.trim() && file.text?.trim()) fail(`nothing to save: ${file.path} is left as it is`)
                await saveProviderConfig(id, text, file.text)
                console.log(`saved ${file.path}`)
            } else if (bool(args, 'path')) console.log(file.path)
            else if (file.text === null) fail(`${id} has no config file yet: --content or --stdin makes ${file.path}`)
            else process.stdout.write(file.text)
        },
    },
    'backends open': {
        summary: 'Open a terminal tab in the running app with one agent CLI started in it; owner only',
        usage: '<id> [--window <id>] [--api <url>]',
        run: async args => {
            const id = ownProvider(args, 'open', 'open it from the model dialog of a chat')
            const reply = (await call(
                resolveCore(args),
                'POST',
                '/agents/provider/open',
                { id, windowId: flag(args, 'window') },
                base => `could not reach a running Bismuth app at ${base}: open the app, or pass --api <url>`,
            )) as UiReply
            if (!reply?.ok) fail(reply?.error ?? 'the app did not open the terminal')
            out(reply.result, args)
        },
    },
    backends: {
        summary:
            'List agent backends: which CLIs are installed here, and which surfaces each supports',
        usage: '[--json] [--installed] [--latest]',
        run: async args => {
            const all = await checkBackends()
            const shown = bool(args, 'installed') ? all.filter(r => r.installed) : all
            const reports = bool(args, 'latest')
                ? await Promise.all(
                      shown.map(async r => {
                          if (!r.installed || r.adapterPackage) return r
                          const { latest, newer } = await providerStatus(r.id as BackendId, { latest: true })
                          return { ...r, latest, newer }
                      }),
                  )
                : shown
            // `--json` is handled by out(); the readable table is the default for a human debugging a
            // provider that won't start.
            if (bool(args, 'json')) {
                out(reports, args)
                return
            }
            console.log(formatTable(reports))
        },
    },
}
