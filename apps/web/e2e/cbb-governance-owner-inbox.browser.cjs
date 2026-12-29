/* eslint-disable @typescript-eslint/no-require-imports -- This .cjs CI runner intentionally uses native CommonJS to load Node built-ins and the temporary Playwright installation. */
'use strict';

const assert = require('node:assert/strict');
const { chromium } = require('playwright');

const BASE_URL = 'http://127.0.0.1:3000';
const API_BASE = '/api';
const TENANT_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const FACTORY_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const USER_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const MEMBERSHIP_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const ROLE_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const PROCESS_ID = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
const REVIEW_ID = '99999999-9999-4999-8999-999999999999';
const NOTIFICATION_ID = '77777777-7777-4777-8777-777777777777';
const REQUEST_ID = '11111111-1111-4111-8111-111111111111';
const ACCESS_TOKEN = 'factoryos-cbb-browser-acceptance-token';
const EMPTY_OWNER_INBOX_MESSAGE =
  'No owner reconfirmation tasks are assigned to the current user or unassigned in this factory.';

function jsonResponse(route, payload, status = 200) {
  return route.fulfill({
    status,
    contentType: 'application/json',
    body: JSON.stringify(payload),
  });
}

function makeTask(status, canDecide) {
  return {
    id: REQUEST_ID,
    target_type: 'PROCESS',
    target_id: PROCESS_ID,
    status,
    request_version: 1,
    request_reason: 'Current accepted supporting evidence is older than the configured freshness window.',
    last_evidence_at: '2026-09-01T00:00:00.000Z',
    stale_after_days: 90,
    requested_at: '2026-12-27T00:00:00.000Z',
    can_decide: canDecide,
  };
}

