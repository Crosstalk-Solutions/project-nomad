import { IconSnowflake } from '@tabler/icons-react'
import { useModals } from '~/context/ModalContext'
import StyledModal from './StyledModal'

interface SnowButtonProps {
  snowing: boolean
  setSnowing: (snowing: boolean) => void
}

/** Seasonal easter egg: hidden from January 5, 2027 (browser local time). */
export function SnowButton({ snowing, setSnowing }: SnowButtonProps) {
  const { openModal, closeModal } = useModals()

  if (new Date() >= new Date(2027, 0, 5)) return null

  const handleClick = () => {
    setSnowing(!snowing)
    if (snowing) return

    const close = () => closeModal('happy-holidays')
    openModal(
      <StyledModal
        title="Happy Holidays!"
        open={true}
        onClose={close}
        onConfirm={() => {
          setSnowing(false)
          close()
        }}
        confirmText="Live Long and Prosper, NOMADs"
        confirmVariant="primary"
      >
        <p className="text-text-primary">The Project NOMAD team wishes you and your loved ones a joyful holiday season! Thank you for your support throughout the year.</p>
      </StyledModal>,
      'happy-holidays'
    )
  }

  return (
    <button
      onClick={handleClick}
      className="text-sm/6 text-gray-500 hover:text-desert-green inline-flex items-center gap-1 cursor-pointer"
    >
      <IconSnowflake className="size-3.5" />
      {snowing ? "Stop snowing" : 'Let it snow'}
    </button>
  )
}

export function Snowfall() {
  return (
    <div aria-hidden="true" className="fixed inset-0 z-50 overflow-hidden pointer-events-none">
      {/* z-50 matches the sidebar and dialogs: later in the DOM, dialogs paint on top. */}
      {/* Index-based values scatter the flakes but stay stable across re-renders. */}
      {Array.from({ length: 100 }, (_, i) => (
        <IconSnowflake
          key={i}
          size={10 + (i % 5) * 3}
          className="absolute -top-6 text-sky-300"
          style={{
            left: `${(i * 61.8) % 100}%`,
            animation: `snowfall ${7 + (i % 6)}s linear ${-(i * 1.7) % 12}s infinite, snowshake ${1 + (i % 4) * 0.3}s ease-in-out infinite alternate`,
          }}
        />
      ))}
      <img
        src="/seasonal/santa.webp"
        alt=""
        className="absolute left-0 top-[8%] w-60"
        style={{
          animation:
            'cross-screen 14s linear infinite, sleigh-bob 1.5s ease-in-out infinite alternate',
        }}
      />
      <img
        src="/seasonal/krampus.webp"
        alt=""
        className="absolute left-0 bottom-0 h-32"
        style={{ animation: 'cross-screen 18s linear 3s infinite backwards, hop 0.7s infinite' }}
      />
    </div>
  )
}
