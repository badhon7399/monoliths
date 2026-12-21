import type { FastifyError, FastifyReply, FastifyRequest } from 'fastify';
import { ZodError } from 'zod';

export interface ProblemDetails {
  type: string;
  title: string;
  status: number;
  detail: string;
  instance?: string;
  correlation_id?: string;
  errors?: ReadonlyArray<{ path: string; message: string }>;
}

export class AppError extends Error {
  public readonly statusCode: number;
  public readonly typeUri: string;
  public readonly title: string;

  constructor(params: {
    statusCode: number;
    typeUri: string;
    title: string;
    detail: string;
  }) {
    super(params.detail);
    this.name = 'AppError';
    this.statusCode = params.statusCode;
    this.typeUri = params.typeUri;
    this.title = params.title;
  }

  public toProblemDetails(instance?: string, correlationId?: string): ProblemDetails {
    return {
      type: this.typeUri,
      title: this.title,
      status: this.statusCode,
      detail: this.message,
      ...(instance !== undefined ? { instance } : {}),
      ...(correlationId !== undefined ? { correlation_id: correlationId } : {}),
    };
  }
}

export class ValidationError extends AppError {
  constructor(detail: string) {
    super({
      statusCode: 400,
      typeUri: 'https://ledger.example.com/errors/validation-error',
      title: 'Bad Request',
      detail,
    });
  }
}

export class NotFoundError extends AppError {
  constructor(detail: string) {
    super({
      statusCode: 404,
      typeUri: 'https://ledger.example.com/errors/not-found',
      title: 'Resource Not Found',
      detail,
    });
  }
}

export class ConflictError extends AppError {
  constructor(detail: string) {
    super({
      statusCode: 409,
      typeUri: 'https://ledger.example.com/errors/conflict',
      title: 'Conflict',
      detail,
    });
  }
}

export class UnprocessableEntityError extends AppError {
  constructor(detail: string) {
    super({
      statusCode: 422,
      typeUri: 'https://ledger.example.com/errors/unprocessable-entity',
      title: 'Unprocessable Entity',
      detail,
    });
  }
}

export class InsufficientFundsError extends AppError {
  constructor(accountId: string, currency: string) {
    super({
      statusCode: 422,
      typeUri: 'https://ledger.example.com/errors/insufficient-funds',
      title: 'Insufficient Funds',
      detail: `Account ${accountId} has insufficient ${currency} funds for this operation`,
    });
  }
}

export class LedgerInvariantError extends AppError {
  constructor(detail: string) {
    super({
      statusCode: 422,
      typeUri: 'https://ledger.example.com/errors/ledger-invariant',
      title: 'Ledger Invariant Violation',
      detail,
    });
  }
}

export function fastifyErrorHandler(
  error: FastifyError | Error,
  request: FastifyRequest,
  reply: FastifyReply,
): void {
  const correlationId = String(request.id);

  if (error instanceof AppError) {
    const problem = error.toProblemDetails(request.url, correlationId);
    void reply
      .status(error.statusCode)
      .header('content-type', 'application/problem+json')
      .send(problem);
    return;
  }

  if (error instanceof ZodError) {
    const problem: ProblemDetails = {
      type: 'https://ledger.example.com/errors/validation-error',
      title: 'Validation Error',
      status: 400,
      detail: 'Request validation failed',
      instance: request.url,
      correlation_id: correlationId,
      errors: error.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
      })),
    };
    void reply
      .status(400)
      .header('content-type', 'application/problem+json')
      .send(problem);
    return;
  }

  const statusCode =
    'statusCode' in error && typeof error.statusCode === 'number'
      ? error.statusCode
      : 500;

  if (statusCode >= 500) {
    request.log.error({ err: error, correlation_id: correlationId }, 'Unhandled server error');
  }

  const problem: ProblemDetails = {
    type: 'https://ledger.example.com/errors/internal-error',
    title: statusCode >= 500 ? 'Internal Server Error' : 'Request Error',
    status: statusCode,
    detail: statusCode >= 500 ? 'An unexpected error occurred' : error.message,
    instance: request.url,
    correlation_id: correlationId,
  };

  void reply
    .status(statusCode)
    .header('content-type', 'application/problem+json')
    .send(problem);
}
