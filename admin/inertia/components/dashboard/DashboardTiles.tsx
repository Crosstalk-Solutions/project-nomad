import { Link } from '@inertiajs/react'
import {
  IconChevronLeft,
  IconChevronRight,
  IconExternalLink,
  IconPencil,
  IconPin,
  IconPinFilled,
  IconPlus,
  IconTrash,
} from '@tabler/icons-react'
import classNames from 'classnames'
import type { ServiceSlim } from '../../../types/services'
import type { DashboardCategory } from '../../../constants/dashboard_categories'
import { linkTileColor } from '../../../constants/link_tile_colors'

export type DashboardGroup = DashboardCategory | 'manage'

export type DashboardItem = {
  /** Stable id used for pinning: "service:<name>" or "page:<path>". */
  id: string
  label: string
  to: string
  external: boolean
  description: string
  renderIcon: (className: string) => React.ReactNode
  poweredBy: string | null
  group: DashboardGroup
  displayOrder: number
  /** "Start here" badge (Easy Setup until it has been visited). */
  highlight?: boolean
  /** Shows "Needs internet" while NOMAD is offline. */
  needsInternet?: boolean
  linkTile?: ServiceSlim
}

export type TileVariant = 'fill' | 'card' | 'slim' | 'link'

export type TileActions = {
  pinned: boolean
  onTogglePin: React.MouseEventHandler<HTMLButtonElement>
  /** False while the saved dashboard settings are loading or could not be read. */
  canEdit: boolean
  offline: boolean
  /** Pinned row only: move this pin earlier or later. */
  onMove?: (direction: -1 | 1) => void
  isFirst?: boolean
  isLast?: boolean
  /** Link tiles only. */
  onEditLink?: () => void
  onRemoveLink?: () => void
  confirmingRemove?: boolean
  onConfirmRemove?: () => void
  onCancelRemove?: () => void
}

function ItemLink({
  item,
  className,
  children,
}: {
  item: DashboardItem
  className?: string
  children: React.ReactNode
}) {
  return item.external ? (
    <a href={item.to} target="_blank" rel="noopener noreferrer" className={className}>
      {children}
    </a>
  ) : (
    <Link href={item.to} className={className}>
      {children}
    </Link>
  )
}

function PinButton({
  item,
  pinned,
  onToggle,
  disabled,
  className,
}: {
  item: DashboardItem
  pinned: boolean
  onToggle: TileActions['onTogglePin']
  disabled?: boolean
  className?: string
}) {
  const Icon = pinned ? IconPinFilled : IconPin
  return (
    <button
      type="button"
      onClick={onToggle}
      data-pin-id={item.id}
      disabled={disabled}
      aria-pressed={pinned}
      aria-label={`${pinned ? 'Unpin' : 'Pin'} ${item.label}`}
      title={disabled ? NOT_LOADED_TITLE : pinned ? 'Unpin' : 'Pin to top'}
      className={classNames(
        'grid h-8 w-8 place-items-center rounded-lg transition-opacity cursor-pointer hover:bg-current/15 disabled:cursor-not-allowed disabled:hover:bg-transparent',
        pinned
          ? 'opacity-100'
          : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-75',
        className
      )}
    >
      <Icon size={18} />
    </button>
  )
}

const NOT_LOADED_TITLE = 'Your saved dashboard settings are still loading'

// The two badges are independent: a tile can be the suggested starting point and
// need the internet at the same time, and the offline reason must not be hidden by
// the other badge or by the Internet widget being switched off.
const startHereClass =
  'rounded-full bg-badge-accent px-2 py-0.5 text-[11px] font-bold text-badge-accent-text'
const needsInternetClass =
  'rounded-full border border-desert-orange/40 bg-desert-sand px-2 py-0.5 text-[11px] font-semibold text-desert-orange-foreground'

const showsStartHere = (item: DashboardItem) => Boolean(item.highlight)
const showsNeedsInternet = (item: DashboardItem, offline: boolean) =>
  Boolean(item.needsInternet && offline)

/**
 * Full-size tiles: "Start here" sits top right, "Needs internet" bottom left in the
 * strip the tile keeps clear for its controls, so neither covers the other or the pin.
 */
function Badges({ item, offline }: { item: DashboardItem; offline: boolean }) {
  return (
    <>
      {showsStartHere(item) && (
        <span
          className={classNames('pointer-events-none absolute right-2.5 top-2.5', startHereClass)}
        >
          Start here
        </span>
      )}
      {showsNeedsInternet(item, offline) && (
        <span
          className={classNames(
            'pointer-events-none absolute bottom-2.5 left-[18px]',
            needsInternetClass
          )}
        >
          Needs internet
        </span>
      )}
    </>
  )
}

