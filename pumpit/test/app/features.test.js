// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { OFF_MODULES, isPumpit, pageHidden, setPumpit, signedOutUrl } from '../../src/app/features.js'
import { isOn, setUnavailableModules } from '../../../upstream/frontend/src/lib/modules.js'
import { pageVisible } from '../../../upstream/frontend/src/views/settings-pages.js'

afterEach(() => {
  setPumpit(false)
  setUnavailableModules([])
})

const signedIn = { user: { id: 'u' }, mobile: false, offline: false, demo: false }

describe('the Pump It switch', () => {
  it('is off until something turns it on, so upstream runs as shipped', () => {
    expect(isPumpit()).toBe(false)
    expect(pageHidden('integrations')).toBe(false)
    expect(pageVisible('integrations', signedIn)).toBe(true)
  })

  it('hides the pages of the features this build leaves out, from the root, the route and the search', () => {
    setPumpit(true)

    for (const page of ['integrations', 'api-tokens', 'trainer', 'coach', 'zepp']) {
      expect(pageHidden(page)).toBe(true)
      expect(pageVisible(page, { ...signedIn, trainers: true, apiTokens: true, mobile: true })).toBe(false)
    }
  })

  it('keeps the pages a Member uses', () => {
    setPumpit(true)

    for (const page of ['workout', 'plan', 'units', 'equipment', 'look', 'data', 'about', 'account', 'modules']) {
      expect(pageVisible(page, signedIn)).toBe(true)
    }
  })

  it('names the modules that need an external service', () => {
    expect(OFF_MODULES).toEqual(['coach', 'integrations', 'community', 'watch'])
    setUnavailableModules(OFF_MODULES)

    for (const id of OFF_MODULES) expect(isOn({}, id)).toBe(false)
    expect(isOn({}, 'effort')).toBe(true)
  })
})

describe('the signed-out address', () => {
  it('is the Worker page next to the app, relative to wherever the app is served', () => {
    expect(signedOutUrl('expired', 'https://members.pumpit.ca/opengym/')).toBe(
      'https://members.pumpit.ca/opengym/pumpit/signed-out?reason=expired'
    )
    expect(signedOutUrl('expired', 'https://staff.pumpit.ca/opengym/index.html')).toBe(
      'https://staff.pumpit.ca/opengym/pumpit/signed-out?reason=expired'
    )
  })
})
