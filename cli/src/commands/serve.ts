import type { CommandMap } from '../types'
import { flag, requireVault, memoryDir, out, fail } from '../args'
import { cliGateChannel } from '../../../core/src/visibilityCliGate'
import { commitVault, snapshotMessage } from '../../../core/src/backup'
import { checkOutsideWrite } from '../../../core/src/outsideWrite'

export const commands: CommandMap = {
    serve: {
        summary: 'Run the core HTTP server (graph + vault API + SSE).',
        usage: '[--port N]',
        async run(args) {
            const portArg = flag(args, 'port')
            const vault = requireVault(args)
            // A core an ai session starts answers whoever holds its token as the owner, and its boot rewrites
            // and follows files as if it could read every one, so it starts only where nothing is hidden.
            const channel = cliGateChannel()
            if (channel) {
                const { vaultHidesFrom } = await import('../../../core/src/visibilityFilter')
                if (await vaultHidesFrom(vault, channel).catch(() => true))
                    fail(
                        'refused: this vault hides notes from AI sessions, and a server one of them starts would answer it as the owner; use the running app, or ask the person to run `bismuth serve`',
                    )
            }
            // Loaded on use: the server adds ~0.05s to every CLI start.
            const { createServer } = await import('../../../core/src/server')
            const { takeOwnerTokenFromEnv } = await import('../../../core/src/ownerToken')
            // Before the server spawns anything: no shell or agent it starts inherits the token.
            const ownerToken = takeOwnerTokenFromEnv()
            const s = createServer({
                ownerToken,
                vault,
                memory: memoryDir(args),
                port: portArg ? Number(portArg) : 4321,
            })
            out(`core listening on http://localhost:${s.port}`, args)
            // The Bun.serve instance keeps the process alive on its own; don't block.
        },
    },

    backup: {
        summary: 'Commit a git snapshot of the vault (local only).',
        async run(args) {
            const vault = requireVault(args)
            checkOutsideWrite(vault, { ahead: true })
            const committed = await commitVault(vault, snapshotMessage())
            out(committed ? 'committed' : 'nothing to commit', args)
        },
    },
}
