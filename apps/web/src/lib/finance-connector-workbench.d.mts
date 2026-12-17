export type FinanceConnectorDomain = "GL" | "AP" | "AR" | "BANK_RECONCILIATION" | "TAX_EINVOICE" | "CUSTOM";
export type FinanceInboundMode = "FILE_IMPORT" | "ERP_IMPORT" | "SFTP_IMPORT";
export type FinanceConnectorStatus = "PENDING_APPROVAL" | "ACTIVE" | "PAUSED" | "REJECTED";
export interface FinanceConnector {
  id: string;
  connector_code: string;
  display_name: string;
  source_system: string;
  domain: FinanceConnectorDomain;
  integration_mode: FinanceInboundMode | string;
  status: FinanceConnectorStatus | string;
  row_version: number;
  created_by_user_id?: string | null;
  endpoint_url?: string | null;
  configuration?: Record<string, unknown>;
  has_secret_reference?: boolean;
  is_reporting_source?: boolean;
  reviewed_at?: string | null;
  decision_reason?: string | null;
  last_run_at?: string | null;
  last_source_occurred_at?: string | null;
  last_run_status?: string | null;
  last_run_mismatch_count?: number | null;
}
export interface FinanceFileValidationIssue {
  row?: number | null;
  field: string;
  code: string;
  message: string;
}
export interface FinanceFileValidationReport {
  id: string;
  status: "VALID" | "INVALID" | string;
  external_batch_ref: string;
  source_file_name?: string | null;
  source_format?: string | null;
  row_count: number;
  valid_row_count: number;
  invalid_row_count: number;
  created_at?: string | null;
  validation_report?: { errors?: FinanceFileValidationIssue[]; truncated?: boolean; checks?: string[] };
}
export interface FinanceFileImportReceipt {
  id: string;
  external_batch_ref: string;
  source_file_name?: string | null;
  source_format?: string | null;
  status: string;
  received_count: number;
  accepted_count: number;
  mismatch_count: number;
  completed_at?: string | null;
}
export interface FinanceReconciliation {
  id: string;
  fact_type: string;
  expected_source_type: string;
  expected_source_ref: string;
  source_quantity: string;
  expected_quantity: string;
  quantity_delta: string;
  quantity_tolerance: string;
  source_rate: string;
  expected_rate: string;
  rate_delta: string;
  rate_tolerance: string;
  uom_code: string;
  match_status: string;
  review_status: string;
  review_reason?: string | null;
  created_at?: string | null;
}
export function normalizeFinanceConnectorRows(value: unknown): FinanceConnector[];
export function normalizeFinanceReconciliationRows(value: unknown): FinanceReconciliation[];
export function buildFinanceConnectorListQuery(filters?: Record<string, unknown>): string;
export function buildFinanceConnectorPayload(input?: Record<string, unknown>): Record<string, unknown>;
export function buildFinanceConnectorActionPayload(input?: Record<string, unknown>): Record<string, unknown>;
export function buildFinanceFileValidationPayload(input?: Record<string, unknown>): Record<string, unknown>;
export function buildFinanceFileImportCommitPayload(input?: Record<string, unknown>): Record<string, unknown>;
export function buildFinanceReconciliationReviewPayload(input?: Record<string, unknown>): Record<string, unknown>;
export function filterFinanceConnectors<T extends FinanceConnector>(rows: T[], filters?: Record<string, unknown>): T[];
export function summarizeFinanceConnectors(rows?: FinanceConnector[]): {
  total: number; pending: number; active: number; paused: number; rejected: number; reportingSources: number;
};
export function canReviewFinanceConnector(connector: FinanceConnector | null | undefined, currentUserId: string): boolean;