const variantClasses: Record<TileVariant, { tile: string; chip: string; text: string }> = {
  fill: {
    tile: 'bg-desert-green border border-desert-green text-white hover:bg-btn-green-hover hover:shadow-lg',
    chip: 'bg-white/15',
    text: 'text-white/90',
  },
  card: {
    tile: 'bg-surface-primary border border-border-default text-text-primary hover:border-desert-green-light hover:shadow-lg',
    chip: 'bg-desert-green text-white',
    text: 'text-text-secondary',
  },
  slim: {
    tile: 'bg-transparent border border-border-default text-text-primary hover:bg-surface-primary',
    chip: 'bg-desert-white text-desert-green-foreground border border-border-subtle',
    text: 'text-text-secondary',
  },
  link: {
    tile: 'border-2 border-dashed text-text-primary hover:bg-surface-secondary',
    chip: 'border',
    text: 'text-text-secondary',
  },
}

/** One dashboard tile. Grid and Grouped layouts and the Pinned row use it. */
export function Tile({
  item,
  variant,
  big,
  actions,
}: {
  item: DashboardItem
  variant: TileVariant
  big?: boolean
  actions: TileActions
}) {
  const v = variantClasses[variant]
  const linkColor = variant === 'link' ? linkTileColor(item.linkTile?.link_color) : null
  const slim = variant === 'slim'

  return (
    <div className="group relative">
      <ItemLink
        item={item}
        className={classNames(
          'grid h-full gap-x-3.5 gap-y-1 rounded-xl transition-all hover:-translate-y-px',
          slim
            ? classNames(
                'grid-cols-[auto_1fr] items-center px-3.5 py-3',
                actions.onMove ? 'pr-28' : 'pr-12'
              )
            : classNames(
                'grid-cols-[auto_1fr] content-start p-[18px] pb-10',
                big ? 'min-h-[150px]' : 'min-h-[120px]'
              ),
          v.tile,
          linkColor && `${linkColor.border} ${linkColor.bg}`
        )}
      >
        <span
          className={classNames(
            'grid place-items-center',
            slim ? 'h-9 w-9 rounded-lg' : 'row-span-3 h-[46px] w-[46px] rounded-[10px]',
            v.chip,
            linkColor && `${linkColor.border} ${linkColor.marker}`
          )}
        >
          {item.renderIcon(slim ? 'size-5' : 'size-[26px]')}
        </span>
        {slim ? (
          // Slim tiles have no spare corner, so the badges sit in line after the name.
          <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <h3 className="m-0 text-[15px] font-semibold leading-tight">{item.label}</h3>
            {showsStartHere(item) && <span className={startHereClass}>Start here</span>}
            {showsNeedsInternet(item, actions.offline) && (
              <span className={needsInternetClass}>Needs internet</span>
            )}
          </span>
        ) : (
          <h3
            className={classNames(
              'm-0 font-semibold leading-tight',
              big ? 'text-[19px]' : 'text-[17px]',
              actions.onEditLink && 'pr-12'
            )}
          >
            {item.label}
          </h3>
        )}
        {!slim && item.poweredBy && (
          <span
            className={classNames(
              'text-xs',
              variant === 'fill' ? 'text-white/80' : 'text-text-secondary'
            )}
          >
            Powered by {item.poweredBy}
          </span>
        )}
        {!slim && item.description && (
          <p className={classNames('m-0 mt-1 text-[13.5px] leading-snug', v.text)}>
            {item.description}
          </p>
        )}
      </ItemLink>

      {variant === 'link' && (
        <span
          className={classNames('pointer-events-none absolute left-2 top-2', linkColor?.marker)}
          title="A shortcut you added. NOMAD does not manage this."
        >
          <IconExternalLink size={14} />
        </span>
      )}
      {!slim && <Badges item={item} offline={actions.offline} />}
      <TileControls item={item} actions={actions} variant={variant} />
    </div>
  )
}

