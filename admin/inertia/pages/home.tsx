import {
  IconBolt,
  IconBox,
  IconHelp,
  IconMapRoute,
  IconPill,
  IconSettings,
  IconWifiOff,
  IconX,
} from '@tabler/icons-react'
import { Head, router, usePage } from '@inertiajs/react'
import AppLayout from '~/layouts/AppLayout'
import { getServiceLink } from '~/lib/navigation'
import { ServiceSlim } from '../../types/services'
import DynamicIcon, { DynamicIconName } from '~/components/DynamicIcon'
import { useUpdateAvailable } from '~/hooks/useUpdateAvailable'
import { useSystemSetting } from '~/hooks/useSystemSetting'
import {
  useBenchmarkRerunBanner,
  BENCHMARK_RERUN_BANNER_QUERY_KEY,
} from '~/hooks/useBenchmarkRerunBanner'
import { useQueryClient } from '@tanstack/react-query'
import api from '~/lib/api'
import Alert from '~/components/Alert'
import WhatsNewBanner from '~/components/WhatsNewBanner'
import { SERVICE_NAMES } from '../../constants/service_names'
import { dashboardCategory } from '../../constants/dashboard_categories'
import LinkTileModal from '~/components/LinkTileModal'
import LibrarySearch from '~/components/LibrarySearch'
import StyledModal from '~/components/StyledModal'
import { useLayoutEffect, useRef, useState } from 'react'
import classNames from 'classnames'
import { useDashboardPrefs } from '~/hooks/useDashboardPrefs'
import {
  addPin,
  MAX_PINNED_APPS,
  missingPins,
  movePin,
  removeMissingPins,
  removePin,
} from '~/lib/dashboard_prefs'
import DashboardHeader from '~/components/dashboard/DashboardHeader'
import DashboardSidebar from '~/components/dashboard/DashboardSidebar'
import { useInternetCheck } from '~/components/dashboard/HeaderWidgets'
import {
  AddLinkTile,
  AppIcon,
  DashboardGroup,
  DashboardItem,
  SectionHeading,
  Tile,
  TileActions,
  type TileVariant,
} from '~/components/dashboard/DashboardTiles'

// Built-in pages that sit next to the installed apps. Icons take a className so each
// layout can size them. `id` is what a pin stores, so keep it stable.
type BuiltIn = Omit<DashboardItem, 'renderIcon'> & { Icon: typeof IconBolt }

const MAPS_ITEM: BuiltIn = {
  id: 'page:/maps',
  label: 'Maps',
  to: '/maps',
  external: false,
  description: 'View offline maps',
  Icon: IconMapRoute,
  poweredBy: null,
  group: 'library',
  displayOrder: 4,
}

// Drug Reference: offline medical reference, shown once the FDA dataset is installed.
const DRUG_REFERENCE_ITEM: BuiltIn = {
  id: 'page:/drug-reference',
  label: 'Drug Reference',
  to: '/drug-reference',
  external: false,
  description: 'Offline FDA drug labels. Search by drug name or by symptom',
  Icon: IconPill,
  poweredBy: null,
  group: 'library',
  displayOrder: 5,
}

// "Manage this NOMAD": shown after the apps in every layout.
const SYSTEM_ITEMS: BuiltIn[] = [
  {
    id: 'page:/easy-setup',
    label: 'Easy Setup',
    to: '/easy-setup',
    external: false,
    description: 'Not sure where to start? Use the setup wizard to quickly configure your NOMAD!',
    Icon: IconBolt,
    poweredBy: null,
    group: 'manage',
    displayOrder: 50,
    needsInternet: true,
  },
  {
    id: 'page:/supply-depot',
    label: 'Supply Depot',
    to: '/supply-depot',
    external: false,
    description: 'Browse and install curated apps, or add your own Docker container',
    Icon: IconBox,
    poweredBy: null,
    group: 'manage',
    displayOrder: 51,
    needsInternet: true,
  },
  {
    id: 'page:/docs',
    label: 'Docs',
    to: '/docs/home',
    external: false,
    description: 'Read Project NOMAD manuals and guides',
    Icon: IconHelp,
    poweredBy: null,
    group: 'manage',
    displayOrder: 52,
  },
  {
    id: 'page:/settings',
    label: 'Settings',
    to: '/settings/system',
    external: false,
    description: 'Configure your NOMAD settings',
    Icon: IconSettings,
    poweredBy: null,
    group: 'manage',
    displayOrder: 53,
  },
]

