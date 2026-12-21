import { ValidationError } from '../../../shared/errors/index.js';
import type { Currency } from '../../../shared/types/index.js';

export const FX_RATE_SCALE = 8;
export const FX_SCALE_FACTOR = 100_000_000n;

export type FxQuoteStatus = 'ACTIVE' | 'CONSUMED' | 'EXPIRED';

export interface ExchangeRateEntity {
  readonly baseCurrency: Currency;
  readonly quoteCurrency: Currency;
  readonly rateScaled: bigint;
  readonly rateScale: number;
  readonly updatedAt: string;
}

export interface FxQuoteEntity {
  readonly id: string;
  readonly baseCurrency: Currency;
  readonly quoteCurrency: Currency;
  readonly rateScaled: bigint;
  readonly rateScale: number;
  readonly sourceAmountMinor: bigint;
  readonly targetAmountMinor: bigint;
  readonly status: FxQuoteStatus;
  readonly expiresAt: string;
  readonly createdAt: string;
}

/**
 * Law 4: Deterministic half-even (banker's) rounding using pure BigInt arithmetic.
 * Zero floating-point operations.
 */
export function convertMinorUnitsHalfEven(
  sourceAmountMinor: bigint,
  rateScaled: bigint,
  scaleFactor: bigint = FX_SCALE_FACTOR,
): bigint {
  if (sourceAmountMinor <= 0n) {
    throw new ValidationError('sourceAmountMinor must be strictly positive');
  }
  if (rateScaled <= 0n) {
    throw new ValidationError('rateScaled must be strictly positive');
  }
  if (scaleFactor <= 0n) {
    throw new ValidationError('scaleFactor must be strictly positive');
  }

  const numerator = sourceAmountMinor * rateScaled;
  const quotient = numerator / scaleFactor;
  const remainder = numerator % scaleFactor;
  const twiceRemainder = remainder * 2n;

  if (twiceRemainder < scaleFactor) {
    return quotient;
  }
  if (twiceRemainder > scaleFactor) {
    return quotient + 1n;
  }
  // Exact halfway tie: round to nearest even integer
  return quotient % 2n === 0n ? quotient : quotient + 1n;
}

/**
 * Formats a scaled integer rate (scale=8) into a human-readable decimal string without floats.
 */
export function formatScaledRate(rateScaled: bigint, scale: number = FX_RATE_SCALE): string {
  const factor = 10n ** BigInt(scale);
  const whole = rateScaled / factor;
  const frac = (rateScaled % factor).toString().padStart(scale, '0');
  return `${whole.toString()}.${frac}`;
}
