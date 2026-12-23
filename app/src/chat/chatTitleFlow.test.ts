// The name a chat tab shows, and the one saved for the next launch, over the real chat session.
import { expect, test } from 'bun:test'
import { join } from 'node:path'

test('a tab keeps its conversation’s name and never takes another’s', () => {
    const run = Bun.spawnSync(
        [process.execPath, '--conditions=browser', join(import.meta.dir, '_chatTitleFlow.ts')],
        { cwd: join(import.meta.dir, '..', '..') },
    )
    const line = run.stdout.toString().split('\n').find(l => l.startsWith('RESULT '))
    if (!line) throw new Error(run.stderr.toString())
    // [live name, saved name]
    expect(JSON.parse(line.slice(7))).toEqual({
        reopened: ['weekly review', 'weekly review'],
        'reopened, then a message': ['weekly review', 'weekly review'],
        'next conversation, untitled yet': [null, null],
        'next conversation, reopened': ['fix my css', 'fix my css'],
        'private gone': [null, null],
        'private gone on disk': false,
        'private crashed': [null, null],
        'private crashed on disk': false,
        'named in another window': ['named in another window', 'named in another window'],
        deleted: ['tab y', null],
        'delete undone': ['tab y', 'tab y'],
    })
}, 20_000)
