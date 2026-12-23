import * as assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  applyAllContentUpdatesValidator,
  applyContentUpdateValidator,
} from '../../app/validators/common.js'

const update = {
  resource_id: 'irp.fas.org_en_military-medicine',
  resource_type: 'zim',
  installed_version: '2025-12',
  latest_version: '2026-01',
  download_url: 'http://my-nas:8080/file.zim',
}

test('accepts a real resource id and version', async () => {
  await assert.doesNotReject(applyContentUpdateValidator.validate(update))
  await assert.doesNotReject(applyAllContentUpdatesValidator.validate({ updates: [update] }))
})

test('rejects path separators in the fields that form the filename', async () => {
  for (const field of ['resource_id', 'latest_version']) {
    for (const value of ['../../tmp/proof', '/etc/proof', 'a/b', '..\\proof']) {
      const bad = { ...update, [field]: value }
      await assert.rejects(applyContentUpdateValidator.validate(bad), `${field}=${value}`)
      await assert.rejects(
        applyAllContentUpdatesValidator.validate({ updates: [update, bad] }),
        `${field}=${value}`
      )
    }
  }
})
