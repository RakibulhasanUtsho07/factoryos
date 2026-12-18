import test from "node:test";
import assert from "node:assert/strict";

import {
  buildCbbAccessGrantPayload,
  buildCbbAccessTargetOptions,
  cbbAccessLevels,
  cbbAccessRowKey,
  cbbAccessTargetTypes,
  filterCbbAccessRows,
  normalizeCbbAccessRows,
  normalizeCbbAccessTargetRows,
  normalizeCbbRoleRows,
  summarizeCbbAccessRows,
} from "./cbb-access-profile-workbench.mjs";

const roleId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const targetId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

test("exposes the backend CBB target types", () => {
  assert.deepEqual(cbbAccessTargetTypes(), ["BLUEPRINT", "ENTITY", "RELATION", "PROCESS", "PROCESS_STEP", "RULE", "TERM", "EXCEPTION"]);
});

test("exposes only the backend READ EDIT OWNER access levels", () => {
  assert.deepEqual(cbbAccessLevels(), ["READ", "EDIT", "OWNER"]);
});

test("normalizes access rows from raw arrays and response envelopes", () => {
  const rows = [{ id: "grant-1" }, { id: "grant-2" }];
  assert.deepEqual(normalizeCbbAccessRows(rows), rows);
  assert.deepEqual(normalizeCbbAccessRows({ items: rows }), rows);
  assert.deepEqual(normalizeCbbAccessRows({ data: { access: rows } }), rows);
});

test("normalizes role catalogue response envelopes", () => {
  const roles = [{ id: roleId, code: "FACTORY_ADMIN", name: "Factory Admin" }];
  assert.deepEqual(normalizeCbbRoleRows({ items: roles }), roles);
  assert.deepEqual(normalizeCbbRoleRows({ data: { roles } }), roles);
});

test("normalizes every active CBB access target type and ignores invalid rows", () => {
  const types = ["BLUEPRINT", "ENTITY", "RELATION", "PROCESS", "PROCESS_STEP", "RULE", "TERM", "EXCEPTION"];
  const rows = types.map((targetType, index) => ({
    id: "b" + String(index).padStart(7, "0") + "-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    targetType,
    label: targetType + " label",
    detail: targetType + " detail",
    state: "VERIFIED",
  }));
  const normalized = normalizeCbbAccessTargetRows({ items: [...rows, { id: "bad", targetType: "USER", label: "Invalid" }] });
  assert.deepEqual(normalized.map((row) => row.targetType), types);
  assert.equal(normalized[6].label, "TERM label");
  assert.equal(normalized[6].detail, "TERM detail");
});

test("normalizes target directory rows while preserving redacted labels", () => {
  const rows = normalizeCbbAccessTargetRows({ data: { items: [
    { id: targetId.toUpperCase(), target_type: "term", label: "TERM target BBBBBBBB", state: "VERIFIED" },
    { id: "not-a-uuid", target_type: "ENTITY", label: "Should be rejected" },
  ] } });
  assert.deepEqual(rows, [{
    id: targetId, targetType: "TERM", label: "TERM target BBBBBBBB", state: "VERIFIED",
  }]);
});

test("builds a target-level READ grant payload with normalized UUIDs", () => {
  assert.deepEqual(buildCbbAccessGrantPayload({
    role_id: roleId.toUpperCase(),
    target_type: "entity",
    target_id: targetId.toUpperCase(),
    access_level: "read",
  }), {
    role_id: roleId,
    target_type: "ENTITY",
    target_id: targetId,
    access_level: "READ",
  });
});

test("trims and includes field-level grant scope only when supplied", () => {
  assert.deepEqual(buildCbbAccessGrantPayload({
    role_id: roleId, target_type: "TERM", target_id: targetId,
    field_name: "  source_reference  ", access_level: "EDIT",
  }).field_name, "source_reference");
  assert.equal("field_name" in buildCbbAccessGrantPayload({
    role_id: roleId, target_type: "TERM", target_id: targetId,
    field_name: " ", access_level: "OWNER",
  }), false);
});

