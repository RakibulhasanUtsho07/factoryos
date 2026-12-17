export type FinanceExportDomain = "GL" | "AP" | "AR" | "BANK_RECONCILIATION" | "TAX_EINVOICE";
export type FinanceExportMode = "FILE_EXPORT" | "ERP_EXPORT" | "SFTP_EXPORT";
export type FinanceExportStatus = "PENDING_APPROVAL" | "ACTIVE" | "PAUSED" | "REJECTED";
export type FinanceExportFactType =
  | "GL_BALANCE" | "AR_OPEN" | "AP_OPEN" | "BANK_BALANCE" | "INVENTORY_VALUE"
  | "OPEN_PO_COMMITMENT" | "LC_EXPOSURE" | "SHIPMENT_MILESTONE" | "TAX_LIABILITY"
  | "ACTUAL_REVENUE" | "ACTUAL_COST" | "ACTUAL_CONTRIBUTION_COST"
  | "FORECAST_REVENUE" | "FORECAST_COST" | "FORECAST_CONTRIBUTION_COST";
export interface FinanceExportConnector {
  id: string;
  connector_code: string;
  display_name: string;
  source_system: string;
  domain: FinanceExportDomain;
  integration_mode: FinanceExportMode;
  status: FinanceExportStatus;
  row_version: number;
  created_by_user_id?: string | null;
  endpoint_url?: string | null;
  has_secret_reference?: boolean;
  is_reporting_source?: boolean;
  last_run_at?: string | null;
}
export interface FinanceExportReceipt {
  id: string;
  connector_id: string;
  format: "CSV" | "JSON";
  file_name: string;
  payload_sha256: string;
  payload_bytes: number;
  record_count: number;
  status: string;
  remote_reference?: string | null;
  created_at?: string | null;
  actor_user_id?: string | null;
  request_id?: string | null;
  trace_id?: string | null;
  replayed?: boolean;
  content_base64?: string;
  receipt_type?: string;
  immutable?: boolean;
}
export function normalizeFinanceExportConnectorRows(value: unknown): FinanceExportConnector[];
export function normalizeFinanceExportReceiptRows(value: unknown): FinanceExportReceipt[];
export function buildFinanceExportConnectorPayload(input?: Record<string, unknown>): Record<string, unknown>;
export function buildFinanceExportTransitionPayload(input?: Record<string, unknown>): Record<string, unknown>;
export function buildFinanceFileExportPayload(input?: Record<string, unknown>, domain?: string): Record<string, unknown>;
export function filterFinanceExportConnectors<T extends FinanceExportConnector>(rows?: T[], filters?: Record<string, unknown>): T[];
export function summarizeFinanceExportConnectors(rows?: FinanceExportConnector[]): {
  total: number; pending: number; active: number; paused: number; rejected: number;
};
export function canReviewFinanceExportConnector(connector: FinanceExportConnector | null | undefined, currentUserId: string): boolean;
