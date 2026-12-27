// Run by agentLimits.test.ts in a process with an environment of its own. Drives the real `claude`, with the
// options a daemon session starts with, through the tool calls it is given, one after another, against a stand-in
// for the Messages API. Prints what each answered, as one JSON line. A chat has core/test/support/chatLimitsProbe.ts.
import { query } from '@anthropic-ai/claude-agent-sdk'
import { buildDenyPaths } from '../../../core/src/visibility.ts'
import type { VaultContext } from '../../src/lib/config.ts'
import { buildQueryOptions } from '../../src/daemon/session.ts'
import { serveToolCalls } from './toolCallModel.ts'

const vault = process.argv[2]!
const calls = JSON.parse(process.argv[3]!) as [string, Record<string, unknown>][]
const { answers, stop } = serveToolCalls(calls)

const ctx = { root: vault, name: 'probe', memoryDir: `${vault}/.daemon/memory` } as unknown as VaultContext
const options = buildQueryOptions(ctx, undefined, undefined, { persona: 'probe', claudeBin: process.env.PROBE_CLAUDE }, await buildDenyPaths(vault, 'daemon'))
for await (const _ of query({ prompt: 'PROBE-START', options: { ...options, maxTurns: calls.length + 3 } }));
stop()
console.log(JSON.stringify(answers))
