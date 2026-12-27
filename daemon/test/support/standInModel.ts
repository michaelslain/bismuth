// A reply of the Messages API as the event stream `claude` reads, for the probes that stand in for the model.

export const stream = (blocks: Record<string, any>[], model: string) => {
    const events: Record<string, any>[] = [
        { type: 'message_start', message: { id: `msg_${crypto.randomUUID()}`, type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } },
    ]
    blocks.forEach((b, index) => {
        const tool = b.type === 'tool_use'
        events.push(
            { type: 'content_block_start', index, content_block: tool ? { ...b, input: {} } : { type: 'text', text: '' } },
            { type: 'content_block_delta', index, delta: tool ? { type: 'input_json_delta', partial_json: JSON.stringify(b.input) } : { type: 'text_delta', text: b.text } },
            { type: 'content_block_stop', index },
        )
    })
    const stop = blocks.some(b => b.type === 'tool_use') ? 'tool_use' : 'end_turn'
    events.push({ type: 'message_delta', delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 1 } }, { type: 'message_stop' })
    return new Response(events.map(e => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(''), {
        headers: { 'content-type': 'text/event-stream' },
    })
}