async function installApiMocks(page, options = {}) {
  const state = {
    requests: [],
    unexpectedMutations: [],
    task: options.taskStatus ? makeTask(options.taskStatus, options.canDecide === true) : null,
    decision: null,
    policyDays: 90,
    scanCount: 0,
    reviewHistoryRequests: [],
    notificationStatus: 'UNREAD',
    notificationAcknowledgements: [],
    notificationHistoryRequests: [],
    notificationHistory: [{
      id: '88888888-8888-4888-8888-888888888881', notification_version: 1,
      action: 'CREATED', from_status: null, to_status: 'UNREAD', actor_user_id: null,
      reason: 'Operational notification queued from source event.',
      correlation_id: '66666666-6666-4666-8666-666666666666', created_at: '2026-12-28T10:00:00.000Z',
    }],
    inboxRequests: 0,
    feedbackHistoryRequests: [],
    feedbackRows: Array.from({ length: 51 }, (_, index) => ({
      id: 'feedback-' + String(index + 1).padStart(3, '0'),
      subject_type: 'ENTITY',
      subject_id: PROCESS_ID,
      feedback_type: 'REVIEW_QUALITY',
      payload: { note: 'Own feedback entry ' + String(index + 1) },
      created_at: '2026-12-28T10:' + String(index % 60).padStart(2, '0') + ':00.000Z',
    })),
  };

  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const method = request.method();
    const path = url.pathname;
    const headers = request.headers();
    const rawBody = request.postData() || '{}';
    let body;
    try { body = JSON.parse(rawBody); } catch { body = null; }

    state.requests.push({ method, path, headers, body });

    if (method === 'GET' && path === API_BASE + '/auth/me') {
      return jsonResponse(route, {
        authenticated: true,
        user: { userId: USER_ID, membershipId: MEMBERSHIP_ID, tenantId: TENANT_ID },
      });
    }
    if (method === 'GET' && path === API_BASE + '/iam/access') {
      const permissions = options.notificationReadOnly
        ? ['ai.business.read', 'notifications.inbox.read']
        : options.readOnly
          ? ['ai.business.read']
          : ['ai.business.read', 'ai.business.review', 'ai.business.feedback', 'notifications.inbox.read', 'notifications.inbox.manage'];
      return jsonResponse(route, {
        user: { id: USER_ID, displayName: 'CBB Browser OWNER', email: 'cbb-owner@example.test' },
        tenant: { id: TENANT_ID, slug: 'cbb-browser-e2e', name: 'CBB Browser E2E', timezone: 'Asia/Dhaka', defaultLocale: 'en' },
        membership: { id: MEMBERSHIP_ID, status: 'ACTIVE' },
        roles: [{ id: ROLE_ID, code: 'ORG_ADMIN', name: 'Organisation Administrator' }],
        permissions: permissions.map((code, index) => ({
          id: '22222222-2222-4222-8222-22222222222' + index,
          code,
          description: code,
        })),
      });
    }
    if (method === 'GET' && path === API_BASE + '/iam/factories') {
      return jsonResponse(route, [{
        id: FACTORY_ID, code: 'CBB-E2E', name: 'CBB Browser Factory', status: 'ACTIVE', timezone: 'Asia/Dhaka',
      }]);
    }

    if (method === 'GET' && path === API_BASE + '/notifications/inbox') {
      state.inboxRequests += 1;
      return jsonResponse(route, { items: options.cbbNotification === true ? [{
        id: NOTIFICATION_ID, source_event_id: '66666666-6666-4666-8666-666666666666',
        source_event_type: 'CBB.STALENESS_RECONFIRM_REQUESTED',
        aggregate_type: 'CBB_STALENESS_REVIEW', aggregate_id: PROCESS_ID,
        category: 'CBB_STALENESS', severity: 'HIGH',
        title: 'CBB evidence requires owner reconfirmation',
        body: 'Aging accepted support requires the assigned process OWNER to review newer evidence.',
        action_required: true, status: state.notificationStatus, row_version: state.notificationStatus === 'UNREAD' ? 1 : 2,
        payload: { staleness_review_id: REVIEW_ID, review_version: 2,
          blueprint_id: '55555555-5555-4555-8555-555555555555',
          blueprint_version_id: '44444444-4444-4444-8444-444444444444',
          target_type: 'PROCESS', target_id: PROCESS_ID, threshold_days: 90, is_target_owner: true },
        acknowledged_by_user_id: state.notificationStatus === 'ACKNOWLEDGED' ? USER_ID : null,
        acknowledged_at: state.notificationStatus === 'ACKNOWLEDGED' ? '2026-12-28T12:00:00.000Z' : null,
        last_change_reason: state.notificationAcknowledgements.at(-1)?.reason ?? null,
        created_at: '2026-12-28T10:00:00.000Z', updated_at: '2026-12-28T12:00:00.000Z',
      }] : [] });
    }
    if (method === 'GET' && path === API_BASE + '/notifications/' + NOTIFICATION_ID + '/history') {
      const limit = Number(url.searchParams.get('limit') || 50);
      const offset = Number(url.searchParams.get('offset') || 0);
      state.notificationHistoryRequests.push({ limit: String(limit), offset: String(offset) });
      const items = [...state.notificationHistory].sort((a, b) => b.notification_version - a.notification_version)
        .slice(offset, offset + limit);
      return jsonResponse(route, { items, pagination: { limit, offset, total: state.notificationHistory.length,
        has_more: offset + items.length < state.notificationHistory.length } });
    }
    if (method === 'POST' && path === API_BASE + '/notifications/' + NOTIFICATION_ID + '/acknowledge') {
      assert.deepEqual(body, {
        expected_version: 1,
        reason: 'Reviewed CBB owner notification; governance review will continue in the CBB workbench.',
      });
      state.notificationAcknowledgements.push(body);
      state.notificationHistory.push({
        id: '88888888-8888-4888-8888-888888888882', notification_version: 2,
        action: 'ACKNOWLEDGED', from_status: 'UNREAD', to_status: 'ACKNOWLEDGED', actor_user_id: USER_ID,
        reason: body.reason, correlation_id: '66666666-6666-4666-8666-666666666666',
        created_at: '2026-12-28T12:00:00.000Z',
      });
      state.notificationStatus = 'ACKNOWLEDGED';
      return jsonResponse(route, {
        id: NOTIFICATION_ID, status: 'ACKNOWLEDGED', row_version: 2,
        acknowledged_by_user_id: USER_ID, acknowledged_at: '2026-12-28T12:00:00.000Z',
        last_change_reason: body.reason, updated_at: '2026-12-28T12:00:00.000Z',
      });
    }

    if (method === 'GET' && path === API_BASE + '/v1/business-model/conflicts') {
      return jsonResponse(route, { items: [], total: 0 });
    }
    if (method === 'GET' && path === API_BASE + '/v1/business-model/staleness') {
      return jsonResponse(route, options.showStalenessReview === true ? [{
        id: REVIEW_ID, target_type: 'PROCESS', target_id: PROCESS_ID,
        review_status: 'OPEN', review_version: 2,
        last_evidence_at: '2026-09-01T00:00:00.000Z', stale_threshold_days: 90,
        last_scanned_at: '2026-12-27T00:00:00.000Z',
        review_reason: 'Waiting for a current evidence owner attestation.',
      }] : []);
    }
    if (method === 'GET' && path === API_BASE + '/v1/business-model/staleness/' + REVIEW_ID + '/history') {
      state.reviewHistoryRequests.push({ limit: url.searchParams.get('limit'), offset: url.searchParams.get('offset') });
      return jsonResponse(route, {
        items: [{
          id: '88888888-8888-4888-8888-888888888882', review_id: REVIEW_ID,
          review_version: 2, action: 'REFRESHED', from_status: 'OPEN', to_status: 'OPEN',
          target_type: 'PROCESS', target_id: PROCESS_ID,
          reason: 'Freshness policy changed and review version advanced.',
          created_at: '2026-12-28T10:00:00.000Z', last_evidence_at: '2026-09-01T00:00:00.000Z',
          stale_threshold_days: '180', last_policy_version: '2',
        }],
        limit: 50, offset: 0, has_more: false,
      });
    }
    if (method === 'GET' && path === API_BASE + '/v1/business-model/terminology') {
      return jsonResponse(route, { canonicalTerms: [], aliases: [] });
    }
    if (method === 'GET' && path === API_BASE + '/v1/business-model/versions') {
      return jsonResponse(route, []);
    }
    if (method === 'GET' && path === API_BASE + '/v1/business-model/rollback-history') {
      return jsonResponse(route, []);
    }
    if (method === 'GET' && path === API_BASE + '/v1/business-model/versions/rollback-requests') {
      return jsonResponse(route, []);
    }
    if (method === 'GET' && path === API_BASE + '/v1/business-model/staleness/policies') {
      return jsonResponse(route, [{
        target_type: 'PROCESS',
        stale_after_days: state.policyDays,
        policy_version: state.policyDays === 90 ? 1 : 2,
        configured: state.policyDays !== 90,
      }]);
    }
    if (method === 'GET' && path === API_BASE + '/v1/business-model/staleness/owner-inbox') {
      return jsonResponse(route, state.decision || !state.task ? [] : [state.task]);
    }
    if (method === 'POST' && path === API_BASE + '/v1/business-model/staleness/scan') {
      state.scanCount += 1;
      return jsonResponse(route, { candidateCount: 1, refreshedCount: 1, ownerRequestCount: 1, unassignedCount: 0 });
    }
    if (method === 'PUT' && path === API_BASE + '/v1/business-model/staleness/policies/PROCESS') {
      assert.equal(body && body.stale_after_days, 180, 'policy update must send stale_after_days');
      state.policyDays = body.stale_after_days;
      return jsonResponse(route, { target_type: 'PROCESS', stale_after_days: state.policyDays, policy_version: 2 });
    }
    if (method === 'POST'
      && path === API_BASE + '/v1/business-model/staleness/owner-inbox/' + REQUEST_ID + '/decision') {
      state.decision = body;
      return jsonResponse(route, { status: body.action === 'RECONFIRM' ? 'RECONFIRMED' : 'MARKED_STALE' });
    }

    // The navigation workbench has additional read-only GETs. Empty, scoped
    // fixtures keep this suite focused on the dedicated governance action page.
    if (method === 'GET' && path === API_BASE + '/v1/business-model/feedback') {
      const limit = Number(url.searchParams.get('limit') || 50);
      const offset = Number(url.searchParams.get('offset') || 0);
      state.feedbackHistoryRequests.push({ limit: String(limit), offset: String(offset), headers });
      const items = state.feedbackRows.slice(offset, offset + limit);
      return jsonResponse(route, {
        items,
        total: state.feedbackRows.length,
        limit,
        offset,
        hasMore: offset + items.length < state.feedbackRows.length,
      });
    }

    if (method === 'GET' && path.startsWith(API_BASE + '/v1/business-model')) {
      return jsonResponse(route, {});
    }

    if (method !== 'GET') {
      state.unexpectedMutations.push({ method, path, body });
    }
    return jsonResponse(route, { message: 'Unexpected browser acceptance API request: ' + method + ' ' + path }, 404);
  });

  return state;
}

