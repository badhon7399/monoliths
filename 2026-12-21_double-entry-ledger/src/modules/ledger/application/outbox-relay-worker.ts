import type { DbPool } from '../../../shared/db/index.js';
import type { InProcessEventBus } from '../../../shared/event-bus/index.js';
import type { AppLogger } from '../../../shared/logger/index.js';
import { LedgerRepository } from '../infrastructure/ledger-repository.js';

export class OutboxRelayWorker {
  private readonly repo: LedgerRepository;
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private processing = false;

  constructor(
    private readonly pool: DbPool,
    private readonly eventBus: InProcessEventBus,
    private readonly logger: AppLogger,
    private readonly pollIntervalMs: number,
    private readonly batchSize: number,
  ) {
    this.repo = new LedgerRepository(pool);
  }

  public start(): void {
    if (this.running) {
      return;
    }
    this.running = true;
    this.scheduleNext();
  }

  public async stop(): Promise<void> {
    this.running = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    while (this.processing) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }

  private scheduleNext(): void {
    if (!this.running) {
      return;
    }
    this.timer = setTimeout(() => {
      void this.tick();
    }, this.pollIntervalMs);
  }

  private async tick(): Promise<void> {
    if (!this.running) {
      return;
    }
    try {
      await this.drainOnce();
    } catch (err) {
      this.logger.error({ err }, 'OutboxRelayWorker tick failed');
    } finally {
      this.scheduleNext();
    }
  }

  /**
   * Claims a batch of unpublished outbox events with FOR UPDATE SKIP LOCKED,
   * dispatches each event through the Event Bus, and marks them published.
   */
  public async drainOnce(): Promise<number> {
    if (this.processing) {
      return 0;
    }
    this.processing = true;
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const events = await this.repo.claimUnpublishedOutboxBatch(client, this.batchSize);

      for (const evt of events) {
        if (evt.eventType === 'LedgerTransactionPosted') {
          await this.eventBus.publish('LedgerTransactionPosted', evt.payload);
        }
        await this.repo.markOutboxEventPublished(client, evt.id);
      }

      await client.query('COMMIT');
      return events.length;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
      this.processing = false;
    }
  }
}