test("rejects invalid role and target UUIDs", () => {
  assert.throws(() => buildCbbAccessGrantPayload({ role_id: "x", target_type: "ENTITY", target_id: targetId, access_level: "READ" }), /Role ID/);
  assert.throws(() => buildCbbAccessGrantPayload({ role_id: roleId, target_type: "ENTITY", target_id: "x", access_level: "READ" }), /Target ID/);
});

test("rejects target types outside the backend enum", () => {
  assert.throws(() => buildCbbAccessGrantPayload({ role_id: roleId, target_type: "USER", target_id: targetId, access_level: "READ" }), /Target type/);
});

test("rejects access levels outside the backend enum", () => {
  assert.throws(() => buildCbbAccessGrantPayload({ role_id: roleId, target_type: "ENTITY", target_id: targetId, access_level: "ADMIN" }), /Access level/);
});

test("rejects oversized field names", () => {
  assert.throws(() => buildCbbAccessGrantPayload({ role_id: roleId, target_type: "ENTITY", target_id: targetId, field_name: "x".repeat(151), access_level: "READ" }), /150 characters/);
});

test("offers blueprint, entity, relation and process target options from scoped API responses", () => {
  const options = buildCbbAccessTargetOptions({
    targetType: "ENTITY",
    model: { blueprint: { id: roleId } },
    businessMap: { nodes: [{ id: targetId, name: "Purchase Order" }] },
  });
  assert.deepEqual(options, [{ id: targetId, targetType: "ENTITY", label: "Purchase Order", detail: "" }]);
  assert.deepEqual(buildCbbAccessTargetOptions({
    targetType: "BLUEPRINT", model: { blueprint: { id: roleId } },
  }), [{ id: roleId, targetType: "BLUEPRINT", label: "Active factory blueprint", detail: "" }]);
});

test("returns no discovered options for object kinds not supplied by the map view", () => {
  assert.deepEqual(buildCbbAccessTargetOptions({ targetType: "RULE" }), []);
});

test("filters access rows by role, target and level", () => {
  const rows = [
    { id: "1", role_id: roleId, role_code: "ADMIN", target_type: "ENTITY", access_level: "OWNER" },
    { id: "2", role_id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", role_code: "VIEWER", target_type: "TERM", access_level: "READ" },
  ];
  assert.deepEqual(filterCbbAccessRows(rows, { roleId, targetType: "ENTITY" }).map((row) => row.id), ["1"]);
  assert.deepEqual(filterCbbAccessRows(rows, { accessLevel: "READ" }).map((row) => row.id), ["2"]);
});

test("searches roles, targets, field scopes and levels case-insensitively", () => {
  const rows = [{ id: "1", role_name: "Factory Viewer", target_type: "ENTITY", target_id: targetId, field_name: "supplier_name", access_level: "READ" }];
  assert.equal(filterCbbAccessRows(rows, { query: "SUPPLIER" }).length, 1);
  assert.equal(filterCbbAccessRows(rows, { query: "missing" }).length, 0);
});

test("summarizes grant coverage without inventing any grants", () => {
  const summary = summarizeCbbAccessRows([
    { role_id: roleId, target_type: "ENTITY", target_id: targetId, access_level: "OWNER" },
    { role_id: roleId, target_type: "ENTITY", target_id: targetId, field_name: "name", access_level: "EDIT" },
    { role_id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", target_type: "PROCESS", target_id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd", access_level: "READ" },
  ]);
  assert.deepEqual(summary, { grants: 3, roles: 2, targets: 2, fieldScoped: 1, owner: 1, edit: 1, read: 1 });
});

test("uses immutable backend grant ID as the list key", () => {
  assert.equal(cbbAccessRowKey({ id: "a" }), "a");
  assert.equal(cbbAccessRowKey({}), "");
});

test("does not mutate the original API response when filtering", () => {
  const rows = [{ id: "1", role_code: "ADMIN" }, { id: "2", role_code: "USER" }];
  const before = structuredClone(rows);
  filterCbbAccessRows(rows, { query: "admin" });
  assert.deepEqual(rows, before);
});
