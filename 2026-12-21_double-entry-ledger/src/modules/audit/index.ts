export {
  computeAuditEntryHash,
  GENESIS_HASH,
  verifyHashChain,
  type AuditLogRecord,
  type HashChainVerificationResult,
} from './domain/hash-chain.js';
export { AuditService } from './application/audit-service.js';
export {
  ReconciliationService,
  type ReconciliationMismatch,
  type ReconciliationReport,
} from './application/reconciliation-service.js';
export { registerAuditRoutes } from './api/routes.js';
