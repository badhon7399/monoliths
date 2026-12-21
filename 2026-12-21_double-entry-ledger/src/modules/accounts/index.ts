export type {
  AccountEntity,
  AccountStatus,
  BalanceProjection,
  StatementEntry,
} from './domain/account.js';
export { AccountsService, type CreateAccountInput } from './application/accounts-service.js';
export { AccountsProjectionHandler } from './application/projection-handler.js';
export { registerAccountsRoutes } from './api/routes.js';
