import { BaseSchema } from '@adonisjs/lucid/schema'

const UPGRADE_DEFAULTS = JSON.stringify({
  layout: 'grid',
  pinned: [],
  widgets: { internet: true, downloads: true, storage: true, clock: true },
  sidebar: { enabled: false, side: 'right' },
  clock24h: false,
})

export default class extends BaseSchema {
  async up() {
    this.defer(async (db) => {
      // Migrations run before the service seeder. A completed earlier installation
      // already has catalog rows; a fresh database does not have them yet.
      const existingService = await db.from('services').select('id').first()
      if (!existingService) return

      const saved = await db.from('kv_store').where('key', 'ui.dashboard').first()
      if (!saved) {
        await db.table('kv_store').insert({ key: 'ui.dashboard', value: UPGRADE_DEFAULTS })
      } else if (saved.value === null || saved.value === '') {
        await db.from('kv_store').where('key', 'ui.dashboard').update({ value: UPGRADE_DEFAULTS })
      }
    })
  }

  async down() {
    // Preferences may have changed since this ran. Do not remove a user's settings.
  }
}
