import { expect, test } from 'bun:test'
import { pickGraphMode } from './graphModeSetup'

const run = (labels: string[]) => {
    const clicked: string[] = []
    const buttons = labels.map(l => ({ textContent: l, getAttribute: () => null, click: () => clicked.push(l) }))
    const found = new Function('document', `return ${pickGraphMode('3d')}`)({ querySelectorAll: () => buttons })
    return { found, clicked }
}

test('presses the lowercase option the graph draws', () => {
    expect(run(['2d', '3d', 'find'])).toEqual({ found: true, clicked: ['3d'] })
})

test('reports a missing control', () => {
    expect(run(['2d', 'find'])).toEqual({ found: false, clicked: [] })
})