function TileControls({
  item,
  actions,
  variant,
}: {
  item: DashboardItem
  actions: TileActions
  variant: TileVariant | 'app'
}) {
  const onFill = variant === 'fill'
  const tone = onFill ? 'text-white' : 'text-text-secondary'

  if (actions.confirmingRemove) {
    return (
      <div className="absolute right-2 top-2 flex items-center gap-1">
        <button
          type="button"
          onClick={actions.onConfirmRemove}
          className="rounded bg-desert-red px-2 py-1 text-xs font-medium text-white hover:brightness-110 cursor-pointer"
        >
          Remove
        </button>
        <button
          type="button"
          onClick={actions.onCancelRemove}
          className="rounded border border-border-default bg-surface-primary px-2 py-1 text-xs text-text-secondary hover:bg-surface-secondary cursor-pointer"
        >
          Cancel
        </button>
      </div>
    )
  }

  return (
    <>
      {item.linkTile && actions.onEditLink && (
        <div
          className={classNames(
            'absolute flex items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100',
            // Launcher icons carry the pin in the top right corner, so the link
            // controls take the top left there. Other tiles pin at the bottom.
            variant === 'app' ? 'left-1 top-1' : 'right-2 top-2'
          )}
        >
          <button
            type="button"
            onClick={actions.onEditLink}
            title="Edit this link"
            aria-label={`Edit ${item.label}`}
            className="rounded p-1 text-text-muted hover:bg-surface-secondary hover:text-text-primary cursor-pointer"
          >
            <IconPencil size={16} />
          </button>
          <button
            type="button"
            onClick={actions.onRemoveLink}
            title="Remove this link"
            aria-label={`Remove ${item.label}`}
            className="rounded p-1 text-text-muted hover:bg-surface-secondary hover:text-desert-red cursor-pointer"
          >
            <IconTrash size={16} />
          </button>
        </div>
      )}
      <div
        className={classNames(
          'absolute flex items-center gap-0.5',
          variant === 'app'
            ? 'right-1 top-1'
            : variant === 'slim'
              ? 'right-2 top-1/2 -translate-y-1/2'
              : 'bottom-2 right-2',
          variant === 'app' ? 'text-text-secondary' : tone
        )}
      >
        {actions.onMove && (
          <>
            <button
              type="button"
              disabled={actions.isFirst || !actions.canEdit}
              onClick={() => actions.onMove?.(-1)}
              aria-label={`Move ${item.label} earlier`}
              title="Move earlier"
              className="grid h-8 w-8 place-items-center rounded-lg opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 hover:bg-current/15 disabled:hidden cursor-pointer"
            >
              <IconChevronLeft size={18} />
            </button>
            <button
              type="button"
              disabled={actions.isLast || !actions.canEdit}
              onClick={() => actions.onMove?.(1)}
              aria-label={`Move ${item.label} later`}
              title="Move later"
              className="grid h-8 w-8 place-items-center rounded-lg opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 hover:bg-current/15 disabled:hidden cursor-pointer"
            >
              <IconChevronRight size={18} />
            </button>
          </>
        )}
        <PinButton
          item={item}
          pinned={actions.pinned}
          onToggle={actions.onTogglePin}
          disabled={!actions.canEdit}
          className={variant === 'app' ? '!h-7 !w-7' : ''}
        />
      </div>
    </>
  )
}

/** Launcher layout: an app-drawer icon. */
export function AppIcon({ item, actions }: { item: DashboardItem; actions: TileActions }) {
  const linkColor = item.linkTile ? linkTileColor(item.linkTile.link_color) : null
  return (
    <div className="group relative">
      <ItemLink
        item={item}
        className="grid h-full justify-items-center gap-2 rounded-xl border border-transparent px-2 pb-3 pt-3.5 text-center text-[13px] font-semibold leading-tight text-text-primary hover:border-border-default hover:bg-surface-primary"
      >
        <span
          className={classNames(
            'relative grid h-[52px] w-[52px] place-items-center rounded-[14px]',
            linkColor
              ? classNames('border-2 border-dashed', linkColor.border, linkColor.marker)
              : item.group === 'manage'
                ? 'border border-border-default bg-desert-white text-desert-green-foreground'
                : 'bg-desert-green text-white'
          )}
        >
          {item.renderIcon('size-[26px]')}
          {item.highlight && (
            <span
              title="Start here"
              className="absolute -right-1 -top-1 h-2.5 w-2.5 rounded-full border-2 border-desert-sand bg-badge-accent"
            />
          )}
        </span>
        <span>{item.label}</span>
        {item.needsInternet && actions.offline && (
          <span className="text-[11px] font-normal text-desert-orange-foreground">
            Needs internet
          </span>
        )}
      </ItemLink>
      <TileControls item={item} actions={actions} variant="app" />
    </div>
  )
}

export function AddLinkTile({ onClick, compact }: { onClick: () => void; compact?: boolean }) {
  if (compact) {
    return (
      <button
        type="button"
        onClick={onClick}
        className="grid justify-items-center gap-2 rounded-xl px-2 pb-3 pt-3.5 text-center text-[13px] font-semibold leading-tight text-desert-stone-dark hover:bg-surface-primary hover:text-text-primary cursor-pointer"
      >
        <span className="grid h-[52px] w-[52px] place-items-center rounded-[14px] border-2 border-dashed border-border-default">
          <IconPlus size={24} />
        </span>
        Add a link
      </button>
    )
  }
  return (
    <button
      type="button"
      onClick={onClick}
      className="grid min-h-[120px] grid-cols-[auto_1fr] content-start gap-x-3.5 gap-y-1 rounded-xl border-2 border-dashed border-border-default bg-transparent p-[18px] text-left text-desert-stone-dark transition-colors hover:border-desert-green-foreground hover:text-text-primary cursor-pointer"
    >
      <span className="row-span-2 grid h-[46px] w-[46px] place-items-center rounded-[10px] border border-dashed border-border-default">
        <IconPlus size={24} />
      </span>
      <h3 className="m-0 text-[17px] font-semibold">Add a link</h3>
      <p className="m-0 text-[13.5px]">A shortcut to something else on your network</p>
    </button>
  )
}

export function SectionHeading({ title, note }: { title: string; note?: string }) {
  return (
    <div className="flex items-baseline gap-2.5">
      <h2 className="m-0 text-[13px] font-semibold uppercase tracking-[0.09em] text-desert-stone-dark">
        {title}
      </h2>
      {note && <span className="font-mono text-xs text-desert-stone-dark">{note}</span>}
      <span className="h-px flex-1 self-center bg-border-default" />
    </div>
  )
}
