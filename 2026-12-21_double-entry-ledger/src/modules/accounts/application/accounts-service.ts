import { randomUUID } from 'node:crypto';
import type { DbPool } from '../../../shared/db/index.js';
import { NotFoundError } from '../../../shared/errors/index.js';
import type { AccountType, Currency } from '../../../shared/types/index.js';
import type { LedgerService } from '../../ledger/index.js';
import type { AccountEntity, BalanceProjection, StatementEntry } from '../domain/account.js';
import { AccountsRepository } from '../infrastructure/accounts-repository.js';

export interface CreateAccountInput {
  readonly ownerId: string;
  readonly name: string;
  readonly currency: Currency;
  readonly accountType?: AccountType;
}

export class AccountsService {
  private readonly repo: AccountsRepository;

  constructor(
    pool: DbPool,
    private readonly ledgerService: LedgerService,
  ) {
    this.repo = new AccountsRepository(pool);
  }

  public async createWallet(input: CreateAccountInput): Promise<AccountEntity> {
    const id = randomUUID();
    const accountType: AccountType = input.accountType ?? 'LIABILITY';
    const allowNegative = false;

    const account = await this.repo.createAccountWithProjection({
      id,
      ownerId: input.ownerId,
      name: input.name,
      accountType,
      currency: input.currency,
      isSystem: false,
      allowNegative,
    });

    // Register deterministic lock row in ledger module via its public contract
    await this.ledgerService.registerAccount({
      accountId: account.id,
      currency: account.currency,
      accountType: account.accountType,
      allowNegative: account.allowNegative,
    });

    return account;
  }

  public async getAccount(accountId: string): Promise<AccountEntity> {
    const account = await this.repo.getAccountById(accountId);
    if (!account) {
      throw new NotFoundError(`Account ${accountId} not found`);
    }
    return account;
  }

  public async getProjectedBalance(accountId: string): Promise<BalanceProjection> {
    const projection = await this.repo.getProjectedBalance(accountId);
    if (!projection) {
      throw new NotFoundError(`Balance projection for account ${accountId} not found`);
    }
    return projection;
  }

  public async getAllProjectedBalances(): Promise<BalanceProjection[]> {
    return this.repo.getAllProjectedBalances();
  }

  public async getStatement(
    accountId: string,
    limit: number,
    offset: number,
  ): Promise<StatementEntry[]> {
    // Ensure account exists
    await this.getAccount(accountId);
    return this.repo.getStatement(accountId, limit, offset);
  }
}
