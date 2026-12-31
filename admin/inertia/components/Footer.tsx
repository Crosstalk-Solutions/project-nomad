import { useState } from 'react'
import { usePage } from '@inertiajs/react'
import { UsePageProps } from '../../types/system'
import ThemeToggle from '~/components/ThemeToggle'
import { IconBug } from '@tabler/icons-react'
import DebugInfoModal from './DebugInfoModal'
import { SnowButton, Snowfall } from './Snow'

export default function Footer({ reserveChatSpace = false }: { reserveChatSpace?: boolean }) {
  const { appVersion } = usePage().props as unknown as UsePageProps
  const [debugModalOpen, setDebugModalOpen] = useState(false)
  const [snowing, setSnowing] = useState(false)

  return (
    <footer
      className={`flex flex-wrap items-center justify-center gap-x-3 gap-y-2 border-t border-border-subtle py-4 text-center ${
        reserveChatSpace ? 'pl-4 pr-24 lg:pl-24' : 'px-4'
      }`}
    >
      <p className="min-w-0 text-sm/6 text-desert-stone-dark [overflow-wrap:anywhere]">
        Project NOMAD&reg; Command Center v{appVersion}
      </p>
      <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 whitespace-nowrap text-desert-stone-dark xl:border-l xl:border-border-default xl:pl-3">
        <button
          onClick={() => setDebugModalOpen(true)}
          className="text-sm/6 hover:text-desert-green flex items-center gap-1 cursor-pointer"
        >
          <IconBug className="size-3.5" />
          Debug Info
        </button>
        <ThemeToggle />
        <SnowButton snowing={snowing} setSnowing={setSnowing} />
      </div>
      <DebugInfoModal open={debugModalOpen} onClose={() => setDebugModalOpen(false)} />
      {snowing && <Snowfall />}
    </footer>
  )
}
