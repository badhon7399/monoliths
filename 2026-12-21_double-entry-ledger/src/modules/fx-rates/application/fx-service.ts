import { randomUUID } from 'node:crypto';
import type { DbPool } from '../../../shared/db/index.js';
import {
  ConflictError,
  NotFoundError,
  UnprocessableEntityError,
  ValidationError,
} from '../../../shared/errors/index.js';
import type { RedisClient } from '../../../shared/redis/index.js';
import type { Currency } from '../../../shared/types/index.js';
import {
  convertMinorUnitsHalfEven,
  FX_RATE_SCALE,
  type ExchangeRateEntity,
  type FxQuoteEntity,
} from '../domain/fx-math.js';
import { FxRepository } from '../infrastructure/fx-repository.js';

export class FxRatesService {
  private readonly repo: FxRepository;

  constructor(
    pool: DbPool,
    redis: RedisClient,
    private readonly quoteTtlSeconds: number = 60,
  ) {
    this.repo = new FxRepository(pool, redis);
  }

  public async listRates(): Promise<ExchangeRateEntity[]> {
    return this.repo.listExchangeRates();
  }

  public async createQuote(params: {
    baseCurrency: Currency;
    quoteCurrency: Currency;
    sourceAmountMinor: bigint;
  }): Promise<FxQuoteEntity> {
    if (params.baseCurrency === params.quoteCurrency) {
      throw new ValidationError('base_currency and quote_currency must differ for FX quotes');
    }

    const rate = await this.repo.getExchangeRate(params.baseCurrency, params.quoteCurrency);
    if (!rate) {
      throw new NotFoundError(
        `Exchange rate not found for ${params.baseCurrency}/${params.quoteCurrency}`,
      );
    }

    const targetAmountMinor = convertMinorUnitsHalfEven(
      params.sourceAmountMinor,
      rate.rateScaled,
    );

    if (targetAmountMinor <= 0n) {
      throw new UnprocessableEntityError(
        'Converted target amount rounds to 0 minor units; increase source_amount_minor',
      );
    }

    const expiresAt = new Date(Date.now() + this.quoteTtlSeconds * 1000).toISOString();

    return this.repo.insertQuote(
      {
        id: randomUUID(),
        baseCurrency: params.baseCurrency,
        quoteCurrency: params.quoteCurrency,
        rateScaled: rate.rateScaled,
        rateScale: FX_RATE_SCALE,
        sourceAmountMinor: params.sourceAmountMinor,
        targetAmountMinor,
        status: 'ACTIVE',
        expiresAt,
      },
      this.quoteTtlSeconds,
    );
  }

  public async consumeQuote(quoteId: string): Promise<FxQuoteEntity> {
    const consumed = await this.repo.consumeQuoteAtomically(quoteId);
    if (consumed) {
      return consumed;
    }

    const existing = await this.repo.getQuoteById(quoteId);
    if (!existing) {
      throw new NotFoundError(`FX quote ${quoteId} not found`);
    }
    if (existing.status === 'CONSUMED') {
      throw new ConflictError(`FX quote ${quoteId} has already been consumed`);
    }
    throw new UnprocessableEntityError(`FX quote ${quoteId} has expired`);
  }
}
