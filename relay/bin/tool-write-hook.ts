#!/usr/bin/env bun
// PostToolUse hook, for the tools that write a file: tells core what the call changed, so the lines it wrote in a note are
// marked as ai's (core's `POST /relay/tool-write`). Fires only for a call that worked, inside subagents too. A file that is
// no markdown is not told of.
import { hook, postRelay } from '../lib/report.ts'

hook(async input => {
    const { tool_input: asked, tool_response: response } = input
    const path = response?.filePath ?? asked?.file_path
    if (typeof path !== 'string' || !/\.md$/i.test(path)) return
    await postRelay('/relay/tool-write', { path, cwd: input.cwd, response: { ...response, structuredPatch: undefined } })
})
