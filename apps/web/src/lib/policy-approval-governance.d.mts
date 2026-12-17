export interface PolicyRow {
  id?: string;
  key?: string;
  code?: string;
  status?: string;
  effect?: string;
  version?: number | string;
  [key: string]: unknown;
}
export function normalizePolicyRows(value: unknown, preferredKey?: string): unknown[];
export function buildPolicyListQuery(filters?: Record<string, unknown>, kind?: "risk-classes" | "policies" | "approvals"): string;
export function buildRiskClassPayload(input?: Record<string, unknown>): Record<string, unknown>;
export function buildPolicyPayload(input?: Record<string, unknown>): Record<string, unknown>;
export function buildPolicyEvaluationPayload(input?: Record<string, unknown>): Record<string, unknown>;
export function buildApprovalDecisionPayload(input?: Record<string, unknown>): { decision: "APPROVE" | "REJECT"; reason?: string };
export function summarizePolicyWorkspace(input?: { riskClasses?: Array<Record<string, unknown>>; policies?: Array<Record<string, unknown>>; approvals?: Array<Record<string, unknown>> }): Record<string, number>;
export function filterPolicyRows<T extends Record<string, unknown>>(rows?: T[], search?: string): T[];
