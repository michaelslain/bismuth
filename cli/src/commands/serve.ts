import type { CommandMap } from '../types'
import { flag, requireVault, memoryDir, out } from '../args'
import { commitVault, snapshotMessage } from '../../../core/src/backup'
import { checkOutsideWrite } from '../../../core/src/outsideWrite'

export const commands: CommandMap = {
    serve: {
        summary: 'Run the core HTTP server (graph + vault API + SSE).',
        usage: '[--port N]',
        async run(args) {
            const portArg = flag(args, 'port')
            // Loaded on use: the server adds ~0.05s to every CLI start.
            const { createServer } = await import('../../../core/src/server')
            const { takeOwnerTokenFromEnv } = await import('../../../core/src/ownerToken')
            // Before the server spawns anything: no shell or agent it starts inherits the token.
            const ownerToken = takeOwnerTokenFromEnv()
            const s = createServer({
                ownerToken,
                vault: requireVault(args),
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
