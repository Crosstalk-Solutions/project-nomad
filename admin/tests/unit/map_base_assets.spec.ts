import { test } from '@japa/runner'
import { MapService } from '../../app/services/map_service.js'

// A service whose base assets are missing and whose download fails like an offline box.
function offlineService(downloads: { count: number }) {
  const service = new MapService()
  ;(service as any).checkBaseAssetsExist = async () => false
  service.downloadBaseAssets = async () => {
    downloads.count++
    throw new Error('getaddrinfo EAI_AGAIN github.com')
  }
  return service
}

test.group('MapService base assets', () => {
  test('a failed download reports the assets as missing instead of throwing', async ({ assert }) => {
    const downloads = { count: 0 }
    assert.isFalse(await offlineService(downloads).ensureBaseAssets())
    assert.equal(downloads.count, 1)
  })

  test('concurrent callers share one failed download and the next call retries', async ({
    assert,
  }) => {
    const downloads = { count: 0 }
    const service = offlineService(downloads)
    assert.deepEqual(await Promise.all([service.ensureBaseAssets(), service.ensureBaseAssets()]), [
      false,
      false,
    ])
    assert.equal(downloads.count, 1)

    assert.isFalse(await service.ensureBaseAssets())
    assert.equal(downloads.count, 2)
  })
})
