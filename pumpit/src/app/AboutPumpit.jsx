// Pump It: the line above openGym's own credit in Settings → About. AGPL section 13: whoever uses
// this over the network is offered the source of this version, which includes the Pump It changes,
// and section 5(a) wants a prominent notice that it was modified. Deliberately not run through t():
// a licence notice that only shows in some locales is not prominent.

import { SOURCE_URL } from './features.js'

export default function AboutPumpit({ version }) {
  return (
    <>
      Pump It Training · based on openGym v{version} · modified from openGym, changed 2026-12 ·{' '}
      <a href={SOURCE_URL} target="_blank" rel="noopener">
        <span>Source code</span>
      </a>
      <br />
    </>
  )
}