async function connectAndOpenCbb(browser, scenario = {}) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  const state = await installApiMocks(page, scenario);

  await page.goto(BASE_URL + '/session', { waitUntil: 'domcontentloaded' });
  await page.getByLabel('FactoryOS API origin').fill(BASE_URL);
  await page.getByLabel('Tenant UUID').fill(TENANT_ID);
  await page.getByLabel('Existing short-lived bearer token').fill(ACCESS_TOKEN);
  await page.getByRole('button', { name: 'Connect existing session' }).click();
  await page.getByText('Authenticated API session').waitFor({ state: 'visible' });

  // Navigate with Next links, not a full reload: FactoryOS deliberately keeps
  // the short-lived bearer token only in the in-memory root session provider.
  await page.getByRole('link', { name: 'Business Model', exact: true }).first().click();
  await page.getByRole('heading', { name: 'Business Model & Governance Workbench' }).waitFor({ state: 'visible' });
  await page.getByRole('link', { name: 'Governance actions', exact: true }).click();
  await page.getByRole('heading', { name: 'CBB Governance Action Center' }).waitFor({ state: 'visible' });
  await page.getByRole('button', { name: 'Evidence freshness', exact: true }).click();
  await page.getByText('Owner reconfirmation inbox', { exact: true }).waitFor({ state: 'visible' });

  return { page, state, pageErrors };
}

