import * as assert from 'node:assert/strict'
import { test } from 'node:test'

import { getSettingSchema, updateSettingSchema, validateSettingValue } from '../../app/validators/settings.js'

test('ai.remoteOllamaUrl is readable but not writable through the settings endpoint', async () => {
  for (const value of ['http://192.168.1.5:11434', '', null, undefined]) {
    assert.match(validateSettingValue('ai.remoteOllamaUrl', value) ?? '', /configure-remote/)
  }
  await getSettingSchema.validate({ key: 'ai.remoteOllamaUrl' })
})

test('the Homebox API key pepper is neither readable nor writable', async () => {
  const key = 'apps.homebox.apiKeyPepper'
  await assert.rejects(getSettingSchema.validate({ key }))
  await assert.rejects(updateSettingSchema.validate({ key, value: 'x' }))
})
