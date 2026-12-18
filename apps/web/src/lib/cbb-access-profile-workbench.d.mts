export type CbbAccessRow = Record<string, unknown>;
export type CbbAccessTargetType = "BLUEPRINT" | "ENTITY" | "RELATION" | "PROCESS" | "PROCESS_STEP" | "RULE" | "TERM" | "EXCEPTION";
export type CbbAccessLevel = "READ" | "EDIT" | "OWNER";
export interface CbbAccessTargetOption { id: string; targetType: CbbAccessTargetType; label: string; detail?: string; state?: string; }
export interface CbbAccessSummary {
  grants: number; roles: number; targets: number; fieldScoped: number; owner: number; edit: number; read: number;
}
export function cbbAccessTargetTypes(): CbbAccessTargetType[];
export function cbbAccessLevels(): CbbAccessLevel[];
export function normalizeCbbAccessRows(value: unknown): CbbAccessRow[];
export function normalizeCbbRoleRows(value: unknown): CbbAccessRow[];
export function normalizeCbbAccessTargetRows(value: unknown): CbbAccessTargetOption[];
export function buildCbbAccessGrantPayload(input?: Record<string, unknown>): {
  role_id: string; target_type: CbbAccessTargetType; target_id: string; field_name?: string; access_level: CbbAccessLevel;
};
export function buildCbbAccessTargetOptions(input?: Record<string, unknown>): CbbAccessTargetOption[];
export function filterCbbAccessRows(rows: unknown, filters?: Record<string, unknown>): CbbAccessRow[];
export function summarizeCbbAccessRows(rows: unknown): CbbAccessSummary;
export function cbbAccessRowKey(row: CbbAccessRow): string;
