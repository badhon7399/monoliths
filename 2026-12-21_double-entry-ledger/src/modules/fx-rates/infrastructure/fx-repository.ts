import type { DbPool } from '../../../shared/db/index.js';
import type { RedisClient } from '../../../shared/redis/index.js';
import type { Currency } from '../../../shared/types/index.js';
import type { ExchangeRateEntity, FxQuoteEntity, FxQuoteStatus } from '../domain/fx-math.js';

const QUOTE_CACHE_PREFIX = 'fx:quote:';

interface CachedQuoteJson {
  id: string;
  baseCurrency: Currency;
  quoteCurrency: Currency;
  rateScaled: string;
  rateScale: number;
  sourceAmountMinor: string;
  targetAmountMinor: string;
  status: FxQuoteStatus;
  expiresAt: string;
  createdAt: string;
}

export class FxRepository {
  constructor(
    private readonly pool: DbPool,
    private readonly redis: RedisClient,
  ) {}

  public async listExchangeRates(): Promise<ExchangeRateEntity[]> {
    const res = await this.pool.query<{
      base_currency: Currency;
      quote_currency: Currency;
      rate_scaled: string;
      rate_scale: number;
      updated_at: Date;
    }>(
      `SELECT base_currency, quote_currency, rate_scaled::text, rate_scale, updated_at
       FROM fx_rates.exchange_rates
       ORDER BY base_currency ASC, quote_currency ASC`,
    );

    return res.rows.map((r) => ({
      baseCurrency: r.base_currency,
      quoteCurrency: r.quote_currency,
      rateScaled: BigInt(r.rate_scaled),
      rateScale: r.rate_scale,
      updatedAt: r.updated_at.toISOString(),
    }));
  }

  public async getExchangeRate(
    baseCurrency: Currency,
    quoteCurrency: Currency,
  ): Promise<ExchangeRateEntity | null> {
    const res = await this.pool.query<{
      base_currency: Currency;
      quote_currency: Currency;
      rate_scaled: string;
      rate_scale: number;
      updated_at: Date;
    }>(
      `SELECT base_currency, quote_currency, rate_scaled::text, rate_scale, updated_at
       FROM fx_rates.exchange_rates
       WHERE base_currency = $1 AND quote_currency = $2`,
      [baseCurrency, quoteCurrency],
    );

    const row = res.rows[0];
    if (!row) {
      return null;
    }

    return {
      baseCurrency: row.base_currency,
      quoteCurrency: row.quote_currency,
      rateScaled: BigInt(row.rate_scaled),
      rateScale: row.rate_scale,
      updatedAt: row.updated_at.toISOString(),
    };
  }

  public async insertQuote(quote: Omit<FxQuoteEntity, 'createdAt'>, ttlSeconds: number): Promise<FxQuoteEntity> {
    const res = await this.pool.query<{ created_at: Date }>(
      `INSERT INTO fx_rates.fx_quotes (
         id, base_currency, quote_currency, rate_scaled, rate_scale,
         source_amount_minor, target_amount_minor, status, expires_at
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING created_at`,
      [
        quote.id,
        quote.baseCurrency,
        quote.quoteCurrency,
        quote.rateScaled.toString(),
        quote.rateScale,
        quote.sourceAmountMinor.toString(),
        quote.targetAmountMinor.toString(),
        quote.status,
        quote.expiresAt,
      ],
    );

    const created: FxQuoteEntity = {
      ...quote,
      createdAt: res.rows[0]!.created_at.toISOString(),
    };

    const cached: CachedQuoteJson = {
      id: created.id,
      baseCurrency: created.baseCurrency,
      quoteCurrency: created.quoteCurrency,
      rateScaled: created.rateScaled.toString(),
      rateScale: created.rateScale,
      sourceAmountMinor: created.sourceAmountMinor.toString(),
      targetAmountMinor: created.targetAmountMinor.toString(),
      status: created.status,
      expiresAt: created.expiresAt,
      createdAt: created.createdAt,
    };

    await this.redis.set(
      `${QUOTE_CACHE_PREFIX}${created.id}`,
      JSON.stringify(cached),
      'EX',
      ttlSeconds,
    );

    return created;
  }

  public async getQuoteById(quoteId: string): Promise<FxQuoteEntity | null> {
    const cachedRaw = await this.redis.get(`${QUOTE_CACHE_PREFIX}${quoteId}`);
    if (cachedRaw) {
      const parsed = JSON.parse(cachedRaw) as CachedQuoteJson;
      return {
        id: parsed.id,
        baseCurrency: parsed.baseCurrency,
        quoteCurrency: parsed.quoteCurrency,
        rateScaled: BigInt(parsed.rateScaled),
        rateScale: parsed.rateScale,
        sourceAmountMinor: BigInt(parsed.sourceAmountMinor),
        targetAmountMinor: BigInt(parsed.targetAmountMinor),
        status: parsed.status,
        expiresAt: parsed.expiresAt,
        createdAt: parsed.createdAt,
      };
    }

    const res = await this.pool.query<{
      id: string;
      base_currency: Currency;
      quote_currency: Currency;
      rate_scaled: string;
      rate_scale: number;
      source_amount_minor: string;
      target_amount_minor: string;
      status: FxQuoteStatus;
      expires_at: Date;
      created_at: Date;
    }>(
      `SELECT id, base_currency, quote_currency, rate_scaled::text, rate_scale,
              source_amount_minor::text, target_amount_minor::text, status, expires_at, created_at
       FROM fx_rates.fx_quotes
       WHERE id = $1`,
      [quoteId],
    );

    const row = res.rows[0];
    if (!row) {
      return null;
    }

    return {
      id: row.id,
      baseCurrency: row.base_currency,
      quoteCurrency: row.quote_currency,
      rateScaled: BigInt(row.rate_scaled),
      rateScale: row.rate_scale,
      sourceAmountMinor: BigInt(row.source_amount_minor),
      targetAmountMinor: BigInt(row.target_amount_minor),
      status: row.status,
      expiresAt: row.expires_at.toISOString(),
      createdAt: row.created_at.toISOString(),
    };
  }

  /**
   * Atomically transitions an ACTIVE, non-expired quote to CONSUMED.
   */
  public async consumeQuoteAtomically(quoteId: string): Promise<FxQuoteEntity | null> {
    const res = await this.pool.query<{
      id: string;
      base_currency: Currency;
      quote_currency: Currency;
      rate_scaled: string;
      rate_scale: number;
      source_amount_minor: string;
      target_amount_minor: string;
      status: FxQuoteStatus;
      expires_at: Date;
      created_at: Date;
    }>(
      `UPDATE fx_rates.fx_quotes
       SET status = 'CONSUMED'
       WHERE id = $1
         AND status = 'ACTIVE'
         AND expires_at > NOW()
       RETURNING id, base_currency, quote_currency, rate_scaled::text, rate_scale,
                 source_amount_minor::text, target_amount_minor::text, status, expires_at, created_at`,
      [quoteId],
    );

    const row = res.rows[0];
    if (!row) {
      return null;
    }

    await this.redis.del(`${QUOTE_CACHE_PREFIX}${quoteId}`);

    return {
      id: row.id,
      baseCurrency: row.base_currency,
      quoteCurrency: row.quote_currency,
      rateScaled: BigInt(row.rate_scaled),
      rateScale: row.rate_scale,
      sourceAmountMinor: BigInt(row.source_amount_minor),
      targetAmountMinor: BigInt(row.target_amount_minor),
      status: row.status,
      expiresAt: row.expires_at.toISOString(),
      createdAt: row.created_at.toISOString(),
    };
  }
}
