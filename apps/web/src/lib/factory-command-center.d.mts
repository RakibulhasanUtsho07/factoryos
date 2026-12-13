export type CommandCenterRow = Record<string, unknown>;

export type CommandCenterInput = {
  workOrders?: CommandCenterRow[];
  materialShortages?: CommandCenterRow[];
  maintenanceWorkOrders?: CommandCenterRow[];
  incidents?: CommandCenterRow[];
  permits?: CommandCenterRow[];
  inspections?: CommandCenterRow[];
  utilityAlerts?: CommandCenterRow[];
  integrationCases?: CommandCenterRow[];
  notifications?: CommandCenterRow[];
};

export type CommandCenterSummary = {
  production: { loadedWorkOrders: number; activeWorkOrders: number; overdueWorkOrders: number };
  materials: { loadedRequirements: number; shortageLines: number };
  maintenance: { loadedWorkOrders: number; openWorkOrders: number; urgentWorkOrders: number; overdueWorkOrders: number };
  safety: { loadedIncidents: number; openIncidents: number; criticalIncidents: number; permitsAwaitingApproval: number };
  quality: { loadedInspections: number; inProgressInspections: number; failedInspections: number };
  utilities: { loadedAlerts: number; openAlerts: number; criticalAlerts: number };
  integrations: { loadedCases: number; openCases: number; errorCases: number };
  notifications: { loadedNotifications: number; unreadNotifications: number; actionRequired: number };
};

export type CommandCenterAttentionItem = {
  id: string;
  domain: string;
  title: string;
  detail: string;
  href: string;
  severity: "CRITICAL" | "HIGH" | "MEDIUM" | "LOW" | "INFO";
  timestamp: string;
};

export function normalizeCommandCenterRows(value: unknown, preferredKeys?: string | string[]): CommandCenterRow[];
export function summarizeFactoryCommandCenter(input?: CommandCenterInput, nowValue?: Date | string | number): CommandCenterSummary;
export function buildFactoryCommandCenterAttention(input?: CommandCenterInput, options?: { now?: Date | string | number; limit?: number }): CommandCenterAttentionItem[];
