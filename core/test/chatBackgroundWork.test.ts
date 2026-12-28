import { expect, test } from 'bun:test'
import { newBackgroundWork } from '../src/chatBackgroundWork'

const started = (task_id: string, task_type?: string, over = {}) => ({ subtype: 'task_started', task_id, task_type, ...over })
const frame = (running: number) => ({ type: 'background', running }) as const

test('counts shells and workflows until each ends', () => {
    const w = newBackgroundWork()
    expect(w.observe(started('a', 'local_bash'))).toEqual([frame(1)])
    expect(w.observe(started('a', 'local_bash'))).toEqual([])
    expect(w.observe(started('b', 'local_workflow'))).toEqual([frame(2)])
    expect(w.observe({ subtype: 'task_updated', task_id: 'a', patch: { is_backgrounded: true } })).toEqual([])
    expect(w.observe({ subtype: 'task_updated', task_id: 'a', patch: { status: 'killed' } })).toEqual([frame(1)])
    expect(w.observe({ subtype: 'task_notification', task_id: 'a', status: 'stopped' })).toEqual([])
    expect(w.observe({ subtype: 'task_notification', task_id: 'b', status: 'completed' })).toEqual([frame(0)])
})

test('leaves out subagents, housekeeping and other messages', () => {
    const w = newBackgroundWork()
    expect(w.observe(started('a', 'local_agent'))).toEqual([])
    expect(w.observe(started('b'))).toEqual([])
    expect(w.observe(started('c', 'local_bash', { skip_transcript: true }))).toEqual([])
    expect(w.observe({ subtype: 'init' })).toEqual([])
    expect(w.level()).toEqual(frame(0))
})

test('ends with the child', () => {
    const w = newBackgroundWork()
    expect(w.end()).toEqual([])
    w.observe(started('a', 'local_bash'))
    expect(w.end()).toEqual([frame(0)])
    expect(w.end()).toEqual([])
})
