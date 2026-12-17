import test from "node:test";
import assert from "node:assert/strict";

import {
  buildFinanceConnectorActionPayload,
  buildFinanceConnectorListQuery,
  buildFinanceConnectorPayload,
  buildFinanceFileImportCommitPayload,
  buildFinanceFileValidationPayload,
  buildFinanceReconciliationReviewPayload,
  canReviewFinanceConnector,
  filterFinanceConnectors,
  normalizeFinanceConnectorRows,
  normalizeFinanceReconciliationRows,
  summarizeFinanceConnectors,
} from "./finance-connector-workbench.mjs";

const sftpConfig = {
  host: "sftp.example.com",
  port: 22,
  username: "factoryos",
  remote_directory: "/incoming/finance",
  file_format: "CSV",
  host_key_sha256: "SHA256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
};

test("normalizes connector and reconciliation list envelopes without inventing rows", () => {
  const rows = [{ id: "one" }];
  assert.deepEqual(normalizeFinanceConnectorRows(rows), rows);
  assert.deepEqual(normalizeFinanceConnectorRows({ items: rows }), rows);
  assert.deepEqual(normalizeFinanceConnectorRows({ data: { connectors: rows } }), rows);
  assert.deepEqual(normalizeFinanceConnectorRows(null), []);
  assert.deepEqual(normalizeFinanceReconciliationRows({ reconciliations: rows }), rows);
  assert.deepEqual(normalizeFinanceReconciliationRows({ data: { items: rows } }), rows);
});

test("builds canonical inbound connector payloads with a vault reference, never a raw credential", () => {
  assert.deepEqual(buildFinanceConnectorPayload({
    connector_code: "erp-gl-01",
    display_name: "ERP GL Import",
    source_system: "Dynamics 365",
    domain: "GL",
    integration_mode: "ERP_IMPORT",
    endpoint_url: "https://erp.example.com/finance",
    secret_reference: "vault://finance/d365",
    configuration: { company_code: "BD01" },
  }), {
    connector_code: "ERP-GL-01",
    display_name: "ERP GL Import",
    source_system: "Dynamics 365",
    domain: "GL",
    integration_mode: "ERP_IMPORT",
    is_reporting_source: true,
    endpoint_url: "https://erp.example.com/finance",
    secret_reference: "vault://finance/d365",
    configuration: { company_code: "BD01" },
  });
});

