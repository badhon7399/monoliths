import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  parsePositiveMinorUnits,
  SUPPORTED_CURRENCIES,
} from '../../../shared/types/index.js';
import type { FxRatesService } from '../application/fx-service.js';
import { formatScaledRate } from '../domain/fx-math.js';

const createQuoteBodySchema = z.object({
  base_currency: z.enum(SUPPORTED_CURRENCIES),
  quote_currency: z.enum(SUPPORTED_CURRENCIES),
  source_amount_minor: z.union([z.string(), z.number()]),
});

export function registerFxRoutes(app: FastifyInstance, fxService: FxRatesService): void {
  app.get(
    '/v1/fx/rates',
    {
      schema: {
        tags: ['FX Rates'],
        summary: 'List all supported FX exchange rates (scaled integer precision 1e8)',
      },
    },
    async (_request, reply) => {
      const rates = await fxService.listRates();
      return reply.status(200).send({
        rates: rates.map((r) => ({
          base_currency: r.baseCurrency,
          quote_currency: r.quoteCurrency,
          rate_scaled: r.rateScaled.toString(),
          rate_scale: r.rateScale,
          rate_display: formatScaledRate(r.rateScaled, r.rateScale),
          updated_at: r.updatedAt,
        })),
      });
    },
  );

  app.post(
    '/v1/fx/quotes',
    {
      schema: {
        tags: ['FX Rates'],
        summary: 'Create a locked FX quote with 60s TTL and deterministic half-even conversion',
        body: {
          type: 'object',
          required: ['base_currency', 'quote_currency', 'source_amount_minor'],
          properties: {
            base_currency: { type: 'string', enum: [...SUPPORTED_CURRENCIES] },
            quote_currency: { type: 'string', enum: [...SUPPORTED_CURRENCIES] },
            source_amount_minor: { type: 'string' },
          },
        },
      },
    },
    async (request, reply) => {
      const parsed = createQuoteBodySchema.parse(request.body);
      const sourceAmountMinor = parsePositiveMinorUnits(
        parsed.source_amount_minor,
        'source_amount_minor',
      );

      const quote = await fxService.createQuote({
        baseCurrency: parsed.base_currency,
        quoteCurrency: parsed.quote_currency,
        sourceAmountMinor,
      });

      return reply.status(201).send({
        id: quote.id,
        base_currency: quote.baseCurrency,
        quote_currency: quote.quoteCurrency,
        rate_scaled: quote.rateScaled.toString(),
        rate_scale: quote.rateScale,
        rate_display: formatScaledRate(quote.rateScaled, quote.rateScale),
        source_amount_minor: quote.sourceAmountMinor.toString(),
        target_amount_minor: quote.targetAmountMinor.toString(),
        status: quote.status,
        expires_at: quote.expiresAt,
        created_at: quote.createdAt,
      });
    },
  );
}
