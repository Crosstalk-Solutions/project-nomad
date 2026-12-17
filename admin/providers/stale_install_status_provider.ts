import type { ApplicationService } from '@adonisjs/core/types'

/**
 * Clears an app's "installing" status left behind by a restart (#1719).
 *
 * An install marks its row `installing` in the database, and only the install
 * itself sets it back, when it finishes or fails. If the admin restarts mid-install
 * (a reboot, an update, or the box running out of memory while it pulls a large
 * image), nothing ever does: the Supply Depot shows "Installing" forever and every
 * new attempt is refused as "already in progress", with no way to cancel.
 *
 * At boot no install can be running yet, so any row still marked `installing` is
 * stale and goes back to `idle`, which brings back the Install button. The
 * container check in SystemService.getServices then settles `installed` from what
 * Docker actually has.
 *
 * This runs inside boot() rather than deferred like the other startup providers:
 * the app boots its providers one at a time, so finishing here, ahead of the
 * providers that can start an install at boot (GPU passthrough remediation
 * reinstalls Ollama), means it can never clear an install from this boot. The
 * `logger` service import is not set until every provider has booted, so the
 * logger comes from the container instead.
 */
export default class StaleInstallStatusProvider {
  constructor(protected app: ApplicationService) {}

  async boot() {
    if (this.app.getEnvironment() !== 'web') return

    try {
      const logger = await this.app.container.make('logger')
      const Service = (await import('#models/service')).default
      const stale = await Service.query().where('installation_status', 'installing')
      for (const service of stale) {
        service.installation_status = 'idle'
        await service.save()
        logger.warn(
          `[StaleInstallStatusProvider] ${service.service_name} was still marked as installing from before this restart. Cleared so it can be installed again.`
        )
      }
    } catch (err: any) {
      // Never fatal: a throw from boot() stops the app from starting, while a missed
      // reset only leaves a stuck app's Install button blocked, as before.
      console.error(
        `[StaleInstallStatusProvider] Could not clear stale install status: ${err?.message ?? err}`
      )
    }
  }
}
