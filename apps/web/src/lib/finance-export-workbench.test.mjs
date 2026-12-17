import test from "node:test";
import assert from "node:assert/strict";

import {
  buildFinanceExportConnectorPayload,
  buildFinanceExportTransitionPayload,
  buildFinanceFileExportPayload,
  canReviewFinanceExportConnector,
  filterFinanceExportConnectors,
  normalizeFinanceExportConnectorRows,
  normalizeFinanceExportReceiptRows,
  summarizeFinanceExportConnectors,
} from "./finance-export-workbench.mjs";

const sftpConfig = {
  host: "sftp.example.com",
  port: 22,
  username: "factoryos",
  remote_directory: "/outgoing/finance",
  file_format: "CSV",
  host_key_sha256: "SHA256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
};

test("normalizes only outbound connector rows and preserves receipt envelopes", () => {
  const rows = [
    { id: "file", integration_mode: "FILE_EXPORT" },
    { id: "import", integration_mode: "FILE_IMPORT" },
  ];
  assert.deepEqual(normalizeFinanceExportConnectorRows(rows), [rows[0]]);
  assert.deepEqual(normalizeFinanceExportConnectorRows({ data: { connectors: rows } }), [rows[0]]);
  assert.deepEqual(normalizeFinanceExportConnectorRows(null), []);
  const receipts = [{ id: "receipt-1" }];
  assert.deepEqual(normalizeFinanceExportReceiptRows({ receipts }), receipts);
  assert.deepEqual(normalizeFinanceExportReceiptRows({ data: { items: receipts } }), receipts);
});

test("builds a FILE_EXPORT connector with reporting disabled", () => {
  const result = buildFinanceExportConnectorPayload({
    connector_code: "FILE-GL-01",
    display_name: "GL archive export",
    source_system: "Finance data lake",
    domain: "GL",
    integration_mode: "FILE_EXPORT",
  });
  assert.equal(result.connector_code, "FILE-GL-01");
  assert.equal(result.integration_mode, "FILE_EXPORT");
  assert.equal(result.is_reporting_source, false);
  assert.deepEqual(result.configuration, {});
});

test("builds ERP_EXPORT only with HTTPS and a secret-manager reference", () => {
  const base = {
    connector_code: "ERP-GL-01",
    display_name: "ERP GL outbound",
    source_system: "Dynamics 365",
    domain: "GL",
    integration_mode: "ERP_EXPORT",
    endpoint_url: "https://erp.example.com/api/finance",
    secret_reference: "vault://finance/erp-outbound",
  };
  assert.equal(buildFinanceExportConnectorPayload(base).endpoint_url, base.endpoint_url);
  assert.throws(() => buildFinanceExportConnectorPayload({ ...base, endpoint_url: "http://erp.example.com" }), /HTTPS/);
  assert.throws(() => buildFinanceExportConnectorPayload({ ...base, endpoint_url: "https://user:pass@erp.example.com" }), /credentials/);
  assert.throws(() => buildFinanceExportConnectorPayload({ ...base, endpoint_url: "https://erp.example.com?api_key=bad" }), /query parameters/);
  assert.throws(() => buildFinanceExportConnectorPayload({ ...base, secret_reference: "plaintext" }), /Secret reference/);
  assert.throws(() => buildFinanceExportConnectorPayload({ ...base, secret_reference: "" }), /Secret reference/);
});

test("builds SFTP_EXPORT with strict allow-list, normalized path and pinned host key", () => {
  const base = {
    connector_code: "SFTP-AP-01",
    display_name: "AP SFTP outbound",
    source_system: "Treasury SFTP",
    domain: "AP",
    integration_mode: "SFTP_EXPORT",
    secret_reference: "secret://finance/sftp-outbound",
  };
  const result = buildFinanceExportConnectorPayload({ ...base, configuration: sftpConfig });
  assert.equal(result.configuration.port, 22);
  assert.equal(result.configuration.remote_directory, "/outgoing/finance");
  assert.throws(() => buildFinanceExportConnectorPayload({ ...base, configuration: { ...sftpConfig, remote_directory: "/outgoing/../secrets" } }), /traversal/);
  assert.throws(() => buildFinanceExportConnectorPayload({ ...base, configuration: { ...sftpConfig, remote_directory: "/outgoing\\\\finance" } }), /normalized path/);
  assert.throws(() => buildFinanceExportConnectorPayload({ ...base, configuration: { ...sftpConfig, host_key_sha256: "" } }), /required/);
  assert.throws(() => buildFinanceExportConnectorPayload({ ...base, configuration: { ...sftpConfig, unknown: true } }), /unsupported field/);
  assert.throws(() => buildFinanceExportConnectorPayload({ ...base, endpoint_url: "https://sftp.example.com" }), /Only ERP_EXPORT/);
});

