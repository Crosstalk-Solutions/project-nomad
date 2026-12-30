import type { KVStoreKey } from '../types/kv_store.js'

/**
 * Admin protection: who a route or a setting is meant for.
 *
 * NOTHING READS THIS AT RUNTIME YET. NOMAD has no login and every route is open to
 * anyone who can reach the box. This file only records the intended class of each
 * route and each settings key, so the optional Admin password (planned) has one
 * reviewed list to enforce, and so a route added later cannot go unclassified:
 * tests/unit/admin_access.spec.ts fails when start/routes.ts or SETTINGS_KEYS
 * contains something this file does not, or the other way round.
 *
 *  - PUBLIC: never needs the Admin password, even on a protected box. Health checks,
 *    documentation, legal text.
 *  - USE: ordinary use of what the owner has installed. Reading books, maps, the Drug
 *    Reference, the shared assistant and its shared chat history, basic status.
 *  - ADMIN: administration. Would need an unlocked Admin session on a box whose owner
 *    has set a password. Installing, removing or updating anything, direct access to
 *    the Knowledge Base, system settings, sensitive diagnostics, restarts.
 *  - PER_SETTING: the generic settings endpoints, which carry keys of more than one
 *    class. Decided per key by SETTING_ACCESS below.
 *
 * An entry with `review` is classified to the safer reading but is not settled; the
 * note says what has to be decided or built before it can be enforced.
 *
 * Not covered here, because these are not routes: files served by the static and maps
 * middleware, and the other ports on the box (installed apps, Qdrant, Ollama, the log
 * viewer). Those need their own protection.
 */
export type AccessClass = 'PUBLIC' | 'USE' | 'ADMIN'
export type RouteAccessClass = AccessClass | 'PER_SETTING'

export interface RouteAccess {
  access: RouteAccessClass
  review?: string
}

export interface SettingAccess {
  read: AccessClass
  write: AccessClass
  review?: string
}

const PUBLIC: RouteAccess = { access: 'PUBLIC' }
const USE: RouteAccess = { access: 'USE' }
const ADMIN: RouteAccess = { access: 'ADMIN' }
const review = (access: RouteAccessClass, note: string): RouteAccess => ({ access, review: note })

