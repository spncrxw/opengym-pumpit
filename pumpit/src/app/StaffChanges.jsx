// Pump It: "Changes by Pump It staff" in Settings → Account. The server records every write made in
// a staff session; this is the Member's view of that record (GET api/pumpit/staff-changes).

import { useEffect, useState } from 'react'
import { api } from '../../../upstream/frontend/src/lib/api.js'
import { t } from '../../../upstream/frontend/src/lib/i18n.js'
import { Row, Section } from '../../../upstream/frontend/src/components/ui.jsx'
import { usePumpitSession } from './session.js'

export default function StaffChanges() {
  const member = usePumpitSession(s => s.profile === 'member')
  const [rows, setRows] = useState(null)
  useEffect(() => {
    if (!member) return undefined
    let live = true
    api('/api/pumpit/staff-changes')
      .then(data => live && setRows(Array.isArray(data?.changes) ? data.changes : []))
      .catch(() => live && setRows([]))

    return () => {
      live = false
    }
  }, [member])

  if (!member || !rows) return null

  return (
    <Section
      title={t('Changes by Pump It staff')}
      footer={rows.length ? undefined : t('Pump It staff have not changed anything here.')}>
      {rows.map(row => (
        <Row
          key={`${row.ts}:${row.area}:${row.staff}`}
          icon="wrench"
          iconTint="var(--indigo)"
          title={t(row.area)}
          subtitle={`${new Date(row.ts).toLocaleString()} · ${row.staff}`}
        />
      ))}
    </Section>
  )
}
