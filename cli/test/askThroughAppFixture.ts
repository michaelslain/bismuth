// Runs in its own process for askThroughApp.test.ts: a core serving BISMUTH_VAULT, and `bismuth` commands in the
// sandbox that core gives a Goose chat there. Prints one JSON line per command.
import { join } from 'node:path'
import { confineArgv, resolveConfinement } from '../../core/src/agentBackends/confinement'
import { createServer } from '../../core/src/server'

const vault = process.env.BISMUTH_VAULT!
const commands = JSON.parse(process.argv[2]!) as string[][]
const server = createServer({ vault, port: 0 })
const c = await resolveConfinement('goose', vault, 'goose')
if (c.kind !== 'wrapped') throw new Error(`not wrapped: ${JSON.stringify(c)}`)
for (const args of commands) {
    const argv = args[0] === 'bismuth' ? [process.execPath, 'run', join(import.meta.dir, '../src/index.ts'), ...args.slice(1)] : args
    const p = Bun.spawn(confineArgv(argv, c), {
        cwd: vault,
        env: { ...process.env, BISMUTH_AGENT_CHANNEL: 'chat' },
        stdout: 'pipe',
        stderr: 'pipe',
    })
    const [stdout, stderr, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited])
    console.log(JSON.stringify({ code, stdout, stderr }))
}
server.stop(true)
process.exit(0)
