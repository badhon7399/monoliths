import { describe, expect, it } from 'vitest';
import {
  computeAuditEntryHash,
  GENESIS_HASH,
  verifyHashChain,
  type AuditLogRecord,
} from '../../src/modules/audit/index.js';
import {
  convertMinorUnitsHalfEven,
  formatScaledRate,
} from '../../src/modules/fx-rates/index.js';
import { Money, validateZeroSumEntries } from '../../src/modules/ledger/index.js';
import { computeRequestHash } from '../../src/modules/transfers/index.js';
import { parsePositiveMinorUnits } from '../../src/shared/types/index.js';

describe('Domain Unit Tests', () => {
  describe('Money value object (BigInt minor units)', () => {
    it('adds and subtracts same-currency minor units accurately', () => {
      const a = Money.positive(1050n, 'USD');
      const b = Money.positive(250n, 'USD');
      expect(a.add(b).amountMinor).toBe(1300n);
      expect(a.subtract(b).amountMinor).toBe(800n);
    });

    it('rejects cross-currency arithmetic', () => {
      const usd = Money.positive(1000n, 'USD');
      const eur = Money.positive(1000n, 'EUR');
      expect(() => usd.add(eur)).toThrow(/Currency mismatch/);
    });

    it('rejects non-positive amounts in Money.positive', () => {
      expect(() => Money.positive(0n, 'USD')).toThrow();
      expect(() => Money.positive(-10n, 'USD')).toThrow();
    });

    it('rejects floating-point numbers in parsePositiveMinorUnits', () => {
      expect(() => parsePositiveMinorUnits(10.5)).toThrow(/positive integer/);
      expect(() => parsePositiveMinorUnits('10.50')).toThrow(/positive integer/);
      expect(() => parsePositiveMinorUnits('-100')).toThrow(/positive integer/);
      expect(() => parsePositiveMinorUnits('0')).toThrow(/greater than zero/);
      expect(parsePositiveMinorUnits('1050')).toBe(1050n);
      expect(parsePositiveMinorUnits(1050)).toBe(1050n);
    });
  });

  describe('Double-entry zero-sum validator', () => {
    it('accepts balanced single-currency transaction', () => {
      expect(() =>
        validateZeroSumEntries([
          { accountId: 'a1', currency: 'USD', direction: 'DEBIT', amountMinor: 5000n },
          { accountId: 'a2', currency: 'USD', direction: 'CREDIT', amountMinor: 4900n },
          { accountId: 'a3', currency: 'USD', direction: 'CREDIT', amountMinor: 100n },
        ]),
      ).not.toThrow();
    });

    it('accepts balanced multi-currency FX transaction (2 balanced currency legs)', () => {
      expect(() =>
        validateZeroSumEntries([
          { accountId: 'user-usd', currency: 'USD', direction: 'DEBIT', amountMinor: 1000n },
          { accountId: 'clr-usd', currency: 'USD', direction: 'CREDIT', amountMinor: 1000n },
          { accountId: 'clr-bdt', currency: 'BDT', direction: 'DEBIT', amountMinor: 120000n },
          { accountId: 'user-bdt', currency: 'BDT', direction: 'CREDIT', amountMinor: 120000n },
        ]),
      ).not.toThrow();
    });

    it('rejects transactions with fewer than 2 entries', () => {
      expect(() =>
        validateZeroSumEntries([
          { accountId: 'a1', currency: 'USD', direction: 'DEBIT', amountMinor: 100n },
        ]),
      ).toThrow(/at least 2 entries/);
    });

    it('rejects imbalanced transactions', () => {
      expect(() =>
        validateZeroSumEntries([
          { accountId: 'a1', currency: 'USD', direction: 'DEBIT', amountMinor: 1000n },
          { accountId: 'a2', currency: 'USD', direction: 'CREDIT', amountMinor: 999n },
        ]),
      ).toThrow(/zero-sum violation/);
    });
  });

  describe('FX deterministic half-even (banker’s) rounding', () => {
    it('rounds exact halves to nearest even integer', () => {
      // Scale = 10 for crisp tie testing:
      // 25 / 10 = 2.5 -> 2 (even)
      expect(convertMinorUnitsHalfEven(5n, 5n, 10n)).toBe(2n);
      // 35 / 10 = 3.5 -> 4 (even)
      expect(convertMinorUnitsHalfEven(7n, 5n, 10n)).toBe(4n);
      // 45 / 10 = 4.5 -> 4 (even)
      expect(convertMinorUnitsHalfEven(9n, 5n, 10n)).toBe(4n);
      // 55 / 10 = 5.5 -> 6 (even)
      expect(convertMinorUnitsHalfEven(11n, 5n, 10n)).toBe(6n);
    });

    it('converts USD to BDT with 1e8 scaled integer rate without floats', () => {
      // $50.00 (5000 minor) * 120.00000000 (12000000000n) / 1e8 = 600000 minor (6000.00 BDT)
      expect(convertMinorUnitsHalfEven(5000n, 12_000_000_000n)).toBe(600_000n);
      expect(formatScaledRate(12_000_000_000n)).toBe('120.00000000');
      expect(formatScaledRate(92_000_000n)).toBe('0.92000000');
    });
  });

  describe('Canonical request hashing & Audit SHA-256 hash chain', () => {
    it('produces identical request hashes regardless of JSON key ordering', () => {
      const h1 = computeRequestHash('POST', '/v1/transfers', {
        amount_minor: '1000',
        currency: 'USD',
        meta: { b: 2, a: 1 },
      });
      const h2 = computeRequestHash('POST', '/v1/transfers', {
        meta: { a: 1, b: 2 },
        currency: 'USD',
        amount_minor: '1000',
      });
      expect(h1).toBe(h2);
    });

    it('verifies a valid hash chain and detects tampering', () => {
      const p1 = { tx: 'tx-1', amount: '1000' };
      const h1 = computeAuditEntryHash({
        prevHash: GENESIS_HASH,
        eventId: 'e1',
        eventType: 'LedgerTransactionPosted',
        aggregateId: 'tx-1',
        payload: p1,
      });

      const p2 = { tx: 'tx-2', amount: '2000' };
      const h2 = computeAuditEntryHash({
        prevHash: h1,
        eventId: 'e2',
        eventType: 'LedgerTransactionPosted',
        aggregateId: 'tx-2',
        payload: p2,
      });

      const records: AuditLogRecord[] = [
        {
          sequenceNo: 1n,
          id: 'a1',
          eventId: 'e1',
          eventType: 'LedgerTransactionPosted',
          aggregateId: 'tx-1',
          payload: p1,
          prevHash: GENESIS_HASH,
          entryHash: h1,
          createdAt: new Date().toISOString(),
        },
        {
          sequenceNo: 2n,
          id: 'a2',
          eventId: 'e2',
          eventType: 'LedgerTransactionPosted',
          aggregateId: 'tx-2',
          payload: p2,
          prevHash: h1,
          entryHash: h2,
          createdAt: new Date().toISOString(),
        },
      ];

      expect(verifyHashChain(records).valid).toBe(true);

      // Tamper with payload of record 2
      const tampered: AuditLogRecord[] = [
        records[0]!,
        { ...records[1]!, payload: { tx: 'tx-2', amount: '999999' } },
      ];
      const result = verifyHashChain(tampered);
      expect(result.valid).toBe(false);
      expect(result.brokenAtSequence).toBe('2');
    });
  });
});
