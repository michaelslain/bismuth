import type { MemoryNote } from '@bismuth/memory'

export declare function loadShownNotes(dir: string, channel: 'chat' | 'daemon'): Promise<MemoryNote[]>
