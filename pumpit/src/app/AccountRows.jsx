// Pump It: what Settings → Account shows for a signed-in profile instead of upstream's passkey,
// password, device-link, pairing and sign-out-everywhere rows. The only way in is the portal, so
// there is only a way out.

import { t } from '../../../upstream/frontend/src/lib/i18n.js'
import { Row } from '../../../upstream/frontend/src/components/ui.jsx'

export default function AccountRows({ user, onSignOut }) {
  return (
    <>
      <Row
        icon="personCircle"
        iconTint="var(--grey)"
        title={user.name}
        subtitle={t('Signed in from your Pump It portal — data syncs to this profile.')}
      />
      <Row icon="signOut" iconTint="var(--red)" title={t('Sign out')} danger onClick={onSignOut} />
    </>
  )
}
