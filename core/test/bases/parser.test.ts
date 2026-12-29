import { test, expect } from 'bun:test'
import { parseExpr, unreadExpr } from '../../src/bases/parser'
import type { Expr } from '../../src/bases/ast'

test('parses a method call on a member', () => {
    const ast = parseExpr('file.hasTag("book")')
    expect(ast).toEqual({
        type: 'call',
        callee: {
            type: 'member',
            object: { type: 'ident', name: 'file' },
            name: 'hasTag',
        },
        args: [{ type: 'str', value: 'book' }],
    })
})

test('respects arithmetic precedence', () => {
    const ast = parseExpr('1 + 2 * 3')
    expect(ast).toMatchObject({
        type: 'binary',
        op: '+',
        left: { type: 'num', value: 1 },
        right: { type: 'binary', op: '*' },
    })
})

test('respects boolean over comparison precedence', () => {
    const ast = parseExpr('a > 1 && b < 2')
    expect(ast).toMatchObject({ type: 'binary', op: '&&' })
})

test('parses parenthesized grouping', () => {
    const ast = parseExpr('(1 + 2) * 3')
    expect(ast).toMatchObject({
        type: 'binary',
        op: '*',
        left: { type: 'binary', op: '+' },
    })
})

test('parses unary not and negative', () => {
    expect(parseExpr('!done')).toMatchObject({ type: 'unary', op: '!' })
    expect(parseExpr('-x')).toMatchObject({ type: 'unary', op: '-' })
})

test('parses index access', () => {
    expect(parseExpr('tags[0]')).toMatchObject({
        type: 'index',
        index: { type: 'num', value: 0 },
    })
})

test('parses chained member + call', () => {
    const ast = parseExpr('price.toFixed(2)')
    expect(ast).toMatchObject({
        type: 'call',
        callee: { type: 'member', name: 'toFixed' },
        args: [{ type: 'num', value: 2 }],
    })
})

test('the words and, or and not read as the operators', () => {
    const same = (words: string, signs: string) => expect(parseExpr(words)).toEqual(parseExpr(signs))
    same('a > 1 and b < 2', 'a > 1 && b < 2')
    same('a OR b And c', 'a || b && c')
    same('not a', '!a')
    same('not a == 1 and b', '!(a == 1) && b')
    same('a and not (b or c)', 'a && !(b || c)')
    same('not not a', '!!a')
    same('list.filter(x => x.a and not x.b)', 'list.filter(x => x.a && !x.b)')
})

test('a property may still be called and, or or not', () => {
    const ident = (name: string): Expr => ({ type: 'ident', name })
    expect(parseExpr('not == 1')).toMatchObject({ op: '==', left: ident('not') })
    expect(parseExpr('and and or')).toEqual({ type: 'binary', op: '&&', left: ident('and'), right: ident('or') })
    expect(parseExpr('not')).toEqual(ident('not'))
    expect(parseExpr('not and a')).toMatchObject({ op: '&&', left: ident('not') })
    expect(parseExpr('note.not')).toEqual({ type: 'member', object: ident('note'), name: 'not' })
    expect(unreadExpr('a and b or not c')).toBeUndefined()
    expect(unreadExpr('a and b c')).toBe('c')
})
