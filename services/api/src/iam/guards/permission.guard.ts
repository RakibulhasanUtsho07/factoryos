import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';

import { AuditService } from '../../audit/audit.service';
import { IamService } from '../iam.service';
import {
  REQUIRED_PERMISSION_KEY,
} from '../require-permission.decorator';
import {
  REQUIRED_FACTORY_SCOPE_KEY,
} from '../require-factory-scope.decorator';

interface FactoryOsRequestContext {
  requestId: string;
  traceId: string;

  requestedUserId: string | null;
  requestedTenantId: string | null;
  requestedFactoryId: string | null;

  userId: string | null;
  tenantId: string | null;
  factoryId: string | null;
}

type FactoryOsRequest = Request & {
  factoryos?: FactoryOsRequestContext;
};

@Injectable()
export class PermissionGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly iamService: IamService,
    private readonly auditService: AuditService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const requiredPermission =
      this.reflector.getAllAndOverride<string | string[] | undefined>(
        REQUIRED_PERMISSION_KEY,
        [context.getHandler(), context.getClass()],
      );
    const requiredPermissions = Array.isArray(requiredPermission)
      ? [...new Set(requiredPermission.filter((permission) => typeof permission === 'string' && permission.trim().length > 0))]
      : requiredPermission ? [requiredPermission] : [];

    /*
     * A route may require one permission or an explicit AND-set of permissions.
     * Empty-but-present metadata is a configuration error and must fail closed.
     */
    if (requiredPermission !== undefined && requiredPermissions.length === 0) {
      throw new ForbiddenException('Route permission metadata is invalid.');
    }
    if (requiredPermissions.length === 0) {
      return true;
    }
    const auditPermission = requiredPermissions.join(' & ');

    const factoryScoped =
      this.reflector.getAllAndOverride<boolean | undefined>(
        REQUIRED_FACTORY_SCOPE_KEY,
        [context.getHandler(), context.getClass()],
      ) === true;

    const request = context
      .switchToHttp()
      .getRequest<FactoryOsRequest>();

    const requestContext = request.factoryos;

    if (!requestContext) {
      throw new UnauthorizedException(
        'Request context is not initialized',
      );
    }

    /*
     * IMPORTANT:
     * userId and tenantId must come from the verified JWT
     * authentication boundary.
     *
     * Do NOT use requestedUserId / X-User-Id for authorization.
     */
    const userId = requestContext.userId;
    const tenantId = requestContext.tenantId;

    if (!userId) {
      throw new UnauthorizedException(
        'Authenticated user context is missing',
      );
    }

    if (!tenantId) {
      throw new UnauthorizedException(
        'Authenticated tenant context is missing',
      );
    }

    /*
     * Tenant anti-spoofing check.
     *
     * requestedTenantId represents the temporary request header.
     * Authenticated tenantId represents the verified JWT identity.
     *
     * They must never disagree.
     */
    const requestedTenantId = requestContext.requestedTenantId;

    if (
      requestedTenantId &&
      requestedTenantId !== tenantId
    ) {
      await this.recordAuthorizationAudit({
        request,
        tenantId,
        userId,
        factoryId: requestContext.requestedFactoryId,
        permission: auditPermission,
        factoryScoped,
        action: 'DENY',
        reason: 'Requested tenant does not match authenticated tenant',
      });

      throw new ForbiddenException(
        'Requested tenant does not match authenticated tenant',
      );
    }

    /*
     * Factory is a request-level scope.
     *
     * IAM will verify whether the authenticated user
     * actually has permission for this factory.
     */
    const factoryId = factoryScoped
      ? requestContext.requestedFactoryId
      : null;

    if (factoryScoped && !factoryId) {
      await this.recordAuthorizationAudit({
        request,
        tenantId,
        userId,
        factoryId: null,
        permission: auditPermission,
        factoryScoped,
        action: 'DENY',
        reason: 'Factory scope is required',
      });

      throw new UnauthorizedException(
        'Factory scope is required',
      );
    }

    let permissionInProgress = requiredPermissions[0] ?? auditPermission;
    try {
      /*
       * A multi-permission route is an AND-set: each permission must pass IAM.
       * Write an explicit authorization audit record for each successful check.
       */
      for (const permission of requiredPermissions) {
        permissionInProgress = permission;
        await this.iamService.authorize(userId, tenantId, permission, factoryId);
        await this.recordAuthorizationAudit({
          request, tenantId, userId, factoryId, permission, factoryScoped, action: 'ALLOW',
        });
      }

      requestContext.factoryId = factoryId;
      return true;
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'Authorization denied';
      await this.recordAuthorizationAudit({
        request, tenantId, userId, factoryId,
        permission: permissionInProgress, factoryScoped, action: 'DENY', reason,
      });
      throw error;
    }
  }

  private async recordAuthorizationAudit(params: {
    request: FactoryOsRequest;
    tenantId: string;
    userId: string;
    factoryId: string | null;
    permission: string;
    factoryScoped: boolean;
    action: 'ALLOW' | 'DENY';
    reason?: string;
  }): Promise<void> {
    const {
      request,
      tenantId,
      userId,
      factoryId,
      permission,
      factoryScoped,
      action,
      reason,
    } = params;

    const context = request.factoryos;

    if (!context) {
      return;
    }

    try {
      await this.auditService.record({
        tenantId,
        factoryId,
        actorUserId: userId,

        eventType: 'AUTHORIZATION',
        action,

        resourceType: 'PERMISSION',
        resourceId: null,

        correlationId: context.traceId,
        requestId: context.requestId,

        dataClass: 'INTERNAL',

        payload: {
          permission,
          factoryScoped,
          result: action,
          ...(reason ? { reason } : {}),
        },
      });
    } catch {
      /*
       * Audit infrastructure must be fail-safe from the
       * authorization caller's perspective.
       *
       * We intentionally do not throw here.
       */
    }
  }
}