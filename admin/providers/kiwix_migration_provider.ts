import logger from '@adonisjs/core/services/logger'
import type { ApplicationService } from '@adonisjs/core/types'

/**
 * Checks whether the installed kiwix container is still using the legacy glob-pattern
 * command (`*.zim --address=all`) and, if so, migrates it to library mode
 * (`--library /data/kiwix-library.xml --monitorLibrary --address=all`) automatically.
 *
 * This provider runs once on every admin startup. After migration the check is a no-op
 * (inspects the container and finds the new command).
 */
export default class KiwixMigrationProvider {
  constructor(protected app: ApplicationService) {}

  async boot() {
    // Only run in the web (HTTP server) environment — skip for ace commands and tests
    if (this.app.getEnvironment() !== 'web') return

    // Defer past synchronous boot so DB connections and all providers are fully ready
    setImmediate(async () => {
      try {
        const Service = (await import('#models/service')).default
        const { SERVICE_NAMES } = await import('../constants/service_names.js')
        const { DockerService } = await import('#services/docker_service')
        const { KiwixLibraryService } = await import('#services/kiwix_library_service')

        // Information Library dark mode: keep the theme files Kiwix serves up to date with
        // this image. Done whether or not Kiwix is installed, so a fresh install finds them.
        try {
          const { join } = await import('node:path')
          const { syncKiwixTheme, KIWIX_THEME_ASSET_DIR } =
            await import('../app/utils/kiwix_theme.js')
          const { ZIM_STORAGE_PATH } = await import('../app/utils/fs.js')
          const { KIWIX_THEME_DIR_NAME } = await import('../constants/kiwix.js')
          const written = await syncKiwixTheme(
            join(process.cwd(), KIWIX_THEME_ASSET_DIR),
            join(process.cwd(), ZIM_STORAGE_PATH, KIWIX_THEME_DIR_NAME)
          )
          if (written.length) {
            logger.info(`[KiwixMigrationProvider] Updated Kiwix theme files: ${written.join(', ')}`)
          }
        } catch (err: any) {
          logger.warn(
            `[KiwixMigrationProvider] Could not install Kiwix theme files: ${err.message}`
          )
        }

        const kiwixService = await Service.query()
          .where('service_name', SERVICE_NAMES.KIWIX)
          .first()

        if (!kiwixService?.installed) {
          logger.info('[KiwixMigrationProvider] Kiwix not installed — skipping migration check.')
          return
        }

        const dockerService = new DockerService()
        const isLegacy = await dockerService.isKiwixOnLegacyConfig()

        if (!isLegacy) {
          // Already in library mode. Make sure the library XML actually exists and
          // is parseable — if it was lost or corrupted outside the download flow,
          // rebuild it from disk so Kiwix isn't left serving an empty library.
          const rebuilt = await new KiwixLibraryService().ensureLibraryXmlHealthy()
          logger.info(
            rebuilt
              ? '[KiwixMigrationProvider] Rebuilt missing/invalid Kiwix library XML on startup.'
              : '[KiwixMigrationProvider] Kiwix is already in library mode — no migration needed.'
          )
          return
        }

        logger.info('[KiwixMigrationProvider] Kiwix on legacy config — running automatic migration to library mode.')
        await dockerService.migrateKiwixToLibraryMode()
        logger.info('[KiwixMigrationProvider] Startup migration complete.')
      } catch (err: any) {
        logger.error(`[KiwixMigrationProvider] Startup migration failed: ${err.message}`)
        // Non-fatal: the next affectContainer('restart') call will retry via the
        // intercept in DockerService.affectContainer().
      }
    })
  }
}
