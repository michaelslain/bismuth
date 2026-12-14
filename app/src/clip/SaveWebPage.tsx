// The "Save web page…" command's dialog: paste a link, save, and the note opens.
import { createSignal, onCleanup, Show, type Component } from 'solid-js'
import { api } from '../api'
import ErrorText from '../ui/ErrorText'
import FormModal from '../ui/FormModal'
import ModalBody from '../ui/ModalBody'
import ModalFooter from '../ui/ModalFooter'
import ModalHeader from '../ui/ModalHeader'
import SettingsField from '../ui/SettingsField'
import TextButton from '../ui/TextButton'
import TextInput from '../ui/TextInput'
import { pushFailureToast, pushToast } from '../ui/ToastHost'
import { isConfirmKey } from '../ui/widgetKeys'

export type SaveWebPageProps = {
    onClose: () => void
    /** Opens the saved note. */
    onSaved: (path: string) => void
}

const SaveWebPage: Component<SaveWebPageProps> = props => {
    const [url, setUrl] = createSignal('')
    const [saving, setSaving] = createSignal(false)
    const [problem, setProblem] = createSignal('')
    let input: HTMLInputElement | undefined
    let closed = false
    onCleanup(() => (closed = true))

    const save = async () => {
        const link = url().trim()
        if (!link || saving()) return
        setSaving(true)
        setProblem('')
        try {
            const saved = await api.clipPage(link)
            // Closed while it was saving: the note is there, but nobody is waiting for it to open.
            if (closed) pushToast(`saved // ${saved.path}`)
            else props.onSaved(saved.path)
        } catch (e) {
            const message = e instanceof Error ? e.message : String(e)
            if (closed) {
                pushFailureToast(`web page not saved: ${message}`, e)
                return
            }
            setProblem(message)
            setSaving(false)
            // A disabled field drops focus: it takes it back once it is editable again.
            input?.focus()
        }
    }

    return (
        <FormModal
            onClose={props.onClose}
            width={460}
            closeOnBackdrop={false}
            label="save web page"
        >
            <ModalHeader title="save web page" onClose={props.onClose} />
            <ModalBody>
                <SettingsField label="link">
                    <TextInput
                        ref={input}
                        placeholder="paste a link"
                        value={url()}
                        onInput={setUrl}
                        disabled={saving()}
                        spellcheck={false}
                        autocapitalize="off"
                        autocorrect="off"
                        onKeyDown={e => {
                            if (!isConfirmKey(e)) return
                            e.preventDefault()
                            void save()
                        }}
                    />
                </SettingsField>
                <Show when={problem()}>
                    <ErrorText>{problem()}</ErrorText>
                </Show>
            </ModalBody>
            <ModalFooter>
                <TextButton onClick={props.onClose}>cancel</TextButton>
                <TextButton primary onClick={save} disabled={saving() || !url().trim()}>
                    {saving() ? 'saving' : 'save'}
                </TextButton>
            </ModalFooter>
        </FormModal>
    )
}

export default SaveWebPage
