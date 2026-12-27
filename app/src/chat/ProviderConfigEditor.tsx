// app/src/chat/ProviderConfigEditor.tsx
// An ai provider's own config file over the model dialog, in the editor `.settings` opens in: colored,
// with the provider's published settings as help. The file belongs to the provider's CLI and is read by it
// outside Bismuth too, so it is shown whole, under its path, and nothing is written until `[save]`. A save the backend refuses (the text would not load, or the file
// changed since it was opened) keeps the typed text on screen beside the reason.
import { createResource, createSignal, onMount, Show, type Component } from 'solid-js'
import type { ProviderConfig } from '../../../core/src/agentBackends/providerConfig'
import { api } from '../api'
import { Editor } from '../Editor'
import type { ConfigFormat } from '../editor/configText'
import ErrorText from '../ui/ErrorText'
import FormModal from '../ui/FormModal'
import ModalBody from '../ui/ModalBody'
import ModalFooter from '../ui/ModalFooter'
import ModalHeader from '../ui/ModalHeader'
import TextButton from '../ui/TextButton'
import { pushToast } from '../ui/toastStore'
import { shortPath } from './providerVersion'
import styles from './ProviderConfigEditor.module.css'

const FORMATS: Record<string, ConfigFormat> = { toml: 'toml', yaml: 'yaml', yml: 'yaml' }
const formatOf = (path: string): ConfigFormat => FORMATS[path.split('.').pop()!] ?? 'json'
const none = () => []
/** The file's text as the editor holds it. */
const lines = (text: string | null): string => (text ?? '').replace(/\r\n?/g, '\n')

export type ProviderConfigEditorProps = {
    /** The provider's backend id. */
    provider: string
    /** Its name, as the dialog's title. */
    name: string
    onClose: () => void
}

const ProviderConfigEditor: Component<ProviderConfigEditorProps> = props => {
    const [file, setFile] = createSignal<ProviderConfig | null>(null)
    const [text, setText] = createSignal('')
    const [problem, setProblem] = createSignal('')
    const [saving, setSaving] = createSignal(false)
    // Help that never comes is only missing help, so its failure is not shown.
    const [schema] = createResource(
        () => props.provider,
        id => api.providerSchema(id).catch(() => null),
    )
    const say = (e: unknown) => setProblem(e instanceof Error ? e.message : String(e))

    onMount(async () => {
        try {
            const f = await api.providerConfig(props.provider)
            setText(lines(f.text))
            setFile(f)
        } catch (e) {
            say(e)
        }
    })
    const save = async (f: ProviderConfig) => {
        setSaving(true)
        setProblem('')
        try {
            // the editor only holds \n: a file written with \r\n keeps its line endings
            const typed = f.text?.includes('\r\n') ? text().replace(/\r?\n/g, '\r\n') : text()
            await api.saveProviderConfig(props.provider, typed, f.text)
            pushToast(`Saved ${shortPath(f.path)}`)
            props.onClose()
        } catch (e) {
            say(e)
        } finally {
            setSaving(false)
        }
    }

    return (
        // A click beside the dialog must not throw away what was typed.
        <FormModal onClose={props.onClose} label={`${props.name} config`} width={760} closeOnBackdrop={false}>
            <ModalHeader
                title={props.name}
                subtitle={file() ? shortPath(file()!.path) : undefined}
                onClose={props.onClose}
            />
            <ModalBody>
                <Show when={file()}>
                    {f => (
                        <div class={styles.file}>
                            <Editor
                                path={f().path}
                                initialText={f().text ?? ''}
                                draft={{
                                    format: formatOf(f().path),
                                    schema: () => schema() ?? null,
                                    onInput: setText,
                                    label: `${props.name} config`,
                                }}
                                onSaved={() => {}}
                                noteNames={none}
                                memoryNames={none}
                                tagNames={none}
                            />
                        </div>
                    )}
                </Show>
                <Show when={problem()}>
                    <ErrorText>{problem()}</ErrorText>
                </Show>
            </ModalBody>
            <ModalFooter>
                <TextButton onClick={props.onClose}>cancel</TextButton>
                <Show when={file()}>
                    {f => (
                        <TextButton
                            primary
                            disabled={saving() || text() === lines(f().text)}
                            onClick={() => void save(f())}
                        >
                            save
                        </TextButton>
                    )}
                </Show>
            </ModalFooter>
        </FormModal>
    )
}

export default ProviderConfigEditor