/** Keyed by `METHOD /path`, the path exactly as registered (group prefix included). */
export const ROUTE_ACCESS: Record<string, RouteAccess> = {
  // Live event stream. Registered by transmit.registerRoutes(), not by a router call.
  'GET /__transmit/events': review(
    'USE',
    'Channels carry install, download and benchmark progress. Channel-level authorization is needed before any channel carries Admin-only data.'
  ),
  'POST /__transmit/subscribe': review('USE', 'See GET /__transmit/events.'),
  'POST /__transmit/unsubscribe': review('USE', 'See GET /__transmit/events.'),

  // Pages
  'GET /': USE,
  'GET /home': USE,
  'GET /about': PUBLIC,
  'GET /chat': USE,
  'GET /maps': USE,
  'GET /supply-depot': review(
    'ADMIN',
    'The page is the install and manage screen. Ordinary users open installed apps from the dashboard; confirm they never need this page.'
  ),
  'GET /knowledge-base': USE, // redirect to /chat; the Knowledge Base itself is the /api/rag routes
  'GET /easy-setup': ADMIN,
  'GET /easy-setup/complete': ADMIN,
  'GET /settings/system': ADMIN,
  'GET /settings/apps': ADMIN, // redirect to /supply-depot
  'GET /settings/legal': PUBLIC,
  'GET /settings/maps': ADMIN,
  'GET /settings/models': ADMIN,
  'GET /settings/update': ADMIN,
  'GET /settings/zim': ADMIN,
  'GET /settings/zim/remote-explorer': ADMIN,
  'GET /settings/creator-packs': ADMIN,
  'GET /settings/benchmark': ADMIN,
  'GET /settings/support': PUBLIC,
  'GET /settings/advanced': ADMIN,
  'GET /docs/:slug': PUBLIC,
  'GET /docs': PUBLIC,
  'GET /drug-reference': USE,
  'GET /drug-reference/interactions': USE,
  'GET /drug-reference/:id': USE,
  'GET /conditions': USE,
  'GET /conditions/:slug': USE,

  // Meta
  'GET /api/health': PUBLIC,
  'GET /api/openapi.json': PUBLIC,
  'GET /reference': PUBLIC,
  'GET /reference/assets/standalone.js': PUBLIC,
  'GET /api/docs/list': PUBLIC,

  // Easy Setup and content updates
  'GET /api/easy-setup/curated-categories': USE,
  'POST /api/manifests/refresh': ADMIN,
  'POST /api/content-updates/check': ADMIN,
  'POST /api/content-updates/apply': ADMIN,
  'POST /api/content-updates/apply-all': ADMIN,

  // Maps: reading is use, downloading and deleting map data is administration,
  // pins and pin layers are everyone's working data.
  'GET /api/maps/regions': USE,
  'GET /api/maps/styles': USE,
  'GET /api/maps/curated-collections': USE,
  'POST /api/maps/fetch-latest-collections': ADMIN,
  'POST /api/maps/download-base-assets': ADMIN,
  'POST /api/maps/setup-world-basemap': ADMIN,
  'POST /api/maps/download-remote': ADMIN,
  'POST /api/maps/download-remote-preflight': ADMIN,
  'POST /api/maps/download-collection': ADMIN,
  'GET /api/maps/global-map-info': USE,
  'POST /api/maps/download-global-map': ADMIN,
  'GET /api/maps/countries': USE,
  'GET /api/maps/country-groups': USE,
  'POST /api/maps/extract-preflight': ADMIN,
  'POST /api/maps/extract': ADMIN,
  'GET /api/maps/markers': USE,
  'POST /api/maps/markers': USE,
  'POST /api/maps/markers/move': USE,
  'PATCH /api/maps/markers/:id': USE,
  'DELETE /api/maps/markers/:id': USE,
  'GET /api/maps/marker-layers': USE,
  'POST /api/maps/marker-layers': USE,
  'GET /api/maps/marker-layers/export': USE,
  'POST /api/maps/marker-layers/import': USE,
  'PATCH /api/maps/marker-layers/:id': USE,
  'DELETE /api/maps/marker-layers/:id': USE,
  'DELETE /api/maps/:filename': ADMIN,

  // Downloads: the list feeds the dashboard; changing a job is administration.
  'GET /api/downloads/jobs': USE,
  'GET /api/downloads/jobs/:filetype': USE,
  'DELETE /api/downloads/jobs/:jobId': ADMIN,
  'POST /api/downloads/jobs/:jobId/cancel': ADMIN,
  'POST /api/downloads/jobs/:jobId/retry': ADMIN,

  // AI assistant
  'POST /api/ollama/chat': USE,
  'GET /api/ollama/models': USE,
  'POST /api/ollama/models': ADMIN,
  'DELETE /api/ollama/models': ADMIN,
  'GET /api/ollama/installed-models': USE,
  'POST /api/ollama/unload-chat-models': review(
    'ADMIN',
    'Frees model memory. Confirm the ordinary chat screen never calls it; if it does, this is USE.'
  ),
  'POST /api/ollama/configure-remote': ADMIN,
  'GET /api/ollama/remote-status': review(
    'ADMIN',
    'Returns the remote AI server details. The chat screen may need a reduced "is AI reachable" answer instead.'
  ),
  'GET /api/ai/nomad-md': ADMIN,
  'PUT /api/ai/nomad-md': ADMIN,

  // Chat: one shared assistant with one shared history.
  'GET /api/chat/sessions': USE,
  'POST /api/chat/sessions': USE,
  'DELETE /api/chat/sessions/all': review(
    'USE',
    'History is shared, so anyone can delete a conversation. Deleting all of them at once may deserve ADMIN.'
  ),
  'GET /api/chat/sessions/:id': USE,
  'PUT /api/chat/sessions/:id': USE,
  'DELETE /api/chat/sessions/:id': USE,
  'POST /api/chat/sessions/:id/messages': USE,
  'GET /api/chat/suggestions': USE,

  // Knowledge Base: direct browsing, searching, downloading and managing is administration.
  'POST /api/rag/upload': ADMIN,
  'GET /api/rag/files': ADMIN,
  'GET /api/rag/file-warnings': ADMIN,
  'DELETE /api/rag/files': ADMIN,
  'POST /api/rag/files/embed': ADMIN,
  'GET /api/rag/files/content': ADMIN,
  'GET /api/rag/files/download': ADMIN,
  'GET /api/rag/active-jobs': ADMIN,
  'GET /api/rag/failed-jobs': ADMIN,
  'DELETE /api/rag/failed-jobs': ADMIN,
  'DELETE /api/rag/jobs': ADMIN,
  'GET /api/rag/job-status': ADMIN,
  'POST /api/rag/sync': ADMIN,
  'POST /api/rag/re-embed-all': ADMIN,
  'POST /api/rag/reset-and-rebuild': ADMIN,
  'POST /api/rag/estimate-batch': ADMIN,
  'GET /api/rag/policy-prompt-state': ADMIN,
  'GET /api/rag/health': USE,
  'GET /api/rag/collections': review(
    'ADMIN',
    'The ordinary chat screen lists collections for its "search in" picker. It needs a USE answer limited to collections shared with the assistant.'
  ),
  'POST /api/rag/update-collection': ADMIN,
  'POST /api/rag/files/active': ADMIN,
  'POST /api/rag/rename-collection': ADMIN,
  'POST /api/rag/delete-collection': ADMIN,
  'POST /api/rag/collection-active': ADMIN,

  // System and apps
  'GET /api/system/debug-info': ADMIN,
  'GET /api/system/info': USE,
  'GET /api/system/internet-status': USE,
  'GET /api/system/services': USE,
  'POST /api/system/services/affect': ADMIN,
  'POST /api/system/services/install': ADMIN,
  'POST /api/system/services/force-reinstall': ADMIN,
  'POST /api/system/services/uninstall': ADMIN,
  'POST /api/system/services/check-updates': ADMIN,
  'GET /api/system/services/preflight': ADMIN,
  'GET /api/system/services/suggest-port': ADMIN,
  'POST /api/system/services/preflight-custom': ADMIN,
  'POST /api/system/services/custom': ADMIN,
  'PUT /api/system/services/custom': ADMIN,
  'POST /api/system/services/custom/update': ADMIN,
  'DELETE /api/system/services/custom': ADMIN,
  'GET /api/system/services/custom/:name': ADMIN,
  'POST /api/system/services/links': ADMIN,
  'PUT /api/system/services/links': ADMIN,
  'DELETE /api/system/services/links': ADMIN,
  'PUT /api/system/services/custom-url': ADMIN,
  'GET /api/system/services/:name/logs': ADMIN,
  'GET /api/system/services/:name/stats': review(
    'ADMIN',
    'Container resource figures. Could count as safe basic status (USE) if the dashboard ever shows them.'
  ),
  'GET /api/system/services/:name/available-versions': ADMIN,
  'POST /api/system/services/update': ADMIN,
  'POST /api/system/services/auto-update': ADMIN,
  'GET /api/system/apps/auto-update/status': USE,
  'GET /api/system/content/auto-update/status': USE,
  'POST /api/system/subscribe-release-notes': ADMIN,
  'GET /api/system/latest-version': USE,
  'POST /api/system/update': ADMIN,
  'GET /api/system/update/status': USE,
  'GET /api/system/update/logs': ADMIN,
  'GET /api/system/auto-update/status': USE,
  'GET /api/system/settings': { access: 'PER_SETTING' },
  'PATCH /api/system/settings': { access: 'PER_SETTING' },

  // Library (ZIM): reading what is installed and browsing catalogs is use.
  'GET /api/zim/list': USE,
  'GET /api/zim/list-remote': USE,
  'GET /api/zim/catalog-languages': USE,
  'GET /api/zim/curated-categories': USE,
  'POST /api/zim/download-remote': ADMIN,
  'POST /api/zim/download-category-tier': ADMIN,
  'POST /api/zim/upload': ADMIN,
  'GET /api/zim/wikipedia': USE,
  'POST /api/zim/wikipedia/select': ADMIN,
  'GET /api/zim/custom-libraries': review(
    'ADMIN',
    'Returns the saved library addresses, which an owner may have written with credentials in them.'
  ),
  'POST /api/zim/custom-libraries': ADMIN,
  'DELETE /api/zim/custom-libraries/:id': ADMIN,
  'GET /api/zim/browse-library': ADMIN, // browses a saved custom library; see custom-libraries
  'GET /api/zim/searchable-books': USE,
  'POST /api/zim/rescan-library': ADMIN,
  'DELETE /api/zim/:filename': ADMIN,

  // Creator packs
  'GET /api/creator-packs': USE,
  'POST /api/creator-packs/:id/install': ADMIN,
  'DELETE /api/creator-packs/:id': ADMIN,

  // Benchmark: results are status, running one loads the whole box.
  'POST /api/benchmark/run': ADMIN,
  'POST /api/benchmark/cancel': ADMIN,
  'POST /api/benchmark/run/system': ADMIN,
  'POST /api/benchmark/run/ai': ADMIN,
  'GET /api/benchmark/results': USE,
  'GET /api/benchmark/results/latest': USE,
  'GET /api/benchmark/results/:id': USE,
  'POST /api/benchmark/submit': ADMIN,
  'POST /api/benchmark/builder-tag': ADMIN,
  'GET /api/benchmark/comparison': USE,
  'GET /api/benchmark/status': USE,
  'GET /api/benchmark/rerun-banner': USE,
  'GET /api/benchmark/settings': USE,
  'POST /api/benchmark/settings': ADMIN,

  // Drug Reference and conditions
  'GET /api/drug-reference/search': USE,
  'GET /api/drug-reference/status': USE,
  'GET /api/drug-reference/interactions': USE,
  'POST /api/drug-reference/download': ADMIN,
  'POST /api/drug-reference/ingest': ADMIN,
  'POST /api/drug-reference/reset-ingest': ADMIN,
  'POST /api/drug-reference/uninstall': ADMIN,
  'GET /api/drug-reference/ingest-log': ADMIN,
  'GET /api/conditions/drugs': USE,
}

