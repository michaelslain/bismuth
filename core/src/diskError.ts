// What a full disk says, in plain words. The system gives a code and the name of the call that failed.
const SAID: Record<string, string> = {
    ENOSPC: 'the disk is full. Free some space and run it again',
    EDQUOT: 'your share of the disk is used up. Free some space and run it again',
    EFBIG: 'a file is larger than this disk or this shell allows',
    EROFS: 'the disk can only be read',
}

/** Why a write failed, for the person: a full disk in plain words, anything else as it was said. */
export function whyStopped(e: unknown): string {
    const { code, message } = (e ?? {}) as { code?: string; message?: string }
    return SAID[code ?? ''] ?? message ?? String(e)
}
