import { expect, test } from 'bun:test'
import { EditorState } from '@codemirror/state'
import { CompletionContext } from '@codemirror/autocomplete'
import { markdown } from '@codemirror/lang-markdown'
import { wikilinkHeadingSource } from './autocomplete'

test('heading completion lists the headings the target has now', async () => {
    let body = '# One'
    const source = wikilinkHeadingSource(
        () => [{ label: 'Target', path: 'Target' }],
        async () => body,
    )
    const labels = async () => {
        const doc = '[[Target#'
        const state = EditorState.create({ doc, extensions: markdown() })
        const result = await source(new CompletionContext(state, doc.length, false))
        return result?.options.map(o => o.label)
    }
    expect(await labels()).toEqual(['One'])
    body = '# One\n## Two'
    expect(await labels()).toEqual(['One', 'Two'])
})

test('a heading typed in full comes above longer ones that hold it', async () => {
    const source = wikilinkHeadingSource(
        () => [{ label: 'Target', path: 'Target' }],
        async () => '# More plans\n## Plans for May\n## Plans',
    )
    const doc = '[[Target#plans'
    const state = EditorState.create({ doc, extensions: markdown() })
    const result = await source(new CompletionContext(state, doc.length, false))
    expect(result?.options.map(o => o.label)).toEqual(['Plans', 'Plans for May', 'More plans'])
})
