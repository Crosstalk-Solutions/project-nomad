/**
 * How much memory the knowledge base needs, how it is stored, and a switch between compact (int8 in
 * memory, full vectors on disk) and full-precision storage. Shown under the Knowledge Base Retrieval switch so an
 * existing install that outgrew its memory can see why searches are slow and fix it. Server: GET/POST /api/rag/storage.
 */
import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import api from '~/lib/api'
import { formatBytes } from '~/lib/util'
import StyledButton from './StyledButton'

export default function KbStorageCard() {
  const queryClient = useQueryClient()
  const [notice, setNotice] = useState<string | null>(null)
  const { data, isLoading } = useQuery({
    queryKey: ['kbStorage', 0],
    queryFn: () => api.getKbStorage(0),
    // a rebuild after a switch takes hours: keep the status current while Qdrant reports "yellow"
    refetchInterval: (q) => (q.state.data?.qdrantStatus === 'yellow' ? 30_000 : false),
  })
  const switchMode = useMutation({
    mutationFn: (mode: 'compact' | 'full') => api.setKbStorage(mode),
    onSuccess: (result) => {
      setNotice(result?.message ?? 'Could not switch storage. Check that the AI Assistant service is running.')
      queryClient.invalidateQueries({ queryKey: ['kbStorage'] })
    },
  })

  if (isLoading || !data) return null
  if (data.storedChunks === 0 && data.level === 'ok') return null

  const rebuilding = data.qdrantStatus === 'yellow'
  const tone =
    data.level === 'ok'
      ? 'border-border-subtle'
      : 'border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/30'

  return (
    <div className={`rounded-md border p-4 space-y-2 ${tone}`}>
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm font-semibold text-text-primary">
          Knowledge base storage: {data.compact ? 'compact' : 'full precision'}
          {rebuilding && <span className="ml-2 font-normal text-text-secondary">(rebuilding in the background)</span>}
        </p>
        <span className="text-xs text-text-muted">
          {data.storedChunks.toLocaleString()} entries · needs {formatBytes(data.neededBytes, 1)} of{' '}
          {formatBytes(data.budgetBytes, 1)} available
        </span>
      </div>
      <p className="text-sm text-text-secondary">{data.message}</p>
      {rebuilding && (
        <p className="text-sm text-text-secondary">
          While the rebuild runs, searches can still be slow. On a large library it takes hours.
        </p>
      )}
      {notice && <p className="text-sm text-text-secondary">{notice}</p>}
      <div className="flex gap-2">
        {!data.compact && (
          <StyledButton
            variant={data.level === 'ok' ? 'outline' : 'primary'}
            size="sm"
            disabled={switchMode.isPending}
            onClick={() => switchMode.mutate('compact')}
          >
            Use compact storage
          </StyledButton>
        )}
        {data.compact && data.fullBytes <= data.budgetBytes && (
          <StyledButton
            variant="outline"
            size="sm"
            disabled={switchMode.isPending}
            onClick={() => switchMode.mutate('full')}
          >
            Use full-precision storage
          </StyledButton>
        )}
      </div>
    </div>
  )
}
