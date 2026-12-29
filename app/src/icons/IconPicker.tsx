// app/src/icons/IconPicker.tsx
//
// A searchable grid of every emoji and every Phosphor Regular icon (~1,500, lazily loaded from
// assets/icons/icon-library.json — see registry.ts + iconLibrary.ts). Used by the file tree's right-click
// "Set icon" on files (writes the `icon:` frontmatter) and folders (writes the
// folder-icon override).
//
// This is now a thin preset over the shared <SymbolGallery> (ui/gallery): the grid,
// search, capping, and "showing X of Y" hint all live there, driven by `iconOrEmojiSource`.
import { createMemo, untrack } from 'solid-js'
import SymbolGallery from '../ui/gallery/SymbolGallery'
import { iconOrEmojiSource, withCurrentShown } from '../ui/gallery/sources'
import { iconLibraryState, loadIconLibrary } from './iconLibrary'
import { libraryNameFor } from './registry'

type Props = {
    /** Placeholder / heading for the search box. */
    title?: string
    /** Currently-selected icon name or emoji, highlighted in the grid. */
    current?: string
    /** The picked icon's name, or the emoji itself: both are what `icon:` holds. */
    onPick: (icon: string) => void
    /** When provided, shows a "Reset to default" action that clears the icon. */
    onClear?: () => void
    onClose: () => void
}

export function IconPicker(props: Props) {
    // One new try per opening: the source itself lists emoji alone after a failed load, and never loops on it.
    if (untrack(iconLibraryState) === 'failed') void loadIconLibrary()
    // A stored value may be a canonical or legacy name (`Bot`, `LiHouse`) — highlight the
    // library icon it draws as (`Robot`, `House`). Re-evaluated once the library loads.
    const current = createMemo(() => {
        iconLibraryState()
        return libraryNameFor(props.current) ?? props.current
    })
    const source = createMemo(() => withCurrentShown(iconOrEmojiSource, current()))
    return (
        <SymbolGallery
            source={source()}
            title={props.title}
            current={current()}
            onPick={props.onPick}
            onClear={props.onClear}
            clearLabel="reset to default icon"
            onClose={props.onClose}
        />
    )
}
