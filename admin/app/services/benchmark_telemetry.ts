import { access, readdir, readFile } from 'node:fs/promises'
import transmit from '@adonisjs/transmit/services/main'
import si from 'systeminformation'
import logger from '@adonisjs/core/services/logger'
import { BROADCAST_CHANNELS } from '../../constants/broadcast.js'
import type { BenchmarkStatus, BenchmarkTelemetry } from '../../types/benchmark.js'

const SAMPLE_INTERVAL_MS = 1000

/**
 * Total bytes read and written by physical disks, from the kernel counters in
 * /sys/block/<dev>/stat (sectors read and written, fields 3 and 7, 512 bytes each).
 * Only entries with a `device` link count, which skips loop, dm and other virtual
 * devices so LVM isn't counted twice. Used instead of `si.fsStats()`, which only
 * sees disks mounted in this container's namespace and so reports 0 here (#1725).
 */
export async function readDiskBytes(root = '/sys/block'): Promise<{ read: number; written: number } | null> {
  try {
    let read = 0
    let written = 0
    for (const dev of await readdir(root)) {
      const physical = await access(`${root}/${dev}/device`).then(() => true, () => false)
      if (!physical) continue
      const fields = (await readFile(`${root}/${dev}/stat`, 'utf8')).trim().split(/\s+/)
      read += Number(fields[2]) * 512
      written += Number(fields[6]) * 512
    }
    return { read, written }
  } catch {
    return null
  }
}

/**
 * Samples host telemetry (per-core CPU load, temperature, disk throughput) on a
 * timer and broadcasts it over SSE while a benchmark runs. Read-only: the sampler
 * runs in the orchestration process, never inside the sysbench container, so it
 * cannot influence the scored numbers.
 *
 * CPU and temperature come from `systeminformation` and disk throughput from
 * /sys/block, both host counters that aren't namespaced, so this works from inside
 * a container too.
 * Temperature legitimately isn't available on every host (VMs, some hwmon-less
 * boards) and is reported as null rather than faked.
 */
export class BenchmarkTelemetrySampler {
  private timer: NodeJS.Timeout | null = null
  private readonly benchmarkId: string | null
  private status: BenchmarkStatus = 'starting'
  private startedAt = Date.now()
  private stageMetric: BenchmarkTelemetry['stage_metric'] | undefined
  private gpu: BenchmarkTelemetry['gpu'] | undefined
  private sampling = false
  private lastDisk: { read: number; written: number; at: number } | null = null

  constructor(benchmarkId: string | null) {
    this.benchmarkId = benchmarkId
  }

  start() {
    if (this.timer) return
    this.startedAt = Date.now()
    // Prime systeminformation's per-second deltas and emit an initial frame,
    // then continue on the interval.
    void this._sample()
    this.timer = setInterval(() => void this._sample(), SAMPLE_INTERVAL_MS)
  }

  /** Tag subsequent frames with the current stage; clears any prior in-test state. */
  setStage(status: BenchmarkStatus) {
    this.status = status
    this.stageMetric = undefined
    this.gpu = undefined
  }

  /** Inject an in-test metric (e.g. live AI tokens/sec) into subsequent frames. */
  setStageMetric(kind: NonNullable<BenchmarkTelemetry['stage_metric']>['kind'], value: number, ttftMs?: number) {
    this.stageMetric = { kind, value, ...(ttftMs !== undefined ? { ttft_ms: ttftMs } : {}) }
  }

  /** Inject NVIDIA GPU stats into subsequent frames (null clears them). */
  setGpuStats(gpu: NonNullable<BenchmarkTelemetry['gpu']> | null) {
    this.gpu = gpu ?? undefined
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
  }

  private async _sample() {
    // Skip if the previous sample is still in flight (currentLoad can take a
    // couple hundred ms); never let samples pile up.
    if (this.sampling) return
    this.sampling = true
    try {
      const [load, temp, disk] = await Promise.all([
        si.currentLoad().catch(() => null),
        si.cpuTemperature().catch(() => null),
        readDiskBytes(),
      ])

      const overall = load ? Math.max(0, Math.round(load.currentLoad)) : 0
      const perCore = load?.cpus?.map((c) => Math.max(0, Math.round(c.load))) ?? []
      const tempC = temp && typeof temp.main === 'number' && temp.main > 0 ? Math.round(temp.main) : null
      const now = Date.now()
      const last = this.lastDisk
      const secs = last ? (now - last.at) / 1000 : 0
      const rate = (bytes: number) => (secs > 0 ? Number((Math.max(0, bytes) / secs / 1e6).toFixed(1)) : 0)
      const readMb = disk && last ? rate(disk.read - last.read) : 0
      const writeMb = disk && last ? rate(disk.written - last.written) : 0
      this.lastDisk = disk ? { ...disk, at: now } : null

      const payload: BenchmarkTelemetry = {
        benchmark_id: this.benchmarkId,
        status: this.status,
        t: Date.now() - this.startedAt,
        cpu: { overall, per_core: perCore },
        temp_c: tempC,
        disk: { read_mb_s: readMb, write_mb_s: writeMb },
        ...(this.stageMetric ? { stage_metric: this.stageMetric } : {}),
        ...(this.gpu ? { gpu: this.gpu } : {}),
      }

      transmit.broadcast(BROADCAST_CHANNELS.BENCHMARK_TELEMETRY, payload)
    } catch (err) {
      logger.debug(`[BenchmarkTelemetry] sample failed: ${err.message}`)
    } finally {
      this.sampling = false
    }
  }
}
