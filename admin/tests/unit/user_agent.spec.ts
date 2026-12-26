import { test } from '@japa/runner'
import {
  nomadUserAgent,
  OFFICIAL_USER_AGENT,
  UNOFFICIAL_USER_AGENT,
} from '../../app/utils/downloads.js'

test.group('nomadUserAgent', (group) => {
  let saved: string | undefined
  group.each.setup(() => {
    saved = process.env.CREATOR_PACKS_APP_KEY
  })
  group.each.teardown(() => {
    if (saved === undefined) delete process.env.CREATOR_PACKS_APP_KEY
    else process.env.CREATOR_PACKS_APP_KEY = saved
  })

  test('an official build (app key baked in) identifies as Project NOMAD', ({ assert }) => {
    process.env.CREATOR_PACKS_APP_KEY = 'k'
    assert.equal(nomadUserAgent(), OFFICIAL_USER_AGENT)
  })

  test('a fork or source build (no app key) identifies as unofficial', ({ assert }) => {
    delete process.env.CREATOR_PACKS_APP_KEY
    assert.equal(nomadUserAgent(), UNOFFICIAL_USER_AGENT)
    process.env.CREATOR_PACKS_APP_KEY = ''
    assert.equal(nomadUserAgent(), UNOFFICIAL_USER_AGENT)
  })

  test('the two strings stay distinct and the official one is unchanged', ({ assert }) => {
    assert.equal(OFFICIAL_USER_AGENT, 'ProjectNOMAD/1.0 (+https://projectnomad.us)')
    assert.notEqual(UNOFFICIAL_USER_AGENT, OFFICIAL_USER_AGENT)
  })
})
