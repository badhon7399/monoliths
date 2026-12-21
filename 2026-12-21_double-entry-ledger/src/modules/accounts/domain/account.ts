import type { AccountType, Currency, EntryDirection } from '../../../shared/types/index.js';

export type AccountStatus = 'ACTIVE' | 'FROZEN' | 'CLOSED';

export interface AccountEntity {
  readonly id: string;
  readonly ownerId: string;
  readonly name: string;
  readonly accountType: AccountType;
  readonly currency: Currency;
  readonly isSystem: boolean;
  readonly allowNegative: boolean;
  readonly status: AccountStatus;
  readonly createdAt: string;
}

export interface BalanceProjection {
  readonly accountId: string;
  readonly currency: Currency;
  readonly balanceMinor: bigint;
  readonly version: bigint;
  readonly updatedAt: string;
}

export interface StatementEntry {
  readonly entryId: string;
  readonly accountId: string;
  readonly transactionId: string;
  readonly currency: Currency;
  readonly direction: EntryDirection;
  readonly amountMinor: bigint;
  readonly signedDeltaMinor: bigint;
  readonly description: string;
  readonly referenceId: string;
  readonly occurredAt: string;
}
