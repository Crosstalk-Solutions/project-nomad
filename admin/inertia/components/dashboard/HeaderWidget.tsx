import { createContext, useContext, useEffect, useRef, useState } from 'react'
import classNames from 'classnames'

type TrayContextValue = { openId: string | null; setOpenId: (id: string | null) => void }
const TrayContext = createContext<TrayContextValue>({ openId: null, setOpenId: () => {} })

/**
 * Holds which header widget is open, so opening one closes the others. Clicking
 * outside the tray or pressing Escape closes whatever is open.
 */
export function WidgetTray({ children }: { children: React.ReactNode }) {
  const [openId, setOpenId] = useState<string | null>(null)
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!openId) return
    const onPointer = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpenId(null)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenId(null)
    }
    document.addEventListener('pointerdown', onPointer)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onPointer)
      document.removeEventListener('keydown', onKey)
    }
  }, [openId])

  return (
    <TrayContext.Provider value={{ openId, setOpenId }}>
      <div ref={ref} className="flex items-center gap-1.5">
        {children}
      </div>
    </TrayContext.Provider>
  )
}

export const widgetButtonClass =
  'inline-flex h-10 items-center gap-2 rounded-lg border border-header-line bg-desert-sand px-3 text-sm text-text-primary whitespace-nowrap cursor-pointer transition-colors hover:bg-desert-white focus-visible:outline-2 focus-visible:outline-desert-orange-light'

export function HeaderWidget({
  id,
  label,
  button,
  buttonClassName,
  badge,
  wide,
  children,
}: {
  id: string
  /** Accessible name for the button, e.g. "Internet: Online". */
  label: string
  button: React.ReactNode
  buttonClassName?: string
  badge?: React.ReactNode
  wide?: boolean
  children: React.ReactNode
}) {
  const { openId, setOpenId } = useContext(TrayContext)
  const open = openId === id
  return (
    <div className="relative">
      <button
        type="button"
        aria-label={label}
        title={label}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpenId(open ? null : id)}
        className={classNames(widgetButtonClass, open && '!bg-surface-secondary', buttonClassName)}
      >
        {button}
      </button>
      {badge}
      {open && (
        <div
          role="dialog"
          aria-label={label}
          className={classNames(
            'z-50 grid grid-cols-[minmax(0,1fr)] gap-3 rounded-xl border border-border-default bg-surface-elevated p-4 text-left text-text-primary shadow-xl',
            // Phones: a full-width sheet under the header. Larger: anchored to the button.
            'fixed inset-x-3 top-24 sm:absolute sm:inset-x-auto sm:right-0 sm:top-[calc(100%+8px)]',
            wide ? 'sm:w-[360px]' : 'sm:w-[340px]'
          )}
        >
          {children}
        </div>
      )}
    </div>
  )
}

export function PopoverTitle({
  icon,
  children,
}: {
  icon?: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <h4 className="m-0 flex items-center gap-2 text-sm font-semibold text-text-primary">
      {icon}
      {children}
    </h4>
  )
}

export function Meter({ percent, warn }: { percent: number; warn?: boolean }) {
  return (
    <div className="h-1.5 overflow-hidden rounded-full bg-desert-green-lighter">
      <div
        className={classNames(
          'h-full rounded-full',
          warn ? 'bg-desert-orange-light' : 'bg-desert-green-foreground'
        )}
        style={{ width: `${Math.max(0, Math.min(100, percent))}%` }}
      />
    </div>
  )
}

export function Switch({
  checked,
  onChange,
  label,
  disabled,
}: {
  checked: boolean
  onChange: (next: boolean) => void
  label: string
  disabled?: boolean
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={classNames(
        'relative h-5 w-9 flex-none rounded-full transition-colors cursor-pointer disabled:cursor-not-allowed disabled:opacity-50',
        checked ? 'bg-desert-green' : 'bg-desert-stone-light'
      )}
    >
      <span
        className={classNames(
          'absolute top-[3px] h-3.5 w-3.5 rounded-full bg-white transition-all',
          checked ? 'left-[19px]' : 'left-[3px]'
        )}
      />
    </button>
  )
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  disabled,
  label,
}: {
  value: T
  options: { value: T; label: string }[]
  onChange: (v: T) => void
  disabled?: boolean
  label: string
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className="inline-flex gap-0.5 rounded-lg border border-border-default bg-surface-secondary p-0.5"
    >
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={value === o.value}
          disabled={disabled}
          onClick={() => onChange(o.value)}
          className={classNames(
            'min-h-7 rounded-md px-2.5 text-xs cursor-pointer disabled:cursor-not-allowed disabled:opacity-50',
            value === o.value
              ? 'bg-desert-green font-semibold text-white'
              : 'text-text-secondary hover:text-text-primary'
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}
