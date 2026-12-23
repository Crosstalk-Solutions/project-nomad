/**
 * How much memory the knowledge base needs, how it is stored, and a switch between compact (int8 in
 * memory, full vectors on disk) and full-precision storage. Shown under the Knowledge Base Retrieval switch so an
 * existing install that outgrew its memory can see why searches are slow and fix it. Server: GET/POST /api/rag/storage.
 */
import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import api from '~/lib/api'
import { formatBytes } from '~/lib/util'
import Switch from './inputs/Switch'
import Alert from './Alert'
import StyledModal from './StyledModal'

export default function KbStorageCard() {
  const queryClient = useQueryClient()
  const [notice, setNotice] = useState<string | null>(null)
  const [pending, setPending] = useState<'compact' | 'full' | null>(null)
  const { data, isLoading } = useQuery({
    queryKey: ['kbStorage', 0],
    queryFn: () => api.getKbStorage(0),
    // a rebuild after a switch takes hours: keep the status current while Qdrant reports "yellow"
    refetchInterval: (q) => (q.state.data?.qdrantStatus === 'yellow' ? 30_000 : false),
  })
  const switchMode = useMutation({
    mutationFn: (mode: 'compact' | 'full') => api.setKbStorage(mode),
    onSuccess: (result) => {
      setNotice(
        result?.message ??
          'Could not switch storage. Check that the AI Assistant service is running.'
      )
      queryClient.invalidateQueries({ queryKey: ['kbStorage'] })
    },
    onSettled: () => setPending(null),
  })

  if (isLoading || !data) return null
  if (data.storedChunks === 0 && data.level === 'ok') return null

  const rebuilding = data.qdrantStatus === 'yellow'
  // full precision is offered only when it would still fit in memory
  const fullFits = data.fullBytes <= data.budgetBytes
  const switchDisabled = switchMode.isPending || rebuilding || (data.compact && !fullFits)

  return (
    <div className="space-y-2">
      <Switch
        checked={data.compact}
        disabled={switchDisabled}
        onChange={(checked) => setPending(checked ? 'compact' : 'full')}
        label="Compact Knowledge Base Storage"
        description="Keeps a compressed copy of each entry in memory and the full vectors on disk, so a large knowledge base needs about 4× less memory. Results are re-checked against the full vectors. Switching rebuilds the storage in the background; on a large library that takes hours, and search keeps working meanwhile."
      />
      <p className="text-sm text-text-secondary">
        {data.storedChunks.toLocaleString()} entries · needs {formatBytes(data.neededBytes, 1)} of{' '}
        {formatBytes(data.budgetBytes, 1)} available
      </p>
      {data.compact && !fullFits && (
        <p className="text-sm text-text-secondary">
          Full-precision storage would need {formatBytes(data.fullBytes, 1)}, more than is
          available, so this knowledge base stays compact.
        </p>
      )}
      {data.level !== 'ok' && (
        <Alert type="warning" title="Knowledge base storage" message={data.message} />
      )}
      {rebuilding && (
        <Alert
          type="info"
          title="Rebuilding storage in the background"
          message="Searches can be slow until the rebuild finishes. On a large library it takes hours."
        />
      )}
      {notice && <p className="text-sm text-text-secondary">{notice}</p>}
      {pending && (
        <StyledModal
          title={pending === 'compact' ? 'Use Compact Storage?' : 'Use Full-Precision Storage?'}
          open={true}
          confirmText="Switch"
          cancelText="Cancel"
          confirmVariant="primary"
          confirmLoading={switchMode.isPending}
          onConfirm={() => switchMode.mutate(pending)}
          onCancel={() => setPending(null)}
          onClose={() => setPending(null)}
        >
          <p className="text-text-primary">
            {pending === 'compact'
              ? 'The knowledge base will keep a compressed copy of each entry in memory and move the full vectors to disk.'
              : 'The knowledge base will keep the full vectors in memory again.'}{' '}
            Qdrant rebuilds the storage in the background. On a large library this takes hours.
            Nothing is deleted, and search keeps working while it runs.
          </p>
        </StyledModal>
      )}
    </div>
  )
}
