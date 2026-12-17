export interface FinanceInsightsFilters {
  from: string;
  to: string;
  currency?: string;
  horizon_days?: number | string;
  unreconciled_limit?: number | string;
}
export interface FinancePeriodMarginRow {
  period: string;
  currency: string;
  customer_ref?: string | null;
  product_ref?: string | null;
  order_ref?: string | null;
  cost_center_ref?: string | null;
  actual_fact_count?: number;
  forecast_fact_count?: number;
  actual_revenue: string;
  actual_cost: string;
  actual_contribution_cost: string;
  forecast_revenue: string;
  forecast_cost: string;
  forecast_contribution_cost: string;
  actual_gross_margin: string;
  actual_contribution_margin: string;
  actual_gross_margin_percent?: string | null;
  actual_contribution_margin_percent?: string | null;
  forecast_gross_margin: string;
  forecast_contribution_margin: string;
  revenue_variance: string;
  cost_variance: string;
  contribution_cost_variance: string;
  gross_margin_variance: string;
  contribution_margin_variance: string;
}
export interface FinanceOperationalVarianceRow {
  period: string;
  currency: string;
  fact_type: string;
  source_record_type: string;
  cost_center_ref?: string | null;
  product_ref?: string | null;
  order_ref?: string | null;
  reconciled_fact_count: number;
  open_mismatch_count: number;
  resolved_mismatch_count: number;
  waived_mismatch_count: number;
  operational_quantity_variance: string;
  operational_rate_variance: string;
  operational_quantity_rate_variance: string;
}
export interface FinanceWorkingCapitalRow {
  currency: string;
  receivables: string;
  payables: string;
  bank_balance: string;
  inventory_value: string;
  open_po_commitments: string;
  lc_exposure: string;
  tax_liability: string;
  net_working_capital: string;
  overdue_receivables: string;
  overdue_payables: string;
  forecast_inflows: string;
  forecast_outflows: string;
  projected_cash_at_horizon: string;
}
export interface FinanceReportingDomain {
  domain: string;
  connector_code?: string | null;
  source_system?: string | null;
  status?: string | null;
  last_completed_at?: string | null;
  is_active: boolean;
}
export interface FinanceUnreconciledFact {
  fact_id: string;
  external_fact_id: string;
  source_fact_key: string;
  fact_type: string;
  source_record_type: string;
  source_record_ref: string;
  effective_at: string;
  due_at?: string | null;
  currency: string;
  amount: string;
  expected_source_type?: string | null;
  expected_source_ref?: string | null;
  source_quantity?: string | null;
  expected_quantity?: string | null;
  quantity_delta?: string | null;
  source_rate?: string | null;
  expected_rate?: string | null;
  rate_delta?: string | null;
  uom_code?: string | null;
  review_status: string;
  created_at?: string | null;
}
export interface FinanceInsightsReport {
  period: { from?: string; to?: string };
  cash_horizon: { days?: number; ends_at?: string };
  currency_policy: string;
  source_of_record_policy: string;
  actual_forecast_policy: string;
  period_margin: FinancePeriodMarginRow[];
  operational_variance_attribution: FinanceOperationalVarianceRow[];
  working_capital: FinanceWorkingCapitalRow[];
  reporting_domains: FinanceReportingDomain[];
  missing_reporting_domains: string[];
  uninitialized_reporting_domains: string[];
  unreconciled_fact_count: number;
  unreconciled_facts: FinanceUnreconciledFact[];
  reporting_ready: boolean;
}
export function buildFinanceInsightsQuery(filters?: FinanceInsightsFilters): string;
export function normalizeFinanceInsights(value: unknown): FinanceInsightsReport | null;
export function formatFinanceAmount(value: unknown): string;
export function formatFinanceMoney(currency: string, amount: unknown): string;
export function formatFinancePercentage(value: unknown): string;
