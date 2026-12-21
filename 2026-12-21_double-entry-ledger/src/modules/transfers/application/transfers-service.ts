import { randomUUID } from 'node:crypto';
import {
  UnprocessableEntityError,
  ValidationError,
} from '../../../shared/errors/index.js';
import { SYSTEM_ACCOUNTS, type Currency } from '../../../shared/types/index.js';
import type { AccountsService } from '../../accounts/index.js';
import type { FxRatesService } from '../../fx-rates/index.js';
import type { JournalEntryInput, LedgerService } from '../../ledger/index.js';
import type { TransferEntity } from '../domain/transfer.js';
import type { TransfersRepository } from '../infrastructure/transfers-repository.js';

export class TransfersService {
  constructor(
    private readonly repo: TransfersRepository,
    private readonly accountsService: AccountsService,
    private readonly ledgerService: LedgerService,
    private readonly fxRatesService: FxRatesService,
  ) {}

  public async fundWallet(params: {
    accountId: string;
    amountMinor: bigint;
    currency: Currency;
    description: string;
    idempotencyKey: string;
  }): Promise<TransferEntity> {
    const account = await this.accountsService.getAccount(params.accountId);
    if (account.status !== 'ACTIVE') {
      throw new UnprocessableEntityError(`Account ${account.id} is not ACTIVE`);
    }
    if (account.currency !== params.currency) {
      throw new ValidationError(
        `Currency mismatch: account ${account.id} is ${account.currency}, requested ${params.currency}`,
      );
    }

    const transferId = randomUUID();
    const treasuryAccountId = SYSTEM_ACCOUNTS[params.currency].treasury;

    await this.repo.insertPendingTransfer({
      id: transferId,
      type: 'FUND',
      sourceAccountId: treasuryAccountId,
      destinationAccountId: account.id,
      sourceCurrency: params.currency,
      sourceAmountMinor: params.amountMinor,
      targetCurrency: params.currency,
      targetAmountMinor: params.amountMinor,
      feeMinor: 0n,
      fxQuoteId: null,
      idempotencyKey: params.idempotencyKey,
    });

    try {
      const tx = await this.ledgerService.postJournalTransaction({
        referenceId: transferId,
        description: params.description,
        metadata: { transfer_type: 'FUND', idempotency_key: params.idempotencyKey },
        entries: [
          {
            accountId: treasuryAccountId,
            currency: params.currency,
            direction: 'DEBIT',
            amountMinor: params.amountMinor,
          },
          {
            accountId: account.id,
            currency: params.currency,
            direction: 'CREDIT',
            amountMinor: params.amountMinor,
          },
        ],
      });

      return this.repo.markTransferCompleted(transferId, tx.id);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unknown error';
      await this.repo.markTransferFailed(transferId, msg);
      throw err;
    }
  }

  public async withdrawWallet(params: {
    accountId: string;
    amountMinor: bigint;
    currency: Currency;
    description: string;
    idempotencyKey: string;
  }): Promise<TransferEntity> {
    const account = await this.accountsService.getAccount(params.accountId);
    if (account.status !== 'ACTIVE') {
      throw new UnprocessableEntityError(`Account ${account.id} is not ACTIVE`);
    }
    if (account.currency !== params.currency) {
      throw new ValidationError(
        `Currency mismatch: account ${account.id} is ${account.currency}, requested ${params.currency}`,
      );
    }

    const transferId = randomUUID();
    const treasuryAccountId = SYSTEM_ACCOUNTS[params.currency].treasury;

    await this.repo.insertPendingTransfer({
      id: transferId,
      type: 'WITHDRAW',
      sourceAccountId: account.id,
      destinationAccountId: treasuryAccountId,
      sourceCurrency: params.currency,
      sourceAmountMinor: params.amountMinor,
      targetCurrency: params.currency,
      targetAmountMinor: params.amountMinor,
      feeMinor: 0n,
      fxQuoteId: null,
      idempotencyKey: params.idempotencyKey,
    });

    try {
      const tx = await this.ledgerService.postJournalTransaction({
        referenceId: transferId,
        description: params.description,
        metadata: { transfer_type: 'WITHDRAW', idempotency_key: params.idempotencyKey },
        entries: [
          {
            accountId: account.id,
            currency: params.currency,
            direction: 'DEBIT',
            amountMinor: params.amountMinor,
          },
          {
            accountId: treasuryAccountId,
            currency: params.currency,
            direction: 'CREDIT',
            amountMinor: params.amountMinor,
          },
        ],
      });

      return this.repo.markTransferCompleted(transferId, tx.id);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unknown error';
      await this.repo.markTransferFailed(transferId, msg);
      throw err;
    }
  }

