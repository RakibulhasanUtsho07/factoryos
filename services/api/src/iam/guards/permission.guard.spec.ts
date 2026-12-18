import { jest } from '@jest/globals';
import { ForbiddenException } from '@nestjs/common';
import type { ExecutionContext } from '@nestjs/common';
import type { Reflector } from '@nestjs/core';
import { PermissionGuard } from './permission.guard';
import { REQUIRED_PERMISSION_KEY } from '../require-permission.decorator';
import { REQUIRED_FACTORY_SCOPE_KEY } from '../require-factory-scope.decorator';

describe('PermissionGuard multi-permission requirements', () => {
  const userId = '5e8d2d2b-4a11-4ac7-8db9-cda1eafaf001';
  const tenantId = 'faaab63d-c447-46ce-950d-deebdd7f5f30';
  const factoryId = '6fa03a36-6e3e-45ff-8f48-9ce3e2af0001';

  function setup(authorizeImpl?: (permission: string) => Promise<void>) {
    const request = { factoryos: {
      requestId: 'request-guard-multi', traceId: 'trace-guard-multi',
      requestedUserId: userId, requestedTenantId: tenantId, requestedFactoryId: factoryId,
      userId, tenantId, factoryId: null,
    } };
    const reflector = {
      getAllAndOverride: (key: string) => key === REQUIRED_PERMISSION_KEY
        ? ['ai.business.review', 'research.review']
        : key === REQUIRED_FACTORY_SCOPE_KEY ? true : undefined,
    } as unknown as Reflector;
    const authorize = jest.fn(async (_userId: string, _tenantId: string, permission: string) => {
      if (authorizeImpl) await authorizeImpl(permission);
    });
    const record = jest.fn(async (_event: unknown) => undefined);
    const guard = new PermissionGuard(reflector, { authorize } as never, { record } as never);
    const context = {
      getHandler: () => jest.fn(),
      getClass: () => class TestController {},
      switchToHttp: () => ({ getRequest: () => request }),
    } as unknown as ExecutionContext;
    return { guard, authorize, record, context, request };
  }

  it('requires every permission in the AND-set and records an ALLOW for each', async () => {
    const { guard, authorize, record, context, request } = setup();
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(authorize.mock.calls.map((call) => call[2])).toEqual(['ai.business.review', 'research.review']);
    expect(record).toHaveBeenCalledTimes(2);
    expect(request.factoryos.factoryId).toBe(factoryId);
  });

  it('denies when any required permission is missing and records the failed permission', async () => {
    const { guard, authorize, record, context } = setup(async (permission) => {
      if (permission === 'research.review') throw new ForbiddenException('research review permission required');
    });
    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(ForbiddenException);
    expect(authorize.mock.calls.map((call) => call[2])).toEqual(['ai.business.review', 'research.review']);
    expect(record).toHaveBeenCalledTimes(2);
    expect(record).toHaveBeenLastCalledWith(expect.objectContaining({
      payload: expect.objectContaining({ permission: 'research.review', result: 'DENY' }),
    }));
  });
});
