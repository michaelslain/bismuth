// Which kanban cards are folded, remembered across reloads. A card is open unless its key is
// stored here. Plain logic over a `Storage`, so a test passes its own.

const PREFIX = 'bismuth.kanban.fold:'

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

const defaultStore = (): Store | undefined =>
    typeof localStorage === 'undefined' ? undefined : localStorage

/** One card's key: its file, plus its title when the card is a row stored inside a base file
 *  (every such row shares the base's path; its index shifts when a row above it is deleted). */
export function cardFoldKey(path: string, storedTitle?: string): string {
    return storedTitle === undefined ? path : `${path}#${storedTitle}`
}

export function isCardFolded(key: string, store = defaultStore()): boolean {
    try {
        return store?.getItem(PREFIX + key) === '1'
    } catch {
        return false
    }
}

export function setCardFolded(
    key: string,
    folded: boolean,
    store = defaultStore(),
): void {
    try {
        if (folded) store?.setItem(PREFIX + key, '1')
        else store?.removeItem(PREFIX + key)
    } catch {
        // A full or blocked store only loses the memory; the fold itself still works.
    }
}
