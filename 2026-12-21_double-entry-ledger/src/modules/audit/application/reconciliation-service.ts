import type { AccountsService } from '../../accounts/index.js';
import type { LedgerService } from '../../ledger/index.js';
import type { AuditService } from './audit-service.js';

export interface ReconciliationMismatch {
  readonly accountId: string;
  readonly currency: string;
  readonly ledgerBalanceMinor: string;
  readonly projectedBalanceMinor: string;
}

export interface ReconciliationReport {
  readonly status: 'OK' | 'MISMATCH';
  readonly trialBalanceOk: boolean;
  readonly projectionsMatchLedger: boolean;
  readonly auditHashChainValid: boolean;
  readonly checkedAccounts: number;
  readonly checkedAuditEntries: number;
  readonly mismatches: ReadonlyArray<ReconciliationMismatch>;
  readonly trialBalance: ReadonlyArray<{
    readonly currency: string;
    readonly totalDebitsMinor: string;
    readonly totalCreditsMinor: string;
    readonly isBalanced: boolean;
  }>;
}

/**
 * Full ledger reconciliation across modules via public barrel contracts ONLY
 * (zero cross-schema SQL JOINs).
 */
export class ReconciliationService {
  constructor(
    private readonly ledgerService: LedgerService,
    private readonly accountsService: AccountsService,
    private readonly auditService: AuditService,
  ) {}

  public async runFullReconciliation(): Promise<ReconciliationReport> {
    const [trialBalance, derivedBalances, projectedBalances, chainResult] = await Promise.all([
      this.ledgerService.getTrialBalance(),
      this.ledgerService.getAllDerivedBalances(),
      this.accountsService.getAllProjectedBalances(),
      this.auditService.verifyChain(),
    ]);

    const projectedMap = new Map(projectedBalances.map((p) => [p.accountId, p]));
    const mismatches: ReconciliationMismatch[] = [];

    for (const derived of derivedBalances) {
      const projected = projectedMap.get(derived.accountId);
      const projectedMinor = projected ? projected.balanceMinor : 0n;
      if (!projected || projectedMinor !== derived.balanceMinor) {
        mismatches.push({
          accountId: derived.accountId,
          currency: derived.currency,
          ledgerBalanceMinor: derived.balanceMinor.toString(),
          projectedBalanceMinor: projected ? projectedMinor.toString() : 'MISSING',
        });
      }
    }

    const trialBalanceOk = trialBalance.every((t) => t.isBalanced);
    const projectionsMatchLedger = mismatches.length === 0;
    const status =
      trialBalanceOk && projectionsMatchLedger && chainResult.valid ? 'OK' : 'MISMATCH';

    return {
      status,
      trialBalanceOk,
      projectionsMatchLedger,
      auditHashChainValid: chainResult.valid,
      checkedAccounts: derivedBalances.length,
      checkedAuditEntries: chainResult.checkedCount,
      mismatches,
      trialBalance: trialBalance.map((t) => ({
        currency: t.currency,
        totalDebitsMinor: t.totalDebitsMinor.toString(),
        totalCreditsMinor: t.totalCreditsMinor.toString(),
        isBalanced: t.isBalanced,
      })),
    };
  }
}
