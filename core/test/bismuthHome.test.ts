import { afterEach, expect, test } from 'bun:test'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { bismuthHome } from '../src/bismuthHome'

const saved = {
    BISMUTH_HOME: process.env.BISMUTH_HOME,
    NODE_ENV: process.env.NODE_ENV,
}
afterEach(() => {
    for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k]
        else process.env[k] = v
    }
})

test('bismuthHome joins parts under BISMUTH_HOME (the test preload sets it)', () => {
    process.env.BISMUTH_HOME = '/custom/home'
    expect(bismuthHome()).toBe('/custom/home')
    expect(bismuthHome('bin', 'bismuth-mcp')).toBe(
        '/custom/home/bin/bismuth-mcp',
    )
})

test('bismuthHome never ends in a slash, however BISMUTH_HOME is written', () => {
    for (const [set, home] of [
        ['/custom/home/', '/custom/home'],
        ['/custom/home//', '/custom/home'],
        ['/custom/home/.', '/custom/home'],
        ['/', '/'],
        ['relative/', 'relative'],
    ]) {
        process.env.BISMUTH_HOME = set
        expect(bismuthHome()).toBe(home)
    }
})

test('bismuthHome is ~/.bismuth outside a test run', () => {
    delete process.env.BISMUTH_HOME
    process.env.NODE_ENV = 'production'
    expect(bismuthHome()).toBe(join(homedir(), '.bismuth'))
    expect(bismuthHome('bin', 'bismuth-mcp')).toBe(
        join(homedir(), '.bismuth', 'bin', 'bismuth-mcp'),
    )
})

test('bismuthHome refuses the real ~/.bismuth under test', () => {
    delete process.env.BISMUTH_HOME
    process.env.NODE_ENV = 'test'
    expect(() => bismuthHome('run')).toThrow(/BISMUTH_HOME is unset/)
})
