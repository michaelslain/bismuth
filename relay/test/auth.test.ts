import { afterAll, beforeEach, expect, test } from 'bun:test'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { coreHeaders } from '../lib/auth'
import { sweepTempDirs, tempDir } from './tempDirs'

afterAll(sweepTempDirs)

const dir = tempDir('bismuth-relay-auth-')
const file = join(dir, 'rec.json')
const saved = process.env.BISMUTH_RUN_RECORD
beforeEach(() => {
    process.env.BISMUTH_RUN_RECORD = file
})
afterAll(() => {
    if (saved === undefined) delete process.env.BISMUTH_RUN_RECORD
    else process.env.BISMUTH_RUN_RECORD = saved
})

const write = (rec: unknown) => writeFileSync(file, JSON.stringify(rec))

test('sends the token of the record whose port matches', () => {
    write({ port: 4500, vault: '/v', pid: 1, token: 'tok' })
    expect(coreHeaders('http://localhost:4500')).toEqual({ 'x-bismuth-token': 'tok' })
    expect(coreHeaders('http://127.0.0.1:4500')).toEqual({ 'x-bismuth-token': 'tok' })
    expect(coreHeaders('http://[::1]:4500')).toEqual({ 'x-bismuth-token': 'tok' })
})

test('finds the token of a core listed in others', () => {
    write({
        port: 4501,
        vault: '/v',
        pid: 1,
        token: 'second',
        others: [{ port: 4500, pid: 2, token: 'first' }],
    })
    expect(coreHeaders('http://localhost:4500')).toEqual({ 'x-bismuth-token': 'first' })
    expect(coreHeaders('http://localhost:4501')).toEqual({ 'x-bismuth-token': 'second' })
})

test('sends nothing for another port, a remote host, no env, a missing or a bad file', () => {
    write({ port: 4500, vault: '/v', pid: 1, token: 'tok' })
    expect(coreHeaders('http://localhost:4999')).toEqual({})
    expect(coreHeaders('http://192.168.1.5:4500')).toEqual({})
    expect(coreHeaders('http://example.com:4500')).toEqual({})
    expect(coreHeaders('not a url')).toEqual({})
    writeFileSync(file, 'not json{{{')
    expect(coreHeaders('http://localhost:4500')).toEqual({})
    process.env.BISMUTH_RUN_RECORD = join(dir, 'missing.json')
    expect(coreHeaders('http://localhost:4500')).toEqual({})
    delete process.env.BISMUTH_RUN_RECORD
    expect(coreHeaders('http://localhost:4500')).toEqual({})
})

test('finds the token of a core in others while the record\'s own pid is dead', () => {
    write({
        port: 4501,
        vault: '/v',
        pid: 2147483646,
        token: 'dead',
        others: [{ port: 4500, pid: 1, token: 'first' }],
    })
    expect(coreHeaders('http://localhost:4500')).toEqual({ 'x-bismuth-token': 'first' })
})