const builtIn = ({ Icon, ...rest }: BuiltIn): DashboardItem => ({
  ...rest,
  renderIcon: (className) => <Icon className={className} stroke={1.8} />,
})

const GROUP_VARIANTS: Record<DashboardGroup, TileVariant> = {
  library: 'fill',
  tools: 'card',
  manage: 'slim',
}

const OFFLINE_NOTICE_KEY = 'nomad:offlineNoticeDismissed'

const noticeButtonClass =
  'inline-flex min-h-9 items-center rounded-lg border border-border-default bg-surface-primary px-3 text-sm font-semibold hover:bg-surface-secondary cursor-pointer'

export default function Home(props: {
  system: {
    services: ServiceSlim[]
  }
  // Server-computed: true when the offline FDA drug dataset is installed or
  // installing (curated Medicine tier). Gates the medical-reference tile.
  drugReferenceInstalled: boolean
}) {
  const updateInfo = useUpdateAvailable()
  const rerunBanner = useBenchmarkRerunBanner()
  const queryClient = useQueryClient()
  const { aiAssistantName } = usePage<{ aiAssistantName: string }>().props
  const {
    prefs,
    update,
    canEdit,
    status: prefsStatus,
    saveFailed: prefsSaveFailed,
    retry: retryPrefs,
    dismissSaveFailed,
  } = useDashboardPrefs()
  // Set when a pin is refused because the limit is reached; nothing is dropped.
  const [pinLimitHit, setPinLimitHit] = useState(false)
  const { status: internetStatus, checkAgain, checking } = useInternetCheck()
  const offline = internetStatus === 'offline'

  // Link tile management. `editingTile` null with the modal open means "create".
  const [linkModalOpen, setLinkModalOpen] = useState(false)
  const [editingTile, setEditingTile] = useState<ServiceSlim | null>(null)
  // Deleting a tile is not undoable and the tiles are user-entered, so the trash
  // icon arms a confirm rather than deleting on the first click.
  const [pendingDelete, setPendingDelete] = useState<string | null>(null)
  const [linkError, setLinkError] = useState<string | null>(null)

  // The offline notice can be dismissed (decided 2026-11-09). It stays dismissed for
  // this browser tab session and comes back on the next visit if still offline.
  const [offlineDismissed, setOfflineDismissed] = useState(() => {
    try {
      return sessionStorage.getItem(OFFLINE_NOTICE_KEY) === '1'
    } catch {
      return false
    }
  })
  const dismissOffline = () => {
    setOfflineDismissed(true)
    try {
      sessionStorage.setItem(OFFLINE_NOTICE_KEY, '1')
    } catch {}
  }

  const refreshServices = () => router.reload({ only: ['system'] })

  const handleDeleteTile = async (serviceName: string) => {
    const result = await api.deleteLinkTile(serviceName)
    setPendingDelete(null)
    if (!result?.success) {
      setLinkError('Failed to remove this link.')
      return
    }
    refreshServices()
  }

  // "Search all books" bar (#1519). Shown unless the user hid it; waiting for the
  // setting avoids flashing the bar for users who did. A failed read shows it.
  const { data: librarySearchSetting, isLoading: librarySearchSettingLoading } = useSystemSetting({
    key: 'ui.librarySearchEnabled',
  })
  const showLibrarySearch =
    !librarySearchSettingLoading && String(librarySearchSetting?.value) !== 'false'
  const [confirmHideSearch, setConfirmHideSearch] = useState(false)
  const [hidingSearch, setHidingSearch] = useState(false)

  const handleHideLibrarySearch = async () => {
    setHidingSearch(true)
    const result = await api.updateSetting('ui.librarySearchEnabled', false)
    setHidingSearch(false)
    setConfirmHideSearch(false)
    if (!result?.success) {
      setLinkError('Failed to hide the search bar.')
      return
    }
    queryClient.invalidateQueries({ queryKey: ['system-setting', 'ui.librarySearchEnabled'] })
  }

  const handleDismissRerunBanner = async () => {
    await api.updateSetting('benchmark.rerunBannerDismissed', true)
    queryClient.invalidateQueries({ queryKey: BENCHMARK_RERUN_BANNER_QUERY_KEY })
  }

  // Check if user has visited Easy Setup
  const { data: easySetupVisited } = useSystemSetting({
    key: 'ui.hasVisitedEasySetup',
  })
  const shouldHighlightEasySetup = easySetupVisited?.value
    ? String(easySetupVisited.value) !== 'true'
    : false

  // ---- Build the item list -------------------------------------------------
  const items: DashboardItem[] = []

  // Installed apps (non-dependency services only). Link tiles are collected below.
  props.system.services
    .filter(
      (service) =>
        service.installed && (service.ui_location || service.custom_url) && !service.is_link_tile
    )
    .forEach((service) => {
      items.push({
        id: `service:${service.service_name}`,
        // Inject custom AI Assistant name if this is the chat service
        label:
          service.service_name === SERVICE_NAMES.OLLAMA && aiAssistantName
            ? aiAssistantName
            : service.friendly_name || service.service_name,
        to:
          service.ui_location || service.custom_url
            ? getServiceLink(service.ui_location || '', service.custom_url)
            : '#',
        external: true,
        description:
          service.description ||
          `Access the ${service.friendly_name || service.service_name} application`,
        renderIcon: (className) =>
          service.icon ? (
            <DynamicIcon icon={service.icon as DynamicIconName} className={className} />
          ) : (
            <IconWifiOff className={className} />
          ),
        poweredBy: service.powered_by ?? null,
        group: dashboardCategory(service.category),
        displayOrder: service.display_order ?? 100,
      })
    })

  // User-added link tiles: shortcuts to things NOMAD does not manage.
  props.system.services
    .filter((service) => service.is_link_tile && service.custom_url)
    .forEach((service) => {
      items.push({
        id: `service:${service.service_name}`,
        label: service.friendly_name || service.service_name,
        to: getServiceLink('', service.custom_url),
        external: true,
        description: service.description || 'Opens in a new tab',
        renderIcon: (className) => (
          <DynamicIcon icon={service.icon as DynamicIconName} className={className} />
        ),
        poweredBy: null,
        group: dashboardCategory(service.category),
        displayOrder: service.display_order ?? 90,
        linkTile: service,
      })
    })

  items.push(builtIn(MAPS_ITEM))
  if (props.drugReferenceInstalled) items.push(builtIn(DRUG_REFERENCE_ITEM))
  items.push(
    ...SYSTEM_ITEMS.map((item) =>
      builtIn({ ...item, highlight: item.id === 'page:/easy-setup' && shouldHighlightEasySetup })
    )
  )
  items.sort((a, b) => a.displayOrder - b.displayOrder)

  const grouped = prefs.layout === 'grouped'
  const byGroup = (group: DashboardGroup) =>
    items.filter((item) => item.group === group && !(grouped && prefs.pinned.includes(item.id)))
  const apps = items.filter((item) => item.group !== 'manage')
  const manage = byGroup('manage')
  const pinnedItems = prefs.pinned
    .map((id) => items.find((item) => item.id === id))
    .filter((item): item is DashboardItem => Boolean(item))
  // Pins are kept for apps that are not installed right now, so the stored list can
  // be longer than the row on screen. Reordering and the limit message work from what
  // is visible (see the pin helpers in lib/dashboard_prefs.ts).
  const visibleIds = new Set(items.map((item) => item.id))
  const unusedPins = missingPins(prefs.pinned, visibleIds)

  // Grouped moves the tile. In the other layouts the main list stays mounted,
  // so only an unpin from the top row needs to transfer keyboard focus.
  const focusPin = useRef<string | null>(null)
  useLayoutEffect(() => {
    const id = focusPin.current
    if (!id) return
    focusPin.current = null
    document.querySelector<HTMLButtonElement>(`[data-pin-id="${CSS.escape(id)}"]`)?.focus()
  }, [prefs.pinned])

  const togglePin = (id: string, transferFocus: boolean) => {
    const pinned = prefs.pinned.includes(id)
    if (!pinned && addPin(prefs.pinned, id).outcome === 'full') {
      setPinLimitHit(true)
      return
    }
    if (transferFocus) focusPin.current = id
    if (pinned) setPinLimitHit(false)
    update((p) => ({
      ...p,
      pinned: pinned ? removePin(p.pinned, id) : addPin(p.pinned, id).pinned,
    }))
  }
  const removeUnusedPins = () => {
    setPinLimitHit(false)
    update(removeMissingPins(unusedPins))
  }

  // "Search all books" (#1519) searches through kiwix-serve, so it is offered only once the
  // Information Library is installed, and targets the same link as its tile (custom URL
  // included).
  const kiwixService = props.system.services.find(
    (service) =>
      service.service_name === SERVICE_NAMES.KIWIX &&
      service.installed &&
      (service.ui_location || service.custom_url)
  )
  const kiwixBaseUrl = kiwixService
    ? getServiceLink(kiwixService.ui_location || '', kiwixService.custom_url)
    : null

  // ---- Tile helpers ----------------------------------------------------------
  const actionsFor = (item: DashboardItem, inPinnedRow = false): TileActions => {
    const tile = item.linkTile
    // Position among the pins on screen, which is the order the arrows change.
    const index = pinnedItems.findIndex((pinned) => pinned.id === item.id)
    return {
      pinned: prefs.pinned.includes(item.id),
      onTogglePin: (event) => togglePin(item.id, event.detail === 0 && (grouped || inPinnedRow)),
      canEdit,
      offline,
      ...(inPinnedRow
        ? {
            onMove: (direction: -1 | 1) =>
              update((p) => ({ ...p, pinned: movePin(p.pinned, item.id, direction, visibleIds) })),
            isFirst: index === 0,
            isLast: index === pinnedItems.length - 1,
          }
        : {}),
      ...(tile && (!inPinnedRow || grouped)
        ? {
            onEditLink: () => {
              setEditingTile(tile)
              setLinkModalOpen(true)
            },
            onRemoveLink: () => setPendingDelete(tile.service_name),
            confirmingRemove: pendingDelete === tile.service_name,
            onConfirmRemove: () => handleDeleteTile(tile.service_name),
            onCancelRemove: () => setPendingDelete(null),
          }
        : {}),
    }
  }

  const openAddLink = () => {
    setEditingTile(null)
    setLinkModalOpen(true)
  }

  const gridClass = 'grid gap-3.5 grid-cols-1 sm:grid-cols-[repeat(auto-fill,minmax(250px,1fr))]'
  const gridLgClass = 'grid gap-3.5 grid-cols-1 sm:grid-cols-[repeat(auto-fill,minmax(280px,1fr))]'
  const gridSmClass = 'grid gap-3.5 grid-cols-1 sm:grid-cols-[repeat(auto-fill,minmax(200px,1fr))]'

  // A pin changes position only. Use the same category styling in both Grouped rows.
  const tileFor = (item: DashboardItem, pinned = false) => {
    const variant = grouped ? GROUP_VARIANTS[item.group] : 'fill'
    return (
      <Tile
        key={item.id}
        item={item}
        variant={item.linkTile ? 'link' : variant}
        big={pinned || (grouped && item.group === 'library')}
        actions={actionsFor(item, pinned)}
      />
    )
  }

  const pinnedRow = pinnedItems.length > 0 && (
    <section className="grid gap-3">
      <SectionHeading title="Pinned" note="Use the arrows to reorder" />
      <div className={gridLgClass}>{pinnedItems.map((item) => tileFor(item, true))}</div>
    </section>
  )

  let layoutBody: React.ReactNode
  if (grouped) {
    const library = byGroup('library')
    const tools = byGroup('tools')
    layoutBody = (
      <>
        {pinnedRow}
        {library.length > 0 && (
          <section className="grid gap-3">
            <SectionHeading title="Library" />
            <div className={gridLgClass}>{library.map((item) => tileFor(item))}</div>
          </section>
        )}
        <section className="grid gap-3">
          {tools.length > 0 && <SectionHeading title="Tools" />}
          <div className={gridClass}>
            {tools.map((item) => tileFor(item))}
            <AddLinkTile onClick={openAddLink} />
          </div>
        </section>
        {manage.length > 0 && (
          <section className="grid gap-3">
            <SectionHeading title="Manage this NOMAD" />
            <div className={gridSmClass}>{manage.map((item) => tileFor(item))}</div>
          </section>
        )}
      </>
    )
  } else if (prefs.layout === 'launcher') {
    layoutBody = (
      <>
        {pinnedRow}
        <section className="grid gap-3">
          <SectionHeading title="All apps" />
          <div className="grid grid-cols-3 gap-2.5 sm:grid-cols-[repeat(auto-fill,minmax(118px,1fr))]">
            {apps.map((item) => (
              <AppIcon key={item.id} item={item} actions={actionsFor(item)} />
            ))}
            <AddLinkTile onClick={openAddLink} compact />
            {manage.map((item) => (
              <AppIcon key={item.id} item={item} actions={actionsFor(item)} />
            ))}
          </div>
        </section>
      </>
    )
  } else {
    layoutBody = (
      <>
        {pinnedRow}
        <div className={gridClass}>
          {pinnedRow && (
            <div className="col-span-full">
              <SectionHeading title="All apps" />
            </div>
          )}
          {apps.map((item) => tileFor(item))}
          <AddLinkTile onClick={openAddLink} />
        </div>
        <hr className="m-0 border-border-default" />
        <div className={gridClass}>{manage.map((item) => tileFor(item))}</div>
      </>
    )
  }

  const sidebarOn = prefs.sidebar.enabled
  const sidebarLeft = sidebarOn && prefs.sidebar.side === 'left'

  return (
    <AppLayout header={<DashboardHeader prefs={prefs} update={update} canEdit={canEdit} />}>
      <Head title="Command Center" />
      <div className="grid gap-5 px-3.5 py-4 sm:px-6 sm:py-5">
        {offline && !offlineDismissed && (
          <div className="relative flex flex-wrap items-center gap-3 rounded-xl border border-desert-orange/45 bg-desert-orange/10 py-2.5 pl-3.5 pr-12 text-sm sm:flex-nowrap">
            <IconWifiOff size={20} className="flex-none text-desert-orange" />
            <div className="min-w-0 flex-1 basis-52">
              <b>No internet.</b> Everything on this NOMAD still works. Downloads, installs and
              updates need the internet and won&rsquo;t work until the connection returns.
            </div>
            <button
              type="button"
              onClick={checkAgain}
              disabled={checking}
              className="inline-flex min-h-9 items-center rounded-lg border border-border-default bg-surface-primary px-3 text-sm font-semibold hover:bg-surface-secondary disabled:opacity-60 cursor-pointer"
            >
              {checking ? 'Checking' : 'Check again'}
            </button>
            <button
              type="button"
              onClick={dismissOffline}
              aria-label="Dismiss"
              title="Dismiss"
              className="absolute right-1.5 top-1.5 grid h-8 w-8 place-items-center rounded-lg text-text-secondary hover:bg-current/10 cursor-pointer"
            >
              <IconX size={18} />
            </button>
          </div>
        )}
        {prefsStatus === 'unavailable' && (
          <div
            role="status"
            className="flex flex-wrap items-center gap-3 rounded-xl border border-border-default bg-surface-primary px-3.5 py-2.5 text-sm"
          >
            <div className="min-w-0 flex-1 basis-52">
              <b>Your saved dashboard settings couldn&rsquo;t be loaded.</b> The standard layout is
              showing, and pins and layout changes are off until they load, so nothing you saved is
              replaced.
            </div>
            <button type="button" onClick={() => retryPrefs()} className={noticeButtonClass}>
              Try again
            </button>
          </div>
        )}
        {prefsSaveFailed && (
          <div
            role="alert"
            className="flex flex-wrap items-center gap-3 rounded-xl border border-desert-red/50 bg-surface-primary px-3.5 py-2.5 text-sm"
          >
            <div className="min-w-0 flex-1 basis-52">
              <b>That change couldn&rsquo;t be saved.</b> The dashboard is showing what is stored on
              this NOMAD.
            </div>
            <button type="button" onClick={dismissSaveFailed} className={noticeButtonClass}>
              Dismiss
            </button>
          </div>
        )}
        {pinLimitHit && (
          <div
            role="status"
            className="flex flex-wrap items-center gap-3 rounded-xl border border-border-default bg-surface-primary px-3.5 py-2.5 text-sm"
          >
            <div className="min-w-0 flex-1 basis-52">
              <b>You can pin up to {MAX_PINNED_APPS} apps.</b> Unpin one to make room.
              {unusedPins.length > 0 &&
                ` ${unusedPins.length} of your pins ${unusedPins.length === 1 ? 'is for an app that isn’t' : 'are for apps that aren’t'} installed right now.`}
            </div>
            {unusedPins.length > 0 && (
              <button type="button" onClick={removeUnusedPins} className={noticeButtonClass}>
                Remove {unusedPins.length === 1 ? 'that pin' : 'those pins'}
              </button>
            )}
            <button
              type="button"
              onClick={() => setPinLimitHit(false)}
              className={noticeButtonClass}
            >
              Dismiss
            </button>
          </div>
        )}
        {updateInfo?.updateAvailable && (
          <Alert
            title="An update is available for Project NOMAD!"
            type="info-inverted"
            variant="solid"
            className="w-full"
            buttonProps={{
              variant: 'primary',
              children: 'Go to Settings',
              icon: 'IconSettings',
              onClick: () => router.visit('/settings/update'),
            }}
          />
        )}
        <WhatsNewBanner />
        {rerunBanner?.show && (
          <Alert
            title="Your benchmark can be re-scored with Score v2"
            message="We've upgraded the benchmark scoring system. Re-run your benchmark to get an updated Score v2 result on the community leaderboard."
            type="info-inverted"
            variant="solid"
            className="w-full"
            dismissible
            onDismiss={handleDismissRerunBanner}
            buttonProps={{
              variant: 'primary',
              children: 'Re-run benchmark',
              icon: 'IconRefresh',
              onClick: () => router.visit('/settings/benchmark'),
            }}
          />
        )}
        {kiwixBaseUrl && showLibrarySearch && (
          <LibrarySearch kiwixBaseUrl={kiwixBaseUrl} onHide={() => setConfirmHideSearch(true)} />
        )}

        <div
          className={classNames(
            'grid items-start gap-6',
            sidebarOn &&
              (sidebarLeft
                ? 'lg:grid-cols-[300px_minmax(0,1fr)]'
                : 'lg:grid-cols-[minmax(0,1fr)_300px]')
          )}
        >
          <div className={classNames('grid min-w-0 gap-6', sidebarLeft && 'lg:order-2')}>
            {layoutBody}
          </div>
          {sidebarOn && (
            <div className={classNames(sidebarLeft && 'lg:order-1')}>
              <DashboardSidebar h24={prefs.clock24h} />
            </div>
          )}
        </div>

        {linkError && <Alert title={linkError} type="error" variant="solid" className="w-full" />}
      </div>

      <LinkTileModal
        open={linkModalOpen}
        tile={editingTile}
        onClose={() => setLinkModalOpen(false)}
        onSaved={() => {
          setLinkModalOpen(false)
          refreshServices()
        }}
        showError={(msg) => setLinkError(msg)}
      />

      <StyledModal
        open={confirmHideSearch}
        title="Hide the search bar?"
        onClose={() => setConfirmHideSearch(false)}
        onCancel={() => setConfirmHideSearch(false)}
        onConfirm={handleHideLibrarySearch}
        confirmText="Hide"
        confirmLoading={hidingSearch}
        cancelText="Cancel"
      >
        <p className="text-text-secondary">
          Are you sure you want to hide the search bar? It can be turned back on at any time in
          Settings &rarr; Content Manager.
        </p>
      </StyledModal>
    </AppLayout>
  )
}