const open: SettingAccess = { read: 'USE', write: 'USE' }
/** Everyone's screens read it; only administration changes it. */
const shared: SettingAccess = { read: 'USE', write: 'ADMIN' }
const adminOnly: SettingAccess = { read: 'ADMIN', write: 'ADMIN' }

/** One entry for every key in SETTINGS_KEYS (the keys the settings endpoints accept). */
export const SETTING_ACCESS: Partial<Record<KVStoreKey, SettingAccess>> = {
  'chat.suggestionsEnabled': shared,
  'chat.lastModel': open,
  'ui.hasVisitedEasySetup': {
    ...shared,
    review:
      'Written when Easy Setup is opened. Easy Setup is ADMIN, so the write should be too; confirm nothing else writes it.',
  },
  'ui.theme': {
    ...open,
    review:
      'Day/Night is meant to be a per-browser choice open to everyone. If this key is box-wide, one person changes it for all.',
  },
  'ui.serviceLogsUrl': adminOnly,
  'ui.librarySearchEnabled': shared,
  'system.earlyAccess': shared,
  'system.internetStatusTestUrl': adminOnly,
  'ai.assistantCustomName': shared,
  'ai.remoteOllamaUrl': {
    ...adminOnly,
    review:
      'Readable today because the chat screen uses it. Needs a reduced answer for ordinary use before the read can be closed.',
  },
  'ai.manageRemoteModels': adminOnly,
  'ai.ollamaFlashAttention': adminOnly,
  'ai.autoThinking': shared,
  'ai.tasksModel': shared,
  'ai.contextWindow': shared,
  'ai.keepAlive': adminOnly,
  'ai.responseStyle': shared,
  'ai.amdHsaOverride': adminOnly,
  'rag.defaultIngestPolicy': adminOnly,
  'rag.enabled': shared,
  'rag.minRelevance': adminOnly,
  'rag.relevanceCheck': adminOnly,
  'autoUpdate.enabled': adminOnly,
  'autoUpdate.windowStart': adminOnly,
  'autoUpdate.windowEnd': adminOnly,
  'autoUpdate.cooloffHours': adminOnly,
  'appAutoUpdate.enabled': adminOnly,
  'contentAutoUpdate.enabled': adminOnly,
  'contentAutoUpdate.windowStart': adminOnly,
  'contentAutoUpdate.windowEnd': adminOnly,
  'contentAutoUpdate.cooloffHours': adminOnly,
  'contentAutoUpdate.maxBytesPerWindow': adminOnly,
  'benchmark.rerunBannerDismissed': {
    ...open,
    review:
      'Dismissing the banner hides it for everyone. Harmless, but it is a shared setting changed by ordinary use.',
  },
}