function assertScopedRequests(state) {
  const governanceRequests = state.requests.filter((item) => item.path.startsWith(API_BASE + '/v1/business-model'));
  assert.ok(governanceRequests.length > 0, 'CBB page must issue scoped governance requests');
  const inboxRequests = state.requests.filter((item) => item.path.startsWith(API_BASE + '/notifications'));
  for (const item of [...governanceRequests, ...inboxRequests]) {
    assert.equal(item.headers.authorization, 'Bearer ' + ACCESS_TOKEN, 'every CBB API call must use the connected bearer');
    assert.equal(item.headers['x-tenant-id'], TENANT_ID, 'every CBB API call must carry the authenticated tenant');
    assert.equal(item.headers['x-factory-id'], FACTORY_ID, 'every CBB API call must carry the selected factory');
    assert.ok(item.headers['x-request-id'], 'every CBB API call must have a request ID');
    assert.ok(item.headers['x-trace-id'], 'every CBB API call must have a trace ID');
  }
}

async function runOwnFeedbackHistoryFlow(browser) {
  const { page, state, pageErrors } = await connectAndOpenCbb(browser);
  try {
    await page.getByRole('button', { name: 'Feedback', exact: true }).click();
    await page.getByRole('heading', { name: 'My feedback history', exact: true }).waitFor({ state: 'visible' });
    await page.getByRole('button', { name: 'Load my feedback', exact: true }).click();
    await page.getByText('51 submission(s) in this factory', { exact: true }).waitFor({ state: 'visible' });
    await page.getByText('Showing 50', { exact: true }).waitFor({ state: 'visible' });
    await page.getByText('Own feedback entry 1', { exact: false }).first().waitFor({ state: 'visible' });
    assert.deepEqual(state.feedbackHistoryRequests.map(({ limit, offset }) => ({ limit, offset })), [
      { limit: '50', offset: '0' },
    ], 'own feedback history must begin with a bounded first page');

    await page.getByRole('button', { name: 'Load older feedback', exact: true }).click();
    await page.getByText('Showing 51', { exact: true }).waitFor({ state: 'visible' });
    await page.getByText('Own feedback entry 51', { exact: false }).waitFor({ state: 'visible' });
    assert.deepEqual(state.feedbackHistoryRequests.map(({ limit, offset }) => ({ limit, offset })), [
      { limit: '50', offset: '0' },
      { limit: '50', offset: '50' },
    ], 'load-older must request the next bounded page without duplicating earlier items');

    assertScopedRequests(state);
    assert.equal(state.requests.some((item) => item.method !== 'GET'), false,
      'reading own feedback history must not issue a mutation');
    assert.equal(state.unexpectedMutations.length, 0);
    assert.equal(pageErrors.length, 0);
  } finally {
    await page.close();
  }
}

