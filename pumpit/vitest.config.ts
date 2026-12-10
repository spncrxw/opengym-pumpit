// Pump It: upstream's vitest suite (apps/training/upstream/frontend), run with Pump It's patches and
// its own tests (test/app). Run from the frontend folder:
//   npm --prefix ../upstream/frontend exec -- vitest run --config ../../pumpit/vitest.config.ts
// No `vitest/config` import: this folder has no node_modules, and the frontend's config below is a
// plain object.

import { fileURLToPath } from 'node:url'
import base from '../upstream/frontend/vite.config.js'

const frontend = fileURLToPath(new URL('../upstream/frontend', import.meta.url))

const appTests = fileURLToPath(new URL('./test/app', import.meta.url))

// Upstream tests that read files this repository does not vendor (apps/training/UPSTREAM.md:
// only api/ and frontend/ src, public and scripts are copied): the Android, iOS, Wear OS and
// Garmin sources, the docker and nginx files, the MCP server, the catalogue's build scripts and
// browse pages, and the API's fixtures. They fail the same way on an unpatched checkout.
const NOT_VENDORED = [
  'scripts/app-icons.test.mjs',
  'src/lib/active-energy.test.js',
  'src/lib/android-asset-packs.test.js',
  'src/lib/android-backup.test.js',
  'src/lib/android-system-bars.test.js',
  'src/lib/android-widget-layouts.test.js',
  'src/lib/api-base.test.js',
  'src/lib/app-links.test.js',
  'src/lib/catalogue-browse.test.js',
  'src/lib/channel.test.js',
  'src/lib/csp.test.js',
  'src/lib/exercise-names.test.js',
  'src/lib/garmin-contract.test.js',
  'src/lib/garmin-link.e2e.test.js',
  'src/lib/garmin-snapshot.test.js',
  'src/lib/health-connect.test.js',
  'src/lib/health-segments.test.js',
  'src/lib/ios-shake-undo.test.js',
  'src/lib/live-native-source.test.js',
  'src/lib/locale-fa.test.js',
  'src/lib/machine-kinds.test.js',
  'src/lib/media-refs.test.js',
  'src/lib/native-keyboard.test.js',
  'src/lib/orientation.test.js',
  'src/lib/pack-manifests.test.js',
  'src/lib/print-doc.native.test.js',
  'src/lib/pt-br-instructions.test.js',
  'src/lib/release-assets-check.test.js',
  'src/lib/rest-alert-early.test.js',
  'src/lib/rest-alert.native.test.js',
  'src/lib/rest-sounds.test.js',
  'src/lib/stage-media.test.js',
  'src/lib/streak-rule.test.js',
  'src/lib/system-bars.test.js',
  'src/lib/voice-strings.test.js',
  'src/lib/watch-buttons.native.test.js',
  'src/lib/watch-catalog.test.js',
  'src/lib/watch-fixes-146.native.test.js',
  'src/lib/watch-next-weight.test.js',
  'src/lib/watch-sync.offline.test.js',
  'src/lib/watch-sync.pause.test.js',
  'src/lib/watch-sync.protocol.test.js',
  'src/lib/watch-sync.sim.test.js',
  'src/lib/watch-sync.wear.test.js',
  'src/lib/workout-at.test.js',
  'src/views/settings-pages.test.jsx',
]

// None of upstream's tests of the features Pump It leaves out is excluded: the patches stay off
// until startPumpit() (src/app/index.js) switches them on, which only main.jsx does, so those tests
// still run upstream's code as shipped. The Pump It behaviour is tested in test/app.
const exclude = ['**/node_modules/**', '**/dist/**', ...NOT_VENDORED]

export default {
  ...base,
  root: frontend,
  // The tests live outside the frontend folder: bare imports (vitest, react) resolve from its root.
  resolve: { ...base.resolve, dedupe: [...base.resolve.dedupe, 'vitest', 'react-router-dom'] },
  test: {
    ...base.test,
    include: ['**/*.{test,spec}.?(c|m)[jt]s?(x)', `${appTests}/**/*.test.{js,jsx}`],
    exclude
  },
  server: { ...base.server, fs: { allow: ['../..'] } }
}
