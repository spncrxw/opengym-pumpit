// Pump It: the media switch. The Worker writes <meta name="pumpit-media" content="on|off"> into
// index.html (pages.ts withMediaMeta). With it off the catalogue carries no picture or animation
// at all, so the app asks for none of them and the cards close up as they do for a custom exercise.

import { isText } from './json.js'

/** Whether exercise media is on. A page without the tag (the dev server, a test) has it on. */
export function mediaOn(doc = typeof document === 'undefined' ? null : document) {
  const tag = doc?.querySelector('meta[name="pumpit-media"]')

  return tag?.getAttribute('content') !== 'off'
}

// A catalogue exercise's own drawings: still, clip, and the female/male twin drawing ids. (A
// custom exercise's `mv` is a number, the muscle model, and is not one of them.)
const withoutDrawings = ex => {
  const out = { ...ex }
  delete out.img
  delete out.gif
  delete out.fv

  if (isText(out.mv)) delete out.mv

  return out
}

/** The catalogue as it is shown: unchanged (same array) with media on, picture-less with it off. */
export const catalogueFor = (catalogue, on = mediaOn()) => (on ? catalogue : catalogue.map(withoutDrawings))
