export type BackupAssuranceRow = Record<string, unknown>;
export type BackupAssuranceSummary = {
  provider: {
    latestStatus: string; currentAccepted: boolean; latestRevision: unknown; validUntil: string | null;
    scenarioCount: number; passingScenarios: number; failedScenarios: number; notRunScenarios: number;
  };
  writer: {
    latestStatus: string; currentAccepted: boolean; latestRevision: unknown; entryCount: number; manifestDigest: string;
  };
  copyClasses: {
    total: number; accepted: number; pending: number; rejected: number; expected: number;
    missing: string[]; rows: BackupAssuranceRow[]; expectedCodes: string[];
  };
  externalCopies: {
    total: number; accepted: number; pending: number; rejected: number; expected: number;
    missing: string[]; rows: BackupAssuranceRow[]; expectedKinds: string[];
  };
};
export function backupAssuranceCategories(): string[];
export function backupAssuranceCopyClasses(): string[];
export function backupAssuranceExternalStoreKinds(): string[];
export function backupAssuranceProviderScenarios(): string[];
export function normalizeBackupAssuranceRecord(value: unknown, preferredKeys?: string | string[]): BackupAssuranceRow | null;
export function normalizeBackupAssuranceRows(value: unknown, preferredKeys?: string | string[]): BackupAssuranceRow[];
export function summarizeBackupAssuranceCategory(input?: Record<string, unknown>): BackupAssuranceSummary;
export function backupAssuranceRecordKey(row: BackupAssuranceRow, keys?: string[]): string;