  public async transferP2P(params: {
    sourceAccountId: string;
    destinationAccountId: string;
    amountMinor: bigint;
    feeMinor: bigint;
    currency: Currency;
    description: string;
    idempotencyKey: string;
  }): Promise<TransferEntity> {
    if (params.sourceAccountId === params.destinationAccountId) {
      throw new ValidationError('source_account_id and destination_account_id must be different');
    }

    const [source, destination] = await Promise.all([
      this.accountsService.getAccount(params.sourceAccountId),
      this.accountsService.getAccount(params.destinationAccountId),
    ]);

    if (source.status !== 'ACTIVE' || destination.status !== 'ACTIVE') {
      throw new UnprocessableEntityError('Both source and destination accounts must be ACTIVE');
    }
    if (source.currency !== params.currency || destination.currency !== params.currency) {
      throw new ValidationError(
        `Currency mismatch for P2P transfer: expected ${params.currency} for both accounts`,
      );
    }

    const transferId = randomUUID();
    const totalDebit = params.amountMinor + params.feeMinor;

    await this.repo.insertPendingTransfer({
      id: transferId,
      type: 'P2P',
      sourceAccountId: source.id,
      destinationAccountId: destination.id,
      sourceCurrency: params.currency,
      sourceAmountMinor: params.amountMinor,
      targetCurrency: params.currency,
      targetAmountMinor: params.amountMinor,
      feeMinor: params.feeMinor,
      fxQuoteId: null,
      idempotencyKey: params.idempotencyKey,
    });

    const entries: JournalEntryInput[] = [
      {
        accountId: source.id,
        currency: params.currency,
        direction: 'DEBIT',
        amountMinor: totalDebit,
      },
      {
        accountId: destination.id,
        currency: params.currency,
        direction: 'CREDIT',
        amountMinor: params.amountMinor,
      },
    ];

    if (params.feeMinor > 0n) {
      entries.push({
        accountId: SYSTEM_ACCOUNTS[params.currency].feeRevenue,
        currency: params.currency,
        direction: 'CREDIT',
        amountMinor: params.feeMinor,
      });
    }

    try {
      const tx = await this.ledgerService.postJournalTransaction({
        referenceId: transferId,
        description: params.description,
        metadata: { transfer_type: 'P2P', idempotency_key: params.idempotencyKey },
        entries,
      });

      return this.repo.markTransferCompleted(transferId, tx.id);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unknown error';
      await this.repo.markTransferFailed(transferId, msg);
      throw err;
    }
  }

  /**
   * Law 5: Multi-Currency FX Transfer via System Clearing Accounts.
   * One atomic journal transaction with TWO balanced currency legs:
   * - Leg 1 (Source Currency): DEBIT Source User / CREDIT SYSTEM_FX_CLEARING_<SRC>
   * - Leg 2 (Target Currency): DEBIT SYSTEM_FX_CLEARING_<TGT> / CREDIT Destination User
   */
  public async transferFx(params: {
    sourceAccountId: string;
    destinationAccountId: string;
    fxQuoteId: string;
    description: string;
    idempotencyKey: string;
  }): Promise<TransferEntity> {
    if (params.sourceAccountId === params.destinationAccountId) {
      throw new ValidationError('source_account_id and destination_account_id must be different');
    }

    const [source, destination] = await Promise.all([
      this.accountsService.getAccount(params.sourceAccountId),
      this.accountsService.getAccount(params.destinationAccountId),
    ]);

    if (source.status !== 'ACTIVE' || destination.status !== 'ACTIVE') {
      throw new UnprocessableEntityError('Both source and destination accounts must be ACTIVE');
    }

    const quote = await this.fxRatesService.consumeQuote(params.fxQuoteId);

    if (source.currency !== quote.baseCurrency) {
      throw new ValidationError(
        `Source account currency (${source.currency}) does not match quote base_currency (${quote.baseCurrency})`,
      );
    }
    if (destination.currency !== quote.quoteCurrency) {
      throw new ValidationError(
        `Destination account currency (${destination.currency}) does not match quote quote_currency (${quote.quoteCurrency})`,
      );
    }

    const transferId = randomUUID();
    const sourceClearingId = SYSTEM_ACCOUNTS[quote.baseCurrency].fxClearing;
    const targetClearingId = SYSTEM_ACCOUNTS[quote.quoteCurrency].fxClearing;

    await this.repo.insertPendingTransfer({
      id: transferId,
      type: 'FX',
      sourceAccountId: source.id,
      destinationAccountId: destination.id,
      sourceCurrency: quote.baseCurrency,
      sourceAmountMinor: quote.sourceAmountMinor,
      targetCurrency: quote.quoteCurrency,
      targetAmountMinor: quote.targetAmountMinor,
      feeMinor: 0n,
      fxQuoteId: quote.id,
      idempotencyKey: params.idempotencyKey,
    });

    try {
      const tx = await this.ledgerService.postJournalTransaction({
        referenceId: transferId,
        description: params.description,
        fxQuoteId: quote.id,
        metadata: {
          transfer_type: 'FX',
          fx_quote_id: quote.id,
          rate_scaled: quote.rateScaled.toString(),
          idempotency_key: params.idempotencyKey,
        },
        entries: [
          // Leg 1: Source Currency
          {
            accountId: source.id,
            currency: quote.baseCurrency,
            direction: 'DEBIT',
            amountMinor: quote.sourceAmountMinor,
          },
          {
            accountId: sourceClearingId,
            currency: quote.baseCurrency,
            direction: 'CREDIT',
            amountMinor: quote.sourceAmountMinor,
          },
          // Leg 2: Target Currency
          {
            accountId: targetClearingId,
            currency: quote.quoteCurrency,
            direction: 'DEBIT',
            amountMinor: quote.targetAmountMinor,
          },
          {
            accountId: destination.id,
            currency: quote.quoteCurrency,
            direction: 'CREDIT',
            amountMinor: quote.targetAmountMinor,
          },
        ],
      });

      return this.repo.markTransferCompleted(transferId, tx.id);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unknown error';
      await this.repo.markTransferFailed(transferId, msg);
      throw err;
    }
  }
}
