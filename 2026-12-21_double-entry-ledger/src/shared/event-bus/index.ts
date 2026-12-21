import type { AccountType, Currency, EntryDirection } from '../types/index.js';

export interface LedgerEntryEventItem {
  readonly entryId: string;
  readonly accountId: string;
  readonly accountType: AccountType;
  readonly currency: Currency;
  readonly direction: EntryDirection;
  readonly amountMinor: string;
}

export interface LedgerTransactionPostedEvent {
  readonly eventId: string;
  readonly eventType: 'LedgerTransactionPosted';
  readonly occurredAt: string;
  readonly transactionId: string;
  readonly referenceId: string;
  readonly description: string;
  readonly fxQuoteId: string | null;
  readonly entries: ReadonlyArray<LedgerEntryEventItem>;
}

export type DomainEventMap = {
  LedgerTransactionPosted: LedgerTransactionPostedEvent;
};

export type DomainEventType = keyof DomainEventMap;

export type EventHandler<K extends DomainEventType> = (
  event: DomainEventMap[K],
) => Promise<void>;

export class InProcessEventBus {
  private readonly handlers = new Map<
    DomainEventType,
    Array<(event: DomainEventMap[DomainEventType]) => Promise<void>>
  >();

  public subscribe<K extends DomainEventType>(eventType: K, handler: EventHandler<K>): void {
    const existing = this.handlers.get(eventType) ?? [];
    existing.push(handler as (event: DomainEventMap[DomainEventType]) => Promise<void>);
    this.handlers.set(eventType, existing);
  }

  public async publish<K extends DomainEventType>(
    eventType: K,
    event: DomainEventMap[K],
  ): Promise<void> {
    const registered = this.handlers.get(eventType) ?? [];
    for (const handler of registered) {
      await handler(event);
    }
  }
}
