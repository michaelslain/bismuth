// app/src/AnkiImportModal.tsx
// "Import from Anki": choose an .apkg or .colpkg, see which decks it holds and what comes with them,
// pick the folder, import. Opened by the `import-anki` command (the [+] menu, the palette, the File
// menu) and by dropping a package on the file tree. Choosing a file runs core's import as a dry run,
// so the list shown is exactly what the import button then writes.
import { createSignal, For, onCleanup, onMount, Show, type Component } from 'solid-js'
import FormModal from './ui/FormModal'
import ModalHeader from './ui/ModalHeader'
import ModalBody from './ui/ModalBody'
import ModalFooter from './ui/ModalFooter'
import ErrorText from './ui/ErrorText'
import FilePicker from './ui/FilePicker'
import ListRow from './ui/ListRow'
import PathField from './ui/PathField'
import RowList from './ui/RowList'
import SettingsField from './ui/SettingsField'
import SettingsGrid from './ui/SettingsGrid'
import Text from './ui/Text'
import TextButton from './ui/TextButton'
import TextInput from './ui/TextInput'
import { pushFailureToast, pushToast } from './ui/ToastHost'
import { isConfirmKey } from './ui/widgetKeys'
import { api } from './api'
import { pickFile } from './appWindow'
import { isTauri } from './platform'
import { plural } from './plural'
import {
    ANKI_EXTENSIONS,
    deckName,
    importedToast,
    importLosses,
    importSummary,
    type AnkiSource,
} from './ankiImportModel'
import type { AnkiImportResult } from '../../core/src/ankiImport/run'
import styles from './AnkiImportModal.module.css'

export type AnkiImportModalProps = {
    onClose: () => void
    /** The import landed; App opens the first deck. */
    onImported: (result: AnkiImportResult) => void
    /** A package already chosen (dropped on the file tree). */
    initialSource?: AnkiSource
    initialFolder?: string
    /** Replaces the file dialog. A story hands back a sample deck. */
    choose?: () => Promise<AnkiSource | null>
}

const DEFAULT_FOLDER = 'Anki'

