// Run by daemon/test/agentLimits.test.ts in a process with an environment of its own: daemon/test/support/agentLimitsProbe.ts
// for an in-app chat, in the mode that asks nothing.
import { spawnChatQuery } from '../../src/chat/spawn'
import { makeInputQueue, type ChatSession } from '../../src/chat/registry'
import { buildDenyPaths } from '../../src/visibility'
import { serveToolCalls } from '../../../daemon/test/support/toolCallModel'

const vault = process.argv[2]!
const { answers, stop } = serveToolCalls(JSON.parse(process.argv[3]!))
const input = makeInputQueue()
const session = { cwd: vault, bin: process.env.PROBE_CLAUDE, input, sink: console.error, permissionMode: 'bypassPermissions' } as unknown as ChatSession
if (!spawnChatQuery(session, await buildDenyPaths(vault, 'chat'))) process.exit(1)
input.push('PROBE-START')
for await (const m of session.q!) if (m.type === 'result') break
input.close()
stop()
console.log(JSON.stringify(answers))
process.exit(0)