async function runOwnerFlow(browser) {
  const { page, state, pageErrors } = await connectAndOpenCbb(browser, {
    taskStatus: 'PENDING',
    canDecide: true,
    showStalenessReview: true,
  });
  try {
    await page.getByText('PROCESS · ' + PROCESS_ID).waitFor({ state: 'visible' });
    await page.getByRole('button', { name: 'Review history', exact: true }).click();
    await page.getByText('REFRESHED · version 2', { exact: true }).waitFor({ state: 'visible' });
    assert.deepEqual(state.reviewHistoryRequests, [{ limit: '50', offset: '0' }],
      'history inspection must use the bounded, authenticated review-history endpoint');


    await page.getByLabel('Stale after (days)').fill('180');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await page.locator('[role="status"]').filter({ hasText: 'PROCESS freshness window saved as 180 days.' }).waitFor();
    assert.equal(state.policyDays, 180, 'owner policy change must reach the API');

    await page.getByRole('button', { name: 'Run freshness scan' }).click();
    await page.locator('[role="status"]').filter({ hasText: 'Staleness scan completed:' }).waitFor();
    assert.equal(state.scanCount, 1, 'freshness scan must call the backend exactly once');

    const reason = 'I reviewed the current process against the newly accepted supporting evidence.';
    await page.getByLabel('Owner decision reason (minimum 10 characters)').fill(reason);
    await page.getByRole('button', { name: 'Reconfirm as owner' }).click();
    await page.locator('[role="status"]').filter({ hasText: 'Owner decision recorded as RECONFIRMED.' }).waitFor();
    await page.getByText(EMPTY_OWNER_INBOX_MESSAGE, { exact: true }).waitFor({ state: 'visible' });

    assert.deepEqual(state.decision, {
      action: 'RECONFIRM',
      expected_request_version: 1,
      reason,
    }, 'owner UI must submit the request version and decision reason');
    assertScopedRequests(state);

    const persisted = await page.evaluate(() => JSON.stringify({
      local: Object.keys(localStorage).map((key) => [key, localStorage.getItem(key)]),
      session: Object.keys(sessionStorage).map((key) => [key, sessionStorage.getItem(key)]),
    }));
    assert.equal(persisted.includes(ACCESS_TOKEN), false, 'bearer token must not be persisted in browser storage');
    assert.equal(state.unexpectedMutations.length, 0, 'no unrecognised mutation may be issued');
    assert.equal(pageErrors.length, 0, 'browser page must not raise uncaught JavaScript errors');
  } finally {
    await page.close();
  }
}