test("rejects insecure endpoints, embedded credentials and raw secret fields", () => {
  const base = {
    connector_code: "ERP-GL", display_name: "ERP GL", source_system: "ERP System",
    domain: "GL", integration_mode: "ERP_IMPORT", secret_reference: "vault://finance/erp",
  };
  assert.throws(() => buildFinanceConnectorPayload({ ...base, endpoint_url: "http://erp.example.com" }), /HTTPS/);
  assert.throws(() => buildFinanceConnectorPayload({ ...base, endpoint_url: "https://user:pass@erp.example.com" }), /credentials/);
  assert.throws(() => buildFinanceConnectorPayload({ ...base, endpoint_url: "https://erp.example.com?api_key=bad" }), /query parameters/);
  assert.throws(() => buildFinanceConnectorPayload({ ...base, endpoint_url: "https://erp.example.com", secret_reference: "plain-secret" }), /vault:\/\/ or secret:\/\//);
  assert.throws(() => buildFinanceConnectorPayload({ ...base, endpoint_url: "https://erp.example.com", configuration: { nested: { password: "bad" } } }), /cannot contain credentials/);
});

test("requires the exact SFTP allow-list, normalized absolute path and pinned host key", () => {
  const base = {
    connector_code: "SFTP-AP", display_name: "SFTP AP Import", source_system: "AP SFTP",
    domain: "AP", integration_mode: "SFTP_IMPORT", secret_reference: "secret://finance/sftp",
  };
  const built = buildFinanceConnectorPayload({ ...base, configuration: sftpConfig });
  assert.equal(built.configuration.remote_directory, "/incoming/finance");
  assert.equal(built.configuration.port, 22);
  assert.throws(() => buildFinanceConnectorPayload({ ...base, configuration: { ...sftpConfig, remote_directory: "/incoming/../secrets" } }), /traversal/);
  assert.throws(() => buildFinanceConnectorPayload({ ...base, configuration: { ...sftpConfig, host_key_sha256: "" } }), /required/);
  assert.throws(() => buildFinanceConnectorPayload({ ...base, configuration: { ...sftpConfig, unknown: true } }), /unsupported field/);
});

test("CUSTOM is enrichment-only and cannot become a reporting source", () => {
  const built = buildFinanceConnectorPayload({
    connector_code: "CUSTOM-01", display_name: "Enrichment Feed", source_system: "Planning Tool",
    domain: "CUSTOM", integration_mode: "FILE_IMPORT",
  });
  assert.equal(built.is_reporting_source, false);
  assert.throws(() => buildFinanceConnectorPayload({
    connector_code: "CUSTOM-02", display_name: "Enrichment Feed", source_system: "Planning Tool",
    domain: "UNKNOWN", integration_mode: "FILE_IMPORT",
  }), /Unsupported connector domain/);
});

test("only supported inbound integration modes can be created from this workbench", () => {
  const base = {
    connector_code: "REST-GL", display_name: "REST GL", source_system: "ERP",
    domain: "GL", endpoint_url: "https://erp.example.com",
  };
  assert.throws(() => buildFinanceConnectorPayload({ ...base, integration_mode: "REST_API" }), /Unsupported integration mode/);
});

test("creates list queries only from API-allow-listed filters", () => {
  assert.equal(buildFinanceConnectorListQuery({ domain: "gl", status: "pending_approval" }), "?domain=GL&status=PENDING_APPROVAL");
  assert.equal(buildFinanceConnectorListQuery({ domain: "ALL", status: "ALL" }), "");
  assert.throws(() => buildFinanceConnectorListQuery({ status: "SUSPENDED" }), /Unsupported connector status/);
});

test("builds version-fenced connector lifecycle actions", () => {
  assert.deepEqual(buildFinanceConnectorActionPayload({ expected_version: "4", reason: "Reviewed ERP source controls" }), {
    expected_version: 4, reason: "Reviewed ERP source controls",
  });
  assert.throws(() => buildFinanceConnectorActionPayload({ expected_version: 0, reason: "Reviewed ERP source controls" }), /positive integer/);
  assert.throws(() => buildFinanceConnectorActionPayload({ expected_version: 4, reason: "short" }), /8/);
});

test("bounds file payloads, safe file names and commit report IDs", () => {
  const content = btoa("external_id,amount\nINV-01,25.00\n");
  const input = { external_batch_ref: "batch-2026-01", file_name: "ap.csv", format: "CSV", content_base64: content };
  assert.equal(buildFinanceFileValidationPayload(input).format, "CSV");
  assert.equal(buildFinanceFileImportCommitPayload({ ...input, validation_report_id: "11111111-1111-4111-8111-111111111111" }).validation_report_id,
    "11111111-1111-4111-8111-111111111111");
  assert.throws(() => buildFinanceFileValidationPayload({ ...input, file_name: "../secrets.csv" }), /path/);
  assert.throws(() => buildFinanceFileValidationPayload({ ...input, content_base64: "not base64" }), /canonical base64/);
  assert.throws(() => buildFinanceFileImportCommitPayload({ ...input, validation_report_id: "not-a-uuid" }), /UUID/);
});

test("validates reconciliation review action and mandatory reason", () => {
  assert.deepEqual(buildFinanceReconciliationReviewPayload({ action: "WAIVE", reason: "Duplicate source record confirmed" }), {
    action: "WAIVE", reason: "Duplicate source record confirmed",
  });
  assert.throws(() => buildFinanceReconciliationReviewPayload({ action: "DELETE", reason: "Duplicate source record confirmed" }), /Unsupported reconciliation action/);
  assert.throws(() => buildFinanceReconciliationReviewPayload({ action: "RESOLVE", reason: "short" }), /8/);
});

test("filters connector rows and summarizes only the loaded set", () => {
  const rows = [
    { id: "1", domain: "GL", status: "ACTIVE", display_name: "ERP General Ledger", is_reporting_source: true },
    { id: "2", domain: "AP", status: "PENDING_APPROVAL", display_name: "Supplier AP Feed" },
    { id: "3", domain: "GL", status: "PAUSED", display_name: "Legacy GL" },
  ];
  assert.deepEqual(filterFinanceConnectors(rows, { domain: "GL" }).map((r) => r.id), ["1", "3"]);
  assert.deepEqual(filterFinanceConnectors(rows, { status: "PENDING_APPROVAL", search: "supplier" }).map((r) => r.id), ["2"]);
  assert.deepEqual(summarizeFinanceConnectors(rows), {
    total: 3, pending: 1, active: 1, paused: 1, rejected: 0, reportingSources: 1,
  });
});

test("prevents the connector creator from approving or rejecting their own connector", () => {
  const connector = { id: "one", created_by_user_id: "user-a" };
  assert.equal(canReviewFinanceConnector(connector, "user-a"), false);
  assert.equal(canReviewFinanceConnector(connector, "user-b"), true);
  assert.equal(canReviewFinanceConnector(connector, ""), false);
});
