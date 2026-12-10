// Pump It: what this build of openGym does not offer. Everything here is a switch the patched
// upstream files read (apps/training/UPSTREAM.md lists them); nothing in upstream is deleted, so
// the next upgrade is still a diff.

import { create } from 'zustand'

/** Where the corresponding source of this app is published (AGPL section 13). */
export const SOURCE_URL = 'https://github.com/spncrxw/opengym-pumpit'

/** The Worker's page that says "Open Training again from the portal". Relative to the document. */
export const SIGNED_OUT_PATH = 'pumpit/signed-out'

/** The page a visitor with no session is sent to. */
export const signedOutUrl = (reason = 'expired', base = document.baseURI) =>
  new URL(`${SIGNED_OUT_PATH}?reason=${reason}`, base).href

/**
 * Modules (lib/modules.js) this build does not have at all: the AI Coach needs an API key,
 * Integrations are webhooks and MCP, the Community library needs a server feature, and the
 * Zepp OS relay needs a server route. None of them is served by the Worker.
 */
export const OFF_MODULES = ['coach', 'integrations', 'community', 'watch']

/** Settings pages that are never offered, whatever the config says (settings-pages.js pageVisible). */
const HIDDEN_PAGES = new Set(['integrations', 'api-tokens', 'trainer', 'coach', 'zepp'])

export const pageHidden = page => isPumpit() && HIDDEN_PAGES.has(page)

// Whether this page is Pump It Training. Off until startPumpit() (index.js) turns it on, which
// main.jsx does before the first render: so upstream's own tests, which never start it, run the
// upstream code exactly as upstream ships it, and Pump It's tests (test/app) switch it on.
const build = create(() => ({ pumpit: false }))

export const setPumpit = on => build.setState({ pumpit: on })

/** The patched upstream files ask this to leave a feature out. */
export const isPumpit = () => build.getState().pumpit