async function runCbbNotificationInboxFlow(browser) {
  const { page, state, pageErrors } = await connectAndOpenCbb(browser, {
    cbbNotification: true,
  });
  try {
    await page.getByRole('link', { name: 'Notification Inbox', exact: true }).click();
    await page.getByRole('heading', { name: 'Notification Inbox' }).waitFor({ state: 'visible' });
    await page.getByRole('button', { name: /CBB evidence requires owner reconfirmation/ }).click();
    await page.getByText('PROCESS · ' + PROCESS_ID, { exact: true }).waitFor({ state: 'visible' });
    await page.getByRole('link', { name: 'Open CBB Governance', exact: true }).waitFor({ state: 'visible' });
    await page.getByRole('heading', { name: 'Notification audit history' }).waitFor({ state: 'visible' });
    await page.getByText('CREATED · version 1', { exact: true }).waitFor({ state: 'visible' });
    assert.deepEqual(state.notificationHistoryRequests, [{ limit: '50', offset: '0' }],
      'notification history must use bounded recipient-scoped pagination');

    const reason = 'Reviewed CBB owner notification; governance review will continue in the CBB workbench.';
    await page.getByLabel('Acknowledgement reason').fill(reason);
    await page.getByLabel('I have reviewed this notification and understand acknowledgement does not resolve its source event.').check();
    await page.getByRole('button', { name: 'Acknowledge notification', exact: true }).click();
    await page.getByRole('heading', { name: 'Acknowledgement receipt' }).waitFor({ state: 'visible' });
    await page.getByText('ACKNOWLEDGED', { exact: true }).first().waitFor({ state: 'visible' });
    await page.getByRole('button', { name: /CBB evidence requires owner reconfirmation/ })
      .getByText('ACKNOWLEDGED', { exact: true }).waitFor({ state: 'visible' });
    await page.getByText('ACKNOWLEDGED · version 2', { exact: true }).waitFor({ state: 'visible' });
    assert.ok(state.notificationHistoryRequests.length >= 2,
      'acknowledgement must refresh the append-only notification audit timeline');

    assert.deepEqual(state.notificationAcknowledgements, [{ expected_version: 1, reason }],
      'CBB inbox acknowledgement must carry current row version and required audit reason');
    assert.ok(state.inboxRequests >= 2, 'successful acknowledgement must refresh recipient inbox state');
    const ack = state.requests.find((item) =>
      item.method === 'POST' && item.path === API_BASE + '/notifications/' + NOTIFICATION_ID + '/acknowledge');
    assert.ok(ack, 'CBB notification acknowledgement must call the authenticated inbox API');
    assert.equal(ack.headers.authorization, 'Bearer ' + ACCESS_TOKEN);
    assert.equal(ack.headers['x-tenant-id'], TENANT_ID);
    assert.equal(ack.headers['x-factory-id'], FACTORY_ID);
    assert.equal(state.unexpectedMutations.length, 0);
    assert.equal(pageErrors.length, 0);
  } finally {
    await page.close();
  }
}


async function runCbbNotificationReadOnlyFlow(browser) {
  const { page, state, pageErrors } = await connectAndOpenCbb(browser, {
    cbbNotification: true,
    notificationReadOnly: true,
  });
  try {
    await page.getByRole('link', { name: 'Notification Inbox', exact: true }).click();
    await page.getByRole('heading', { name: 'Notification Inbox' }).waitFor({ state: 'visible' });
    await page.getByRole('button', { name: /CBB evidence requires owner reconfirmation/ }).click();
    await page.getByRole('heading', { name: 'Notification audit history' }).waitFor({ state: 'visible' });
    await page.getByText('CREATED · version 1', { exact: true }).waitFor({ state: 'visible' });
    assert.deepEqual(state.notificationHistoryRequests, [{ limit: '50', offset: '0' }],
      'read-only recipients may inspect their own immutable notification history');
    await page.getByText('notifications.inbox.manage is required to acknowledge notifications.', { exact: true })
      .waitFor({ state: 'visible' });
    assert.equal(await page.getByRole('button', { name: 'Acknowledge notification', exact: true }).count(), 0,
      'a read-only inbox recipient must not receive an acknowledgement control');
    assert.equal(state.requests.some((item) => item.method === 'POST'), false,
      'a read-only inbox recipient must not issue notification mutations');
    assertScopedRequests(state);
    assert.equal(state.unexpectedMutations.length, 0);
    assert.equal(pageErrors.length, 0);
  } finally {
    await page.close();
  }
}

