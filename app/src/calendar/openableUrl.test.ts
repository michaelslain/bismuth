import { test, expect } from 'bun:test'
import { openableHref } from './openableUrl'

test('openableHref keeps safe urls and prefixes bare hosts', () => {
    expect(openableHref(' https://example.com/a ')).toBe('https://example.com/a')
    expect(openableHref('mailto:a@b.co')).toBe('mailto:a@b.co')
    expect(openableHref('example.com')).toBe('https://example.com')
    expect(openableHref('www.example.com:8080/a/b?q=1')).toBe(
        'https://www.example.com:8080/a/b?q=1',
    )
})

test('openableHref refuses other schemes, words and whitespace', () => {
    expect(openableHref('javascript:alert(1)')).toBeUndefined()
    expect(openableHref('data:text/html,x')).toBeUndefined()
    expect(openableHref('file:///etc/passwd')).toBeUndefined()
    expect(openableHref('ftp://example.com')).toBeUndefined()
    expect(openableHref('hello')).toBeUndefined()
    expect(openableHref('my site.com')).toBeUndefined()
    expect(openableHref('')).toBeUndefined()
    expect(openableHref(undefined)).toBeUndefined()
})
