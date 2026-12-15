// A checkbox inside a code block is an example: the editor neither folds it nor moves it.
import { describe, expect, test } from 'bun:test'
import { EditorState } from '@codemirror/state'
import { foldGroups, reorderAroundLine } from './taskFold'

const state = (lines: string[]) => EditorState.create({ doc: lines.join('\n') })

describe('task folding and sorting skip code', () => {
    test('done and open checkboxes in code get no completed toggle', () => {
        expect(foldGroups(state(['```md', '- [ ] todo', '- [x] done', '```']))).toEqual([])
        expect(foldGroups(state(['- [ ] todo', '- [x] done']))).toHaveLength(1)
    })

    test('typing on a checkbox in code sorts nothing', () => {
        expect(reorderAroundLine(state(['```md', '- [x] done', '- [ ] todo', '```']), 2)).toBeNull()
    })

    test('a done task carries the code block its child opened when it sinks', () => {
        const s = state(['- [x] deploy', '  ```sh', '', '  - [ ] not a task', '  ```', '- [ ] next'])
        const spec = reorderAroundLine(s, 1)
        expect(spec).not.toBeNull()
        const after = s.update(spec!).state.doc.toString()
        expect(after).toBe(['- [ ] next', '- [x] deploy', '  ```sh', '', '  - [ ] not a task', '  ```'].join('\n'))
    })
})