async function runNonOwnerFlow(browser) {
  const { page, state, pageErrors } = await connectAndOpenCbb(browser, {
    taskStatus: 'PENDING',
    canDecide: false,
  });
  try {
    await page.getByText('This request is not assigned to an OWNER role held by the current user.').waitFor({ state: 'visible' });
    assert.equal(await page.getByRole('button', { name: 'Reconfirm as owner' }).count(), 0);
    assert.equal(await page.getByRole('button', { name: 'Mark stale (creates proposal)' }).count(), 0);
    assert.equal(state.requests.some((item) => item.method === 'POST'), false, 'a non-owner must not submit a decision');
    assertScopedRequests(state);
    assert.equal(pageErrors.length, 0);
  } finally {
    await page.close();
  }
}

async function runUnassignedFlow(browser) {
  const { page, state, pageErrors } = await connectAndOpenCbb(browser, {
    taskStatus: 'UNASSIGNED',
    canDecide: false,
  });
  try {
    await page.getByText('No active exact-target OWNER role is configured.', { exact: false }).waitFor({ state: 'visible' });
    assert.equal(await page.getByRole('button', { name: 'Reconfirm as owner' }).count(), 0);
    assert.equal(await page.getByRole('button', { name: 'Mark stale (creates proposal)' }).count(), 0);
    assert.equal(state.requests.some((item) => item.method === 'POST'), false, 'an unassigned task must not expose a decision action');
    assertScopedRequests(state);
    assert.equal(pageErrors.length, 0);
  } finally {
    await page.close();
  }
}

async function runReadOnlyFlow(browser) {
  const { page, state, pageErrors } = await connectAndOpenCbb(browser, {
    readOnly: true,
    taskStatus: 'PENDING',
    canDecide: false,
  });
  try {
    await page.getByText('Scanning and review decisions require', { exact: false }).waitFor({ state: 'visible' });
    assert.equal(await page.getByRole('button', { name: 'Run freshness scan' }).count(), 0);
    assert.equal(await page.getByRole('button', { name: 'Save', exact: true }).count(), 0);
    assert.equal(await page.getByLabel('Stale after (days)').isDisabled(), true);
    assert.equal(
      state.requests.some((item) => item.path === API_BASE + '/v1/business-model/staleness/owner-inbox'),
      false,
      'a read-only user must not request the owner decision inbox',
    );
    assert.equal(state.requests.some((item) => item.method !== 'GET'), false, 'a read-only user must not mutate CBB');

    await page.getByRole('button', { name: 'Feedback', exact: true }).click();
    const feedbackHistoryButton = page.getByRole('button', { name: 'Load my feedback', exact: true });
    assert.equal(await feedbackHistoryButton.isDisabled(), true,
      'feedback history must remain unavailable without ai.business.feedback');
    assert.equal(state.requests.some((item) => item.path === API_BASE + '/v1/business-model/feedback'), false,
      'a read-only user must not request submitter feedback history');

    assertScopedRequests(state);
    assert.equal(pageErrors.length, 0);
  } finally {
    await page.close();
  }
}

async function main() {
  const browser = await chromium.launch({ headless: true });
  try {
    await runOwnerFlow(browser);
    console.log('PASS: OWNER can update freshness policy, scan, and reconfirm from the owner inbox.');
    await runOwnFeedbackHistoryFlow(browser);
    console.log('PASS: CBB feedback history is author-scoped, authenticated, and paginated without mutation.');
    await runCbbNotificationInboxFlow(browser);
    console.log('PASS: CBB owner notification is visible in the recipient inbox and can be acknowledged with an audit reason.');
    await runCbbNotificationReadOnlyFlow(browser);
    console.log('PASS: read-only notification recipients can inspect CBB events but cannot acknowledge them.');
    await runNonOwnerFlow(browser);
    console.log('PASS: non-OWNER task viewers receive no decision controls.');
    await runUnassignedFlow(browser);
    console.log('PASS: unassigned OWNER tasks remain visible but non-actionable.');
    await runReadOnlyFlow(browser);
    console.log('PASS: read-only users receive no freshness mutation or owner-inbox access.');
    console.log('PASS: tenant/factory/bearer/request/trace headers and in-memory token boundary verified.');
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
