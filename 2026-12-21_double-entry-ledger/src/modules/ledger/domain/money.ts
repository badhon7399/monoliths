import { LedgerInvariantError } from '../../../shared/errors/index.js';
import type { Currency } from '../../../shared/types/index.js';

export class Money {
  public readonly amountMinor: bigint;
  public readonly currency: Currency;

  private constructor(amountMinor: bigint, currency: Currency) {
    this.amountMinor = amountMinor;
    this.currency = currency;
  }

  public static of(amountMinor: bigint, currency: Currency): Money {
    return new Money(amountMinor, currency);
  }

  public static positive(amountMinor: bigint, currency: Currency): Money {
    if (amountMinor <= 0n) {
      throw new LedgerInvariantError('Monetary amount must be strictly positive');
    }
    return new Money(amountMinor, currency);
  }

  public static zero(currency: Currency): Money {
    return new Money(0n, currency);
  }

  public add(other: Money): Money {
    this.assertSameCurrency(other);
    return new Money(this.amountMinor + other.amountMinor, this.currency);
  }

  public subtract(other: Money): Money {
    this.assertSameCurrency(other);
    return new Money(this.amountMinor - other.amountMinor, this.currency);
  }

  public isNegative(): boolean {
    return this.amountMinor < 0n;
  }

  public isZero(): boolean {
    return this.amountMinor === 0n;
  }

  public equals(other: Money): boolean {
    return this.currency === other.currency && this.amountMinor === other.amountMinor;
  }

  private assertSameCurrency(other: Money): void {
    if (this.currency !== other.currency) {
      throw new LedgerInvariantError(
        `Currency mismatch: cannot combine ${this.currency} with ${other.currency}`,
      );
    }
  }
}