test("rejects CUSTOM domains and credential-like configuration keys", () => {
  const base = {
    connector_code: "FILE-CUSTOM",
    display_name: "Custom export",
    source_system: "Internal source",
    integration_mode: "FILE_EXPORT",
  };
  assert.throws(() => buildFinanceExportConnectorPayload({ ...base, domain: "CUSTOM" }), /Unsupported connector domain/);
  assert.throws(() => buildFinanceExportConnectorPayload({
    ...base, domain: "GL", configuration: { nested: { password: "do-not-send" } },
  }), /credentials/);
  assert.throws(() => buildFinanceExportConnectorPayload({ ...base, domain: "GL", integration_mode: "FILE_IMPORT" }), /export integration mode/);
});

test("builds bounded export filters with inclusive whole-day end dates", () => {
  assert.deepEqual(buildFinanceFileExportPayload({
    format: "CSV",
    from: "2026-12-01",
    to: "2026-12-31",
    fact_type: "ACTUAL_COST",
  }, "GL"), {
    format: "CSV",
    from: "2026-12-01T00:00:00.000Z",
    to: "2026-12-31T23:59:59.999Z",
    fact_type: "ACTUAL_COST",
  });
  assert.throws(() => buildFinanceFileExportPayload({ format: "XML" }), /Unsupported export format/);
  assert.throws(() => buildFinanceFileExportPayload({ format: "CSV", from: "2026-12-31", to: "2026-12-01" }), /earlier than or equal/);
  assert.throws(() => buildFinanceFileExportPayload({ format: "CSV", from: "2026-02-30" }), /valid calendar date/);
  assert.throws(() => buildFinanceFileExportPayload({ format: "CSV", fact_type: "NOT_REAL" }), /Unsupported finance fact type/);
  assert.throws(() => buildFinanceFileExportPayload({ format: "CSV", fact_type: "AP_OPEN" }, "GL"), /not compatible/);
});

test("builds version-fenced connector lifecycle transitions", () => {
  assert.deepEqual(buildFinanceExportTransitionPayload({
    expected_version: "4",
    reason: "Reviewed export destination",
  }), { expected_version: 4, reason: "Reviewed export destination" });
  assert.throws(() => buildFinanceExportTransitionPayload({ expected_version: 0, reason: "Reviewed export destination" }), /positive integer/);
  assert.throws(() => buildFinanceExportTransitionPayload({ expected_version: 4, reason: "short" }), /8/);
});

test("filters outbound connectors and summarizes only the loaded set", () => {
  const rows = [
    { id: "1", domain: "GL", status: "ACTIVE", integration_mode: "FILE_EXPORT", display_name: "GL Archive" },
    { id: "2", domain: "AP", status: "PENDING_APPROVAL", integration_mode: "SFTP_EXPORT", display_name: "AP Treasury" },
    { id: "3", domain: "GL", status: "ACTIVE", integration_mode: "FILE_IMPORT", display_name: "Inbound GL" },
  ];
  assert.deepEqual(filterFinanceExportConnectors(rows, { domain: "GL" }).map((row) => row.id), ["1"]);
  assert.deepEqual(filterFinanceExportConnectors(rows, { mode: "SFTP_EXPORT", status: "PENDING_APPROVAL", search: "treasury" }).map((row) => row.id), ["2"]);
  assert.deepEqual(summarizeFinanceExportConnectors(rows), { total: 3, pending: 1, active: 1, paused: 0, rejected: 0 });
});

test("requires a different authenticated reviewer from the connector creator", () => {
  const connector = { id: "one", created_by_user_id: "user-a" };
  assert.equal(canReviewFinanceExportConnector(connector, "user-a"), false);
  assert.equal(canReviewFinanceExportConnector(connector, "user-b"), true);
  assert.equal(canReviewFinanceExportConnector(connector, ""), false);
});
