import { clickhouseClient } from './client.ts'
import type { RequestLogRow } from './client.ts'

export type InsertRows = (rows: RequestLogRow[]) => Promise<void>

export type ClickhouseWriterOptions = {
  /** Performs the actual insert. Defaults to the shared ClickHouse client. */
  insert?: InsertRows
  /** Buffered rows that trigger an early flush. */
  batchSize?: number
  /** Periodic flush interval. 0 disables the timer (tests, scripts). */
  flushIntervalMs?: number
  /** Insert attempts per batch before it is split or dropped. */
  maxAttempts?: number
}

type PendingBatch = { rows: RequestLogRow[]; attempts: number }

const insertRequestLogs: InsertRows = async (rows) => {
  await clickhouseClient.insert({ table: 'request_logs', values: rows, format: 'JSONEachRow' })
}

/**
 * Buffers request log rows and inserts them into ClickHouse in batches.
 *
 * Failure handling:
 * - A failed batch is kept and retried on later flushes, up to maxAttempts.
 * - A multi-row batch that exhausts its attempts is split in half and each
 *   half gets one more attempt, so a single malformed row ends up dropped on
 *   its own instead of taking its whole batch with it.
 * - A single row that exhausts its attempts is dropped with a console.error.
 * - Rows added while a flush is running go into the next batch, so a failing
 *   batch never blocks or absorbs newer rows.
 * - Flushes never overlap and flush() never rejects.
 */
export class ClickhouseWriter {
  private buffer: RequestLogRow[] = []
  private pending: PendingBatch[] = []
  private inFlight: Promise<void> | null = null
  private timer: ReturnType<typeof setInterval> | null = null
  private readonly insert: InsertRows
  private readonly batchSize: number
  private readonly maxAttempts: number

  constructor(options: ClickhouseWriterOptions = {}) {
    this.insert = options.insert ?? insertRequestLogs
    this.batchSize = options.batchSize ?? 200
    this.maxAttempts = options.maxAttempts ?? 3
    const flushIntervalMs = options.flushIntervalMs ?? 2000
    if (flushIntervalMs > 0) {
      this.timer = setInterval(() => this.tick(), flushIntervalMs)
      // Never keep a process alive just for the flush timer.
      this.timer.unref?.()
    }
  }

  add(row: RequestLogRow): void {
    this.buffer.push(row)
    if (this.buffer.length >= this.batchSize) this.tick()
  }

  /** Rows not yet written (buffered plus failed batches awaiting retry). */
  get pendingRowCount(): number {
    return this.buffer.length + this.pending.reduce((n, b) => n + b.rows.length, 0)
  }

  /**
   * Runs one flush pass: writes buffered rows and retries failed batches.
   * Waits for any in-progress pass first, so calls never overlap. Never rejects.
   */
  async flush(): Promise<void> {
    while (this.inFlight) await this.inFlight
    if (this.buffer.length === 0 && this.pending.length === 0) return
    this.inFlight = this.flushOnce().finally(() => {
      this.inFlight = null
    })
    await this.inFlight
  }

  /**
   * Stops the timer and flushes until every row is written or dropped.
   * Call on shutdown. Terminates because every failure moves a batch closer
   * to being dropped.
   */
  async close(): Promise<void> {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
    while (this.pendingRowCount > 0) await this.flush()
  }

  // Timer and size-triggered flushes skip if a pass is already running; the
  // next tick picks up whatever accumulated meanwhile.
  private tick(): void {
    if (this.inFlight) return
    void this.flush()
  }

  private async flushOnce(): Promise<void> {
    const batches = this.pending.splice(0)
    if (this.buffer.length > 0) batches.push({ rows: this.buffer.splice(0), attempts: 0 })

    for (const batch of batches) {
      try {
        await this.insert(batch.rows)
      } catch (err) {
        this.handleFailure(batch, err)
      }
    }
  }

  private handleFailure(batch: PendingBatch, err: unknown): void {
    batch.attempts += 1
    const count = batch.rows.length
    if (batch.attempts < this.maxAttempts) {
      console.warn(
        `[ClickhouseWriter] insert of ${count} rows failed (attempt ${batch.attempts}/${this.maxAttempts}), will retry:`,
        err,
      )
      this.pending.push(batch)
      return
    }
    if (count > 1) {
      // Isolate a possible bad row: each half gets one final attempt and is
      // split again if it fails.
      const mid = Math.ceil(count / 2)
      console.warn(
        `[ClickhouseWriter] insert of ${count} rows failed ${batch.attempts} times, splitting batch to isolate bad rows:`,
        err,
      )
      const finalAttempt = this.maxAttempts - 1
      this.pending.push(
        { rows: batch.rows.slice(0, mid), attempts: finalAttempt },
        { rows: batch.rows.slice(mid), attempts: finalAttempt },
      )
      return
    }
    console.error(
      `[ClickhouseWriter] DROPPING ${count} row(s) after ${batch.attempts} failed insert attempts (request_id=${batch.rows[0]?.request_id ?? 'unknown'}):`,
      err,
    )
  }
}

// Singleton: import from @tokenlens/shared/clickhouse/writer.
// Never instantiate inside a job handler.
export const clickhouseWriter = new ClickhouseWriter()
