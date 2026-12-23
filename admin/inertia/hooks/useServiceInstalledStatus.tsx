import { useQuery } from '@tanstack/react-query'
import { ServiceSlim } from '../../types/services'
import api from '~/lib/api'

const useServiceInstalledStatus = (serviceName: string) => {
  const { data, isFetching } = useQuery<ServiceSlim[] | undefined>({
    queryKey: ['installed-services'],
    queryFn: () => api.getSystemServices(),
  })

  const service = data?.find((s) => s.service_name === serviceName && s.installed)
  const isInstalled = !!service
  const isRunning = service?.status === 'running'

  return { isInstalled, isRunning, loading: isFetching }
}

export default useServiceInstalledStatus
