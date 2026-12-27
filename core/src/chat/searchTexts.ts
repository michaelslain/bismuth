// The searchable text of past chats, held in memory between searches. A chat's transcript is mostly
// tool output, so reading one costs far more than matching its text: only a chat that changed
// since it was read is read again. Nothing is written to disk.

/** One chat to search: `stamp` changes whenever its transcript does. A chat with none, such as one
 *  whose reply is still being written, is read on every pass. */
export type ChatToRead = {
    id: string
    stamp: string | null
    read: () => Promise<string[]>
}

/** How long a list's text outlives its last pass. Listing the chats reads it again. */
const IDLE_MS = 10 * 60 * 1000

export class SearchTexts {
    private held = new Map<string, { stamp: string | null; texts: Promise<string[]> }>()
    /** The chats each list held when it was last read, until it goes idle. */
    private lists = new Map<
        string,
        { ids: Set<string>; idle: ReturnType<typeof setTimeout> }
    >()

    constructor(private idleMs = IDLE_MS) {}

    /**
     * Visit the text of every chat of one list, in order. One transcript is read at a time, so other
     * requests are answered in between; two passes over the same chats share the reads. `read` throws
     * when a chat cannot be read: it is visited with no text and tried again next time. Text of a chat
     * that has left every list is let go.
     */
    async each<T extends ChatToRead>(
        list: string,
        chats: readonly T[],
        visit: (chat: T, texts: string[]) => void = () => {},
    ): Promise<void> {
        clearTimeout(this.lists.get(list)?.idle)
        const idle = setTimeout(() => {
            this.lists.delete(list)
            this.dropUnlisted()
        }, this.idleMs)
        // Held text never keeps a process alive on its own.
        ;(idle as { unref?: () => void }).unref?.()
        this.lists.set(list, { ids: new Set(chats.map(c => c.id)), idle })
        this.dropUnlisted()
        for (const chat of chats) visit(chat, await this.textsOf(chat))
        // The list can go idle, or lose a chat, while a long pass is still reading.
        this.dropUnlisted()
    }

    private dropUnlisted(): void {
        const lists = [...this.lists.values()]
        for (const id of this.held.keys())
            if (!lists.some(l => l.ids.has(id))) this.held.delete(id)
    }

    private async textsOf({ id, stamp, read }: ChatToRead): Promise<string[]> {
        let entry = this.held.get(id)
        if (!entry || entry.stamp !== stamp) {
            entry = { stamp, texts: read() }
            if (stamp === null) this.held.delete(id)
            else this.held.set(id, entry)
        }
        try {
            return await entry.texts
        } catch {
            if (this.held.get(id) === entry) this.held.delete(id)
            return []
        }
    }
}