const AnkiImportModal: Component<AnkiImportModalProps> = props => {
    const [source, setSource] = createSignal<AnkiSource | null>(null)
    // What the file field shows: the typed or picked path, or the name of a file only its bytes are known of.
    const [shown, setShown] = createSignal('')
    const [folder, setFolder] = createSignal(props.initialFolder || DEFAULT_FOLDER)
    const [plan, setPlan] = createSignal<AnkiImportResult | null>(null)
    const [error, setError] = createSignal<string | null>(null)
    const [busy, setBusy] = createSignal<'reading' | 'importing' | null>(null)
    let picker: HTMLInputElement | undefined
    // The path core reads the chosen package from, and the folder the shown plan was made for.
    let file: string | null = null
    let checked = ''
    // Only the newest check may answer; closing the dialog drops whatever is still running.
    let run = 0
    onCleanup(() => run++)

    const into = () => folder().trim() || DEFAULT_FOLDER

    const check = async () => {
        const from = source()
        if (!from) return
        const mine = ++run
        checked = into()
        setBusy('reading')
        setError(null)
        try {
            if (file === null) {
                const path = 'path' in from ? from.path : await api.stageTmpFile(from.name, await from.bytes())
                if (mine !== run) return
                file = path
            }
            const next = await api.importAnki({ file, into: checked, dryRun: true })
            if (mine === run) setPlan(next)
        } catch (e) {
            if (mine !== run) return
            setPlan(null)
            setError((e as Error).message)
        } finally {
            if (mine === run) setBusy(null)
        }
    }

    const take = (next: AnkiSource | null) => {
        // [browse] stays live while an import writes; a file picked then is ignored
        if (!next || busy() === 'importing') return
        file = null
        setPlan(null)
        setSource(next)
        setShown('path' in next ? next.path : next.name)
        void check()
    }

    const commitPath = () => {
        const from = source()
        const path = shown().trim()
        if (!path) return
        // The same file again is a retry once it failed. It keeps its source: a browser file's bytes
        // are only there, and the field shows just its name.
        if (from && path === ('path' in from ? from.path : from.name)) {
            if (error() && busy() !== 'importing') void check()
            return
        }
        take({ name: path.split('/').pop() ?? path, path })
    }

    const choose = async () => {
        if (props.choose) return take(await props.choose())
        if (!isTauri()) return picker?.click()
        const path = await pickFile({
            title: 'Choose an Anki deck',
            filters: [{ name: 'Anki deck', extensions: ANKI_EXTENSIONS }],
        })
        if (path) take({ name: path.split('/').pop() ?? path, path })
    }

    onMount(() => take(props.initialSource ?? null))

    const commitFolder = () => {
        if (source() && (into() !== checked || error()) && busy() !== 'importing') void check()
    }

    const importNow = async () => {
        if (!file || busy() || !plan()) return
        // The folder was edited and not committed yet: show what that folder gives first.
        if (into() !== checked) return void check()
        const mine = ++run
        setBusy('importing')
        setError(null)
        try {
            const done = await api.importAnki({ file, into: checked })
            pushToast(importedToast(done))
            props.onImported(done)
            if (mine === run) props.onClose()
        } catch (e) {
            // closed meanwhile: the import went on without the dialog, so its failure is a toast
            if (mine !== run) return void pushFailureToast(`Anki import failed: ${(e as Error).message}`, e)
            setError((e as Error).message)
            setBusy(null)
        }
    }

    return (
        <FormModal onClose={props.onClose} width={560} closeOnBackdrop={false} label="import from anki">
            <ModalHeader title="import from anki" onClose={props.onClose} />
            <ModalBody>
                <SettingsGrid>
                    <SettingsField
                        label="deck file"
                        hint={
                            source()
                                ? undefined
                                : 'in anki: file > export, with scheduling information and media ticked'
                        }
                    >
                        <PathField
                            value={shown()}
                            onInput={setShown}
                            onCommit={commitPath}
                            onBrowse={() => void choose()}
                            placeholder="your .apkg or .colpkg"
                            label="Anki deck file"
                        />
                    </SettingsField>
                    <Show when={source()}>
                        <SettingsField label="into folder">
                            <TextInput
                                value={folder()}
                                onInput={setFolder}
                                onBlur={commitFolder}
                                onKeyDown={(e: KeyboardEvent) => {
                                    if (isConfirmKey(e)) {
                                        e.preventDefault()
                                        commitFolder()
                                    }
                                }}
                                disabled={busy() === 'importing'}
                                placeholder={DEFAULT_FOLDER}
                                spellcheck={false}
                                autocapitalize="off"
                                autocorrect="off"
                            />
                        </SettingsField>
                    </Show>
                </SettingsGrid>
                <Show when={busy() === 'reading' && !plan()}>
                    <Text as="div" size="ui" tone="muted">
                        reading the file…
                    </Text>
                </Show>
                <Show when={plan()}>
                    {p => (
                        <>
                            <RowList maxHeight="var(--list-max-h)">
                                <For each={p().decks}>
                                    {d => (
                                        <ListRow
                                            trailing={
                                                <Text as="span" inherit tone="muted">
                                                    {plural(d.cards, 'card')}
                                                </Text>
                                            }
                                        >
                                            <Text as="span" inherit truncate>
                                                {deckName(d.path, p().into)}
                                            </Text>
                                        </ListRow>
                                    )}
                                </For>
                            </RowList>
                            <div class={styles.notes}>
                                <Text as="div" size="ui" tone="muted" data-testid="anki-summary">
                                    {importSummary(p())}
                                </Text>
                                <For each={importLosses(p())}>
                                    {line => (
                                        <Text as="div" size="ui" tone="warning">
                                            {line}
                                        </Text>
                                    )}
                                </For>
                            </div>
                        </>
                    )}
                </Show>
                <Show when={error()}>{e => <ErrorText>{e()}</ErrorText>}</Show>
                <FilePicker
                    ref={el => (picker = el)}
                    accept={ANKI_EXTENSIONS.map(ext => `.${ext}`).join(',')}
                    onPick={files => take({ name: files[0].name, bytes: () => files[0].arrayBuffer() })}
                />
            </ModalBody>
            <ModalFooter>
                <TextButton onClick={props.onClose}>{busy() === 'importing' ? 'close' : 'cancel'}</TextButton>
                <TextButton primary onClick={() => void importNow()} disabled={!plan() || busy() !== null}>
                    {busy() === 'importing'
                        ? 'importing…'
                        : plan()
                          ? `import ${plural(plan()!.cards, 'card')}`
                          : 'import'}
                </TextButton>
            </ModalFooter>
        </FormModal>
    )
}

export default AnkiImportModal
