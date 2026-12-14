import { describe, expect, it } from 'bun:test'
import { ankiHtmlToMarkdown } from '../../../core/src/ankiImport/htmlToMarkdown'
import { splitSounds } from './cardSounds'

describe('splitSounds', () => {
    it('takes an audio embed out and returns its path', () => {
        expect(splitSounds('bonjour ![[hello.mp3]]')).toEqual({
            text: 'bonjour',
            sounds: ['hello.mp3'],
        })
    })
    it('keeps several sounds in order, whatever the extension', () => {
        const r = splitSounds('![[a.wav]]\n![[b.OGG]] text ![[c.m4a]]')
        expect(r.sounds).toEqual(['a.wav', 'b.OGG', 'c.m4a'])
        expect(r.text).toBe('text')
    })
    it('drops an alias or fragment from the path', () => {
        expect(splitSounds('![[x.mp3|slow]] ![[y.mp3#t=2]]').sounds).toEqual([
            'x.mp3',
            'y.mp3',
        ])
    })
    it('leaves images, notes and plain text alone', () => {
        const md = 'see ![[pic.png]] and ![[Other note]]\n\nsecond'
        expect(splitSounds(md)).toEqual({ text: md, sounds: [] })
    })
    it('leaves a sound inside a code span or fence alone', () => {
        const md = 'write `![[x.mp3]]` like so\n\n```\n![[y.mp3]]\n```'
        expect(splitSounds(md)).toEqual({ text: md, sounds: [] })
    })
    it('takes a sound out beside code without touching the code', () => {
        const r = splitSounds('`![[x.mp3]]` ![[z.mp3]]')
        expect(r.sounds).toEqual(['z.mp3'])
        expect(r.text).toBe('`![[x.mp3]]`')
    })
    it('a face that is only a sound has empty text', () => {
        expect(splitSounds('![[x.mp3]]')).toEqual({
            text: '',
            sounds: ['x.mp3'],
        })
    })
})

describe('splitSounds on imported cards', () => {
    const shown = (html: string) =>
        splitSounds(ankiHtmlToMarkdown(html, name => `Anki/${name}`))
    it('leaves no emphasis marker behind a sound in bold or italic', () => {
        expect(shown('<b>mange [sound:a.mp3]</b> ici')).toEqual({
            text: '**mange**  ici',
            sounds: ['Anki/a.mp3'],
        })
        expect(shown('<b>[sound:a.mp3]</b> x')).toEqual({
            text: 'x',
            sounds: ['Anki/a.mp3'],
        })
        expect(shown('<i>[sound:a.mp3]</i>')).toEqual({
            text: '',
            sounds: ['Anki/a.mp3'],
        })
    })
})
