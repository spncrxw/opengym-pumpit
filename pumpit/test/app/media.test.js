// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { catalogueFor, mediaOn } from '../../src/app/media.js'

const tag = content => {
  const meta = document.createElement('meta')
  meta.name = 'pumpit-media'
  meta.content = content
  document.head.appendChild(meta)
}

afterEach(() => {
  document.head.innerHTML = ''
})

const BENCH = { id: '0025', n: 'bench press', bp: 'chest', img: '0025.webp', gif: '0025.mp4', fv: '1025', mv: '2025' }

const CUSTOM = { id: 'c1', n: 'mine', bp: 'chest', custom: true, mv: 3 }

describe('the media switch', () => {
  it('is on when the Worker says on', () => {
    tag('on')
    expect(mediaOn()).toBe(true)
  })

  it('is off when the Worker says off', () => {
    tag('off')
    expect(mediaOn()).toBe(false)
  })

  it('is on without the tag (the dev server, a test)', () => {
    expect(mediaOn()).toBe(true)
  })

  it('leaves the catalogue as it is with media on, and drops every picture with it off', () => {
    const list = [BENCH, CUSTOM]
    expect(catalogueFor(list, true)).toBe(list)
    const [bench, custom] = catalogueFor(list, false)
    expect(bench).toEqual({ id: '0025', n: 'bench press', bp: 'chest' })
    expect(custom).toEqual(CUSTOM) // a custom exercise's numeric mv is the muscle model, not a drawing
    expect(BENCH.img).toBe('0025.webp') // the source is not touched
  })

  it('reads the tag from the document it is given', () => {
    const other = document.implementation.createHTMLDocument('x')
    const meta = other.createElement('meta')
    meta.setAttribute('name', 'pumpit-media')
    meta.setAttribute('content', 'off')
    other.head.appendChild(meta)
    expect(mediaOn(other)).toBe(false)
    expect(mediaOn(document)).toBe(true)
  })
})
