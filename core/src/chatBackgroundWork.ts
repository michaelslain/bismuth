// core/src/chatBackgroundWork.ts
// How many background shells and workflows one Claude chat has running, as `background` ChatFrames. They
// outlive the reply that started them and end with the chat's `claude` child, so the app must know of
// them before it ends a chat nobody asked it to end. Subagents are counted by chatSubagentRoster.ts.
// PURE: no Bun or node imports.

export type BackgroundFrame = { type: 'background'; running: number }

/** The SDK `task_started`, `task_updated` and `task_notification` fields read here. */
type TaskMessage = {
    subtype?: string
    task_id?: string
    task_type?: string
    skip_transcript?: boolean
    patch?: { status?: string }
}

const ENDED = new Set(['completed', 'failed', 'killed', 'stopped'])

export type BackgroundWork = {
    /** Feed a `system` message; answers a frame when the count changed. */
    observe(msg: unknown): BackgroundFrame[]
    /** The count as it stands: what a reconnecting window is told. */
    level(): BackgroundFrame
    /** The child is gone, and its tasks with it. */
    end(): BackgroundFrame[]
}

export function newBackgroundWork(): BackgroundWork {
    const tasks = new Set<string>()
    const level = (): BackgroundFrame => ({ type: 'background', running: tasks.size })
    return {
        level,
        observe(raw) {
            const msg = raw as TaskMessage
            const id = msg.task_id
            if (!id) return []
            const before = tasks.size
            if (msg.subtype === 'task_started') {
                // Subagents have rows of their own; a housekeeping task is nothing the person started.
                const kind = msg.task_type ?? ''
                if (kind && !kind.includes('agent') && msg.skip_transcript !== true) tasks.add(id)
            } else if (msg.subtype === 'task_notification' || ENDED.has(msg.patch?.status ?? '')) tasks.delete(id)
            return tasks.size === before ? [] : [level()]
        },
        end() {
            if (tasks.size === 0) return []
            tasks.clear()
            return [level()]
        },
    }
}
