export type QualityDefectLinkType =
  | "INVENTORY_ITEM"
  | "TRACEABILITY_UNIT"
  | "ORDER"
  | "ORDER_LINE"
  | "WORK_ORDER"
  | "WORK_ORDER_OPERATION"
  | "PRODUCTION_REPORT"
  | "GOODS_RECEIPT_LINE";

export interface QualityDefectLinkInput {
  link_type: QualityDefectLinkType | string;
  target_id: string;
  affected_quantity?: number | string;
  notes?: string;
  evidence_reference?: string;
}

export interface QualityDefectLink {
  id: string;
  defect_id: string;
  link_type: QualityDefectLinkType;
  target_id: string;
  affected_quantity?: string | null;
  link_source?: string | null;
  notes?: string | null;
  evidence?: Record<string, unknown> | null;
  unit_code?: string | null;
  unit_type?: string | null;
  product_role?: string | null;
  traceability_status?: string | null;
  order_number?: string | null;
  work_order_number?: string | null;
  operation_code?: string | null;
  reported_good_quantity?: string | null;
  reported_scrap_quantity?: string | null;
  grn_accepted_quantity?: string | null;
  inventory_sku?: string | null;
  inventory_name?: string | null;
  created_at?: string | null;
  [key: string]: unknown;
}

export interface QualityDefectReworkOrder {
  id: string;
  rework_number?: string | null;
  status?: string | null;
  input_quantity?: string | null;
  recovered_quantity?: string | null;
  scrap_quantity?: string | null;
  output_traceability_unit_id?: string | null;
  follow_up_inspection_id?: string | null;
  [key: string]: unknown;
}

export interface QualityDefectTraceability {
  id: string;
  defect_code?: string;
  severity?: string;
  affected_quantity?: string;
  description?: string;
  status?: string;
  inspection_id?: string;
  inspection_type?: string;
  inspection_status?: string;
  target_type?: string;
  target_id?: string;
  ncr_id?: string | null;
  ncr_number?: string | null;
  ncr_status?: string | null;
  links: QualityDefectLink[];
  rework_orders: QualityDefectReworkOrder[];
  [key: string]: unknown;
}

export const QUALITY_DEFECT_LINK_TYPES: readonly QualityDefectLinkType[];
export function buildQualityDefectLinkPayload(input?: Partial<QualityDefectLinkInput>): Record<string, unknown>;
export function normalizeQualityDefectTraceability(value: unknown): QualityDefectTraceability | null;
