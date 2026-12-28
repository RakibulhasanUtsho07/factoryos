import {
  BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException,
} from '@nestjs/common';
import type { PoolClient, QueryResultRow } from 'pg';
import { isUUID } from 'class-validator';
import { AuditService } from '../audit/audit.service';
import { DatabaseService } from '../database/database.service';
import { CbbEvidenceAdmissibilityService } from './cbb-evidence-admissibility.service';
import type {
  CreateCbbImpactLinkDto, CreateCbbTerminologyAliasDto, DecideCbbStalenessDto,
  CreateCbbRollbackRequestDto, DecideCbbRollbackRequestDto,
  DecideCbbTerminologyAliasDto, GrantCbbAccessDto, RollbackCbbVersionDto,
  DecideCbbOwnerReconfirmationDto,
} from './dto/cbb-governance.dto';

type DbRow = QueryResultRow & Record<string, unknown>;
type Scope = { tenantId: string; factoryId: string; userId: string };
type TargetType = 'BLUEPRINT' | 'ENTITY' | 'RELATION' | 'PROCESS' | 'PROCESS_STEP' | 'RULE' | 'TERM' | 'EXCEPTION';
const TARGET_TABLE: Record<Exclude<TargetType, 'BLUEPRINT'>, string> = {
  ENTITY: 'business_entities',
  RELATION: 'business_relations',
  PROCESS: 'business_processes',
  PROCESS_STEP: 'business_process_steps',
  RULE: 'business_rules',
  TERM: 'business_terms',
  EXCEPTION: 'business_exceptions',
};
const ACCESS_LEVELS = ['READ', 'EDIT', 'OWNER'] as const;

@Injectable()
export class CbbGovernanceService {
  constructor(
    private readonly database: DatabaseService,
    private readonly auditService: AuditService,
    private readonly evidenceAdmissibilityService: CbbEvidenceAdmissibilityService,
  ) {}


  async listAccessTargets(scope: Scope) {
    this.validateScope(scope);
    const blueprintResult = await this.database.query<DbRow>(
      `SELECT id::text AS id,current_version_id::text AS version_id
       FROM business_blueprints
       WHERE tenant_id=$1 AND factory_id=$2 AND status='ACTIVE'
       LIMIT 1`,
      [scope.tenantId, scope.factoryId],
      { tenantId: scope.tenantId },
    );
    const blueprint = blueprintResult.rows[0];
    if (!blueprint?.id || !blueprint?.version_id) {
      return { items: [], total: 0, truncated: false };
    }
    const blueprintId = String(blueprint.id);
    const versionId = String(blueprint.version_id);
    const visibleBlueprints = await this.filterItemsByAcl(
      scope.tenantId, scope.factoryId, scope.userId, 'BLUEPRINT', [{ id: blueprintId }],
    );
    if (!visibleBlueprints.length) {
      return { items: [], total: 0, truncated: false };
    }

    const values = [scope.tenantId, scope.factoryId, versionId, blueprintId];
    const [entities, relations, processes, rules, terms, exceptions] = await Promise.all([
      this.database.query<DbRow>(
        `SELECT e.id::text AS id,'ENTITY'::text AS target_type,e.name,e.entity_type,e.state
         FROM business_entities e
         WHERE e.tenant_id=$1 AND e.factory_id=$2 AND e.blueprint_version_id=$3
           AND e.state IN ('VERIFIED','INFERRED')
           AND NOT EXISTS (
             SELECT 1 FROM business_conflicts c
             WHERE c.tenant_id=e.tenant_id AND c.factory_id=e.factory_id
               AND c.blueprint_id=$4 AND c.subject_type='ENTITY'
               AND c.subject_id=e.id AND c.status='OPEN'
           )
         ORDER BY e.name,e.id LIMIT 1001`,
        values, { tenantId: scope.tenantId },
      ),
      this.database.query<DbRow>(
        `SELECT r.id::text AS id,'RELATION'::text AS target_type,r.from_entity_id::text AS from_entity_id,r.to_entity_id::text AS to_entity_id,r.relation_type,r.state
         FROM business_relations r
         WHERE r.tenant_id=$1 AND r.factory_id=$2 AND r.blueprint_version_id=$3
           AND r.state IN ('VERIFIED','INFERRED')
           AND NOT EXISTS (
             SELECT 1 FROM business_conflicts c
             WHERE c.tenant_id=r.tenant_id AND c.factory_id=r.factory_id
               AND c.blueprint_id=$4 AND c.subject_type='RELATION'
               AND c.subject_id=r.id AND c.status='OPEN'
           )
         ORDER BY r.relation_type,r.id LIMIT 1001`,
        values, { tenantId: scope.tenantId },
      ),
      this.database.query<DbRow>(
        `SELECT p.id::text AS id,'PROCESS'::text AS target_type,p.name,p.state
         FROM business_processes p
         WHERE p.tenant_id=$1 AND p.factory_id=$2 AND p.blueprint_version_id=$3
           AND p.state IN ('VERIFIED','INFERRED')
           AND NOT EXISTS (
             SELECT 1 FROM business_conflicts c
             WHERE c.tenant_id=p.tenant_id AND c.factory_id=p.factory_id
               AND c.blueprint_id=$4 AND c.subject_type='PROCESS'
               AND c.subject_id=p.id AND c.status='OPEN'
           )
         ORDER BY p.name,p.id LIMIT 1001`,
        values, { tenantId: scope.tenantId },
      ),
      this.database.query<DbRow>(
        `SELECT r.id::text AS id,'RULE'::text AS target_type,r.name,r.rule_type,r.state
         FROM business_rules r
         WHERE r.tenant_id=$1 AND r.factory_id=$2 AND r.blueprint_version_id=$3
           AND r.state IN ('VERIFIED','INFERRED')
           AND NOT EXISTS (
             SELECT 1 FROM business_conflicts c
             WHERE c.tenant_id=r.tenant_id AND c.factory_id=r.factory_id
               AND c.blueprint_id=$4 AND c.subject_type='RULE'
               AND c.subject_id=r.id AND c.status='OPEN'
           )
         ORDER BY r.name,r.id LIMIT 1001`,
        values, { tenantId: scope.tenantId },
      ),
      this.database.query<DbRow>(
        `SELECT t.id::text AS id,'TERM'::text AS target_type,t.term,t.canonical_term,t.state
         FROM business_terms t
         WHERE t.tenant_id=$1 AND t.factory_id=$2 AND t.blueprint_version_id=$3
           AND t.state IN ('VERIFIED','INFERRED')
           AND NOT EXISTS (
             SELECT 1 FROM business_conflicts c
             WHERE c.tenant_id=t.tenant_id AND c.factory_id=t.factory_id
               AND c.blueprint_id=$4 AND c.subject_type='TERM'
               AND c.subject_id=t.id AND c.status='OPEN'
           )
         ORDER BY t.canonical_term,t.term,t.id LIMIT 1001`,
        values, { tenantId: scope.tenantId },
      ),
      this.database.query<DbRow>(
        `SELECT e.id::text AS id,'EXCEPTION'::text AS target_type,e.name,e.state
         FROM business_exceptions e
         WHERE e.tenant_id=$1 AND e.factory_id=$2 AND e.blueprint_version_id=$3
           AND e.state IN ('VERIFIED','INFERRED')
           AND NOT EXISTS (
             SELECT 1 FROM business_conflicts c
             WHERE c.tenant_id=e.tenant_id AND c.factory_id=e.factory_id
               AND c.blueprint_id=$4 AND c.subject_type='EXCEPTION'
               AND c.subject_id=e.id AND c.status='OPEN'
           )
         ORDER BY e.name,e.id LIMIT 1001`,
        values, { tenantId: scope.tenantId },
      ),
    ]);

    const [visibleEntities, visibleRelations, visibleProcesses, visibleRules, visibleTerms, visibleExceptions] =
      await Promise.all([
        this.filterItemsByAcl(scope.tenantId, scope.factoryId, scope.userId, 'ENTITY', entities.rows),
        this.filterItemsByAcl(scope.tenantId, scope.factoryId, scope.userId, 'RELATION', relations.rows),
        this.filterItemsByAcl(scope.tenantId, scope.factoryId, scope.userId, 'PROCESS', processes.rows),
        this.filterItemsByAcl(scope.tenantId, scope.factoryId, scope.userId, 'RULE', rules.rows),
        this.filterItemsByAcl(scope.tenantId, scope.factoryId, scope.userId, 'TERM', terms.rows),
        this.filterItemsByAcl(scope.tenantId, scope.factoryId, scope.userId, 'EXCEPTION', exceptions.rows),
      ]);

    const visibleEntityIds = new Set(visibleEntities.map((row) => String(row.id)));
    const visibleRelationsWithVisibleEndpoints = visibleRelations.filter((row) =>
      visibleEntityIds.has(String(row.from_entity_id)) && visibleEntityIds.has(String(row.to_entity_id)),
    );
    const visibleProcessIds = visibleProcesses.map((row) => String(row.id)).filter((id) => isUUID(id));
    const steps = visibleProcessIds.length
      ? await this.database.query<DbRow>(
          `SELECT ps.id::text AS id,'PROCESS_STEP'::text AS target_type,
             ps.name,ps.sequence_no,ps.state
           FROM business_process_steps ps
           INNER JOIN business_processes p
             ON p.id=ps.process_id AND p.tenant_id=ps.tenant_id
            AND p.factory_id=ps.factory_id AND p.blueprint_version_id=ps.blueprint_version_id
           WHERE ps.tenant_id=$1 AND ps.factory_id=$2 AND ps.blueprint_version_id=$3
             AND ps.process_id=ANY($5::uuid[])
             AND ps.state IN ('VERIFIED','INFERRED')
             AND p.state IN ('VERIFIED','INFERRED')
             AND NOT EXISTS (
               SELECT 1 FROM business_conflicts c
               WHERE c.tenant_id=ps.tenant_id AND c.factory_id=ps.factory_id
                 AND c.blueprint_id=$4 AND c.subject_type='PROCESS_STEP'
                 AND c.subject_id=ps.id AND c.status='OPEN'
             )
           ORDER BY ps.process_id,ps.sequence_no,ps.id LIMIT 1001`,
          [...values, visibleProcessIds],
          { tenantId: scope.tenantId },
        )
      : { rows: [] as DbRow[] };
    const visibleSteps = await this.filterItemsByAcl(
      scope.tenantId, scope.factoryId, scope.userId, 'PROCESS_STEP', steps.rows,
    );

    const toOption = (type: Exclude<TargetType, 'BLUEPRINT'>, row: DbRow) => {
      const id = String(row.id);
      const safeText = (value: unknown) => typeof value === 'string' && value.trim() ? value.trim() : '';
      const name = safeText(row.name);
      const sequence = Number(row.sequence_no);
      let label = '';
      let detail = '';
      switch (type) {
        case 'ENTITY':
          label = name;
          detail = safeText(row.entity_type);
          break;
        case 'RELATION':
          label = safeText(row.relation_type);
          break;
        case 'PROCESS':
        case 'EXCEPTION':
          label = name;
          break;
        case 'PROCESS_STEP':
          label = name ? 'Step ' + (Number.isFinite(sequence) && sequence > 0 ? sequence + ' · ' : '') + name : '';
          detail = Number.isFinite(sequence) && sequence > 0 ? 'Sequence ' + sequence : '';
          break;
        case 'RULE':
          label = name;
          detail = safeText(row.rule_type);
          break;
        case 'TERM':
          label = safeText(row.term);
          detail = safeText(row.canonical_term);
          break;
      }
      const state = safeText(row.state);
      return {
        id,
        targetType: type,
        label: label || type.replaceAll('_', ' ') + ' target ' + id.slice(0, 8).toUpperCase(),
        ...(detail ? { detail } : {}),
        ...(state ? { state } : {}),
      };
    };

    const items = [
      { id: blueprintId, targetType: 'BLUEPRINT', label: 'Active factory blueprint', detail: 'Current active blueprint', state: 'ACTIVE' },
      ...visibleEntities.slice(0, 1000).map((row) => toOption('ENTITY', row as DbRow)),
      ...visibleRelationsWithVisibleEndpoints.slice(0, 1000).map((row) => toOption('RELATION', row as DbRow)),
      ...visibleProcesses.slice(0, 1000).map((row) => toOption('PROCESS', row as DbRow)),
      ...visibleSteps.slice(0, 1000).map((row) => toOption('PROCESS_STEP', row as DbRow)),
      ...visibleRules.slice(0, 1000).map((row) => toOption('RULE', row as DbRow)),
      ...visibleTerms.slice(0, 1000).map((row) => toOption('TERM', row as DbRow)),
      ...visibleExceptions.slice(0, 1000).map((row) => toOption('EXCEPTION', row as DbRow)),
    ].sort((a, b) => a.targetType.localeCompare(b.targetType) || a.label.localeCompare(b.label));
    const truncated = [entities, relations, processes, rules, terms, exceptions, steps]
      .some((result) => result.rows.length > 1000);
    return { items, total: items.length, truncated };
  }

  async listAccess(tenantId: string, factoryId: string) {
    this.validateReadScope(tenantId, factoryId);
    const result = await this.database.query<DbRow>(
      `SELECT a.id::text AS id, a.role_id::text AS role_id, r.code AS role_code, r.name AS role_name,
         a.target_type, a.target_id::text AS target_id, a.field_name, a.access_level,
         a.created_by::text AS created_by, a.created_at::text AS created_at
       FROM business_acl a
       INNER JOIN roles r ON r.id=a.role_id AND r.tenant_id=a.tenant_id
       WHERE a.tenant_id=$1 AND a.factory_id=$2
       ORDER BY a.target_type, a.target_id, a.role_id, a.field_name NULLS FIRST, a.access_level`,
      [tenantId, factoryId], { tenantId },
    );
    return result.rows;
  }

  async grantAccess(scope: Scope, dto: GrantCbbAccessDto) {
    this.validateScope(scope);
    this.validateTargetType(dto.target_type);
    this.uuid(dto.role_id, 'role_id');
    this.uuid(dto.target_id, 'target_id');
    const accessLevel = String(dto.access_level).toUpperCase();
    if (!ACCESS_LEVELS.includes(accessLevel as (typeof ACCESS_LEVELS)[number])) {
      throw new BadRequestException('Unsupported CBB access level');
    }
    const fieldName = dto.field_name?.trim() || null;
    const result = await this.database.transaction(
      { tenantId: scope.tenantId, userId: scope.userId },
      async (client: PoolClient) => {
        const blueprint = await this.currentBlueprint(client, scope, true);
        const role = await client.query<DbRow>(
          'SELECT id FROM roles WHERE id=$1 AND tenant_id=$2 FOR SHARE',
          [dto.role_id, scope.tenantId],
        );
        if (!role.rows[0]) throw new NotFoundException('Role was not found in this tenant');
        await this.assertTarget(client, scope, dto.target_type, dto.target_id, blueprint.id, blueprint.current_version_id);
        await client.query(
          'SELECT pg_advisory_xact_lock(hashtextextended($1,0))',
          [`cbb-acl-target:${scope.tenantId}:${scope.factoryId}:${dto.target_type}:${dto.target_id}`],
        );
        await client.query(
          'SELECT pg_advisory_xact_lock(hashtextextended($1,0))',
          [`cbb-acl:${scope.tenantId}:${scope.factoryId}:${dto.role_id}:${dto.target_type}:${dto.target_id}:${fieldName ?? '*'}`],
        );
        await client.query(
          `DELETE FROM business_acl WHERE tenant_id=$1 AND factory_id=$2 AND role_id=$3
             AND target_type=$4 AND target_id=$5 AND field_name IS NOT DISTINCT FROM $6`,
          [scope.tenantId, scope.factoryId, dto.role_id, dto.target_type, dto.target_id, fieldName],
        );
        const inserted = await client.query<DbRow>(
          `INSERT INTO business_acl
             (tenant_id, factory_id, role_id, target_type, target_id, field_name, access_level, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
           RETURNING id::text AS id, role_id::text AS role_id, target_type, target_id::text AS target_id,
             field_name, access_level, created_by::text AS created_by, created_at::text AS created_at`,
          [scope.tenantId, scope.factoryId, dto.role_id, dto.target_type, dto.target_id, fieldName, accessLevel, scope.userId],
        );
        const row = inserted.rows[0];
        if (!row) throw new Error('CBB_ACCESS_GRANT_INSERT_FAILED');
        await this.auditService.recordWithClient(client, {
          tenantId: scope.tenantId, factoryId: scope.factoryId, actorUserId: scope.userId,
          eventType: 'CBB_ACCESS_CONTROL', action: 'GRANT_ACCESS', resourceType: 'BUSINESS_ACL',
          resourceId: String(row.id),
          payload: { roleId: dto.role_id, targetType: dto.target_type, targetId: dto.target_id,
            fieldName, accessLevel },
        });
        return row;
      },
    );
    return result;
  }

  async revokeAccess(scope: Scope, aclId: string) {
    this.validateScope(scope);
    this.uuid(aclId, 'aclId');
    return this.database.transaction({ tenantId: scope.tenantId, userId: scope.userId }, async (client: PoolClient) => {
      // Resolve the lock key before taking a row lock. ACL mutations and transactional
      // write-authorization checks take the same target lock before locking grant rows.
      const identity = await client.query<DbRow>(
        `SELECT target_type, target_id::text AS target_id FROM business_acl
         WHERE id=$1 AND tenant_id=$2 AND factory_id=$3`,
        [aclId, scope.tenantId, scope.factoryId],
      );
      const target = identity.rows[0];
      if (!target) throw new NotFoundException('CBB access grant was not found in this factory');
      await client.query(
        'SELECT pg_advisory_xact_lock(hashtextextended($1,0))',
        [`cbb-acl-target:${scope.tenantId}:${scope.factoryId}:${String(target.target_type)}:${String(target.target_id)}`],
      );
      const found = await client.query<DbRow>(
        `SELECT id::text AS id, role_id::text AS role_id, target_type, target_id::text AS target_id,
           field_name, access_level FROM business_acl
         WHERE id=$1 AND tenant_id=$2 AND factory_id=$3 FOR UPDATE`,
        [aclId, scope.tenantId, scope.factoryId],
      );
      const row = found.rows[0];
      if (!row) throw new NotFoundException('CBB access grant was not found in this factory');
      await client.query('DELETE FROM business_acl WHERE id=$1 AND tenant_id=$2 AND factory_id=$3',
        [aclId, scope.tenantId, scope.factoryId]);
      await this.auditService.recordWithClient(client, {
        tenantId: scope.tenantId, factoryId: scope.factoryId, actorUserId: scope.userId,
        eventType: 'CBB_ACCESS_CONTROL', action: 'REVOKE_ACCESS', resourceType: 'BUSINESS_ACL',
        resourceId: aclId,
        payload: { roleId: row.role_id, targetType: row.target_type, targetId: row.target_id,
          fieldName: row.field_name, accessLevel: row.access_level },
      });
      return { id: aclId, revoked: true };
    });
  }

  async filterBusinessMap(tenantId: string, factoryId: string, userId: string, map: unknown) {
    if (!map || typeof map !== 'object') return map;
    const value = map as Record<string, unknown>;
    const version = value.version && typeof value.version === 'object'
      ? value.version as Record<string, unknown>
      : null;
    if (version && typeof version.id === 'string') {
      const blueprintResult = await this.database.query<DbRow>(
        'SELECT blueprint_id::text AS blueprint_id FROM business_blueprint_versions WHERE id=$1 AND tenant_id=$2 AND factory_id=$3',
        [version.id, tenantId, factoryId], { tenantId },
      );
      const blueprintId = blueprintResult.rows[0]?.blueprint_id ? String(blueprintResult.rows[0].blueprint_id) : null;
      if (blueprintId && !(await this.filterItemsByAcl(tenantId, factoryId, userId, 'BLUEPRINT', [{ id: blueprintId }])).length) {
        return { ...value, nodes: [], edges: [], accessControl: { enforced: true, scope: 'ROLE_AND_TARGET', blueprintVisible: false } };
      }
    }
    const nodes = Array.isArray(value.nodes) ? value.nodes as Array<Record<string, unknown>> : [];
    const edges = Array.isArray(value.edges) ? value.edges as Array<Record<string, unknown>> : [];
    const visibleNodes = await this.filterItemsByAcl(tenantId, factoryId, userId, 'ENTITY', nodes);
    const visibleEdges = await this.filterItemsByAcl(tenantId, factoryId, userId, 'RELATION', edges);
    const ids = new Set(visibleNodes.map((item) => String(item.id)));
    return {
      ...value,
      nodes: visibleNodes,
      edges: visibleEdges.filter((edge) => ids.has(String(edge.fromEntityId)) && ids.has(String(edge.toEntityId))),
      accessControl: { enforced: true, scope: 'ROLE_AND_TARGET' },
    };
  }

  async filterProcessResult(tenantId: string, factoryId: string, userId: string, result: unknown) {
    if (!result) return result;
    const blueprintResult = await this.database.query<DbRow>(
      "SELECT id::text AS id FROM business_blueprints WHERE tenant_id=$1 AND factory_id=$2 AND status='ACTIVE' LIMIT 1",
      [tenantId, factoryId], { tenantId },
    );
    const blueprintId = blueprintResult.rows[0]?.id ? String(blueprintResult.rows[0].id) : null;
    if (blueprintId && !(await this.filterItemsByAcl(tenantId, factoryId, userId, 'BLUEPRINT', [{ id: blueprintId }])).length) {
      if (Array.isArray(result)) return [];
      if (typeof result === 'object') {
        const value = result as Record<string, unknown>;
        if (Array.isArray(value.items)) return { ...value, items: [] };
      }
      return null;
    }
    if (Array.isArray(result)) {
      return this.filterItemsByAcl(tenantId, factoryId, userId, 'PROCESS', result as Array<Record<string, unknown>>);
    }
    if (!result || typeof result !== 'object') return result;
    const value = result as Record<string, unknown>;
    if (Array.isArray(value.items)) {
      return { ...value, items: await this.filterItemsByAcl(tenantId, factoryId, userId, 'PROCESS', value.items as Array<Record<string, unknown>>) };
    }
    if (value.process && typeof value.process === 'object') {
      const processes = await this.filterItemsByAcl(tenantId, factoryId, userId, 'PROCESS', [value.process as Record<string, unknown>]);
      if (!processes.length) return null;
      const steps = Array.isArray(value.steps) ? value.steps as Array<Record<string, unknown>> : [];
      return {
        ...value,
        process: processes[0],
        steps: await this.filterItemsByAcl(tenantId, factoryId, userId, 'PROCESS_STEP', steps),
      };
    }
    if (typeof value.id === 'string' && typeof value.name === 'string') {
      const filtered = await this.filterItemsByAcl(tenantId, factoryId, userId, 'PROCESS', [value]);
      return filtered[0] ?? null;
    }
    return value;
  }

  async listStalenessPolicies(tenantId: string, factoryId: string, userId: string) {
    this.validateReadScope(tenantId, factoryId);
    this.uuid(userId, 'userId');
    if (!(await this.canReadActiveBlueprint(tenantId, factoryId, userId))) return [];
    const result = await this.database.query<DbRow>(
      `WITH target_types(target_type,sort_order) AS (
         VALUES ('ENTITY',1),('RELATION',2),('PROCESS',3),('PROCESS_STEP',4),
                ('RULE',5),('TERM',6),('EXCEPTION',7)
       )
       SELECT t.target_type,
         COALESCE(p.stale_after_days,90) AS stale_after_days,
         COALESCE(p.policy_version,0) AS policy_version,
         (p.id IS NOT NULL) AS configured,
         p.updated_at::text AS updated_at,
         p.updated_by::text AS updated_by
       FROM target_types t
       LEFT JOIN business_cbb_staleness_policies p
         ON p.tenant_id=$1 AND p.factory_id=$2 AND p.target_type=t.target_type
       ORDER BY t.sort_order`,
      [tenantId,factoryId], { tenantId },
    );
    return result.rows;
  }

  async updateStalenessPolicy(scope: Scope, targetType: string, staleAfterDays: number) {
    this.validateScope(scope);
    this.validateStalenessTargetType(targetType);
    if (!Number.isInteger(staleAfterDays) || staleAfterDays < 1 || staleAfterDays > 3650) {
      throw new BadRequestException('stale_after_days must be between 1 and 3650');
    }
    return this.database.transaction({ tenantId: scope.tenantId, userId: scope.userId }, async (client: PoolClient) => {
      const blueprint = await this.currentBlueprint(client, scope, true);
      await this.assertBlueprintOwnerAccessInClient(client, scope, blueprint.id);
      const result = await client.query<DbRow>(
        `INSERT INTO business_cbb_staleness_policies
           (tenant_id,factory_id,target_type,stale_after_days,policy_version,created_by,updated_by)
         VALUES ($1,$2,$3,$4,1,$5,$5)
         ON CONFLICT (tenant_id,factory_id,target_type)
         DO UPDATE SET stale_after_days=EXCLUDED.stale_after_days,
           policy_version=business_cbb_staleness_policies.policy_version+1,
           updated_by=EXCLUDED.updated_by
         WHERE business_cbb_staleness_policies.stale_after_days IS DISTINCT FROM EXCLUDED.stale_after_days
         RETURNING target_type,stale_after_days,policy_version,updated_at::text AS updated_at`,
        [scope.tenantId,scope.factoryId,targetType,staleAfterDays,scope.userId],
      );
      const policy = result.rows[0] ?? (await client.query<DbRow>(
        `SELECT target_type,stale_after_days,policy_version,updated_at::text AS updated_at
         FROM business_cbb_staleness_policies
         WHERE tenant_id=$1 AND factory_id=$2 AND target_type=$3`,
        [scope.tenantId,scope.factoryId,targetType],
      )).rows[0];
      if (!policy) throw new Error('CBB_STALENESS_POLICY_UPSERT_FAILED');
      let supersededOpenReviewCount=0;
      if (result.rows[0]) {
        const superseded=await client.query<DbRow>(
          `UPDATE business_cbb_staleness_reviews
           SET review_status='DISMISSED',review_version=review_version+1,
               reviewed_by=$1,reviewed_at=NOW(),
               review_reason='The freshness policy changed; this review and its owner tasks were superseded by the new policy version.',
               owner_notification_event_id=NULL,owner_notification_status='NOT_REQUESTED'
           WHERE tenant_id=$2 AND factory_id=$3 AND target_type=$4 AND review_status='OPEN'
           RETURNING id::text AS id`,
          [scope.userId,scope.tenantId,scope.factoryId,targetType],
        );
        for(const row of superseded.rows) {
          await this.supersedeOwnerReconfirmationRequests(client,scope,String(row.id),null,
            'The CBB target freshness policy changed; this owner task and any pending notification were superseded.');
        }
        supersededOpenReviewCount=superseded.rows.length;
        await this.auditService.recordWithClient(client, {
          tenantId:scope.tenantId,factoryId:scope.factoryId,actorUserId:scope.userId,
          eventType:'CBB_STALENESS',action:'UPDATE_STALENESS_POLICY',
          resourceType:'CBB_STALENESS_POLICY',resourceId:blueprint.id,
          payload:{targetType,staleAfterDays:Number(policy.stale_after_days),policyVersion:Number(policy.policy_version),
            supersededOpenReviewCount},
        });
      }
      return {...policy,supersededOpenReviewCount};
    });
  }

  async scanStaleness(scope: Scope) {
    this.validateScope(scope);
    const scan = await this.database.transaction({ tenantId: scope.tenantId, userId: scope.userId }, async (client: PoolClient) => {
      const blueprint = await this.currentBlueprint(client, scope, true);
      const readableRoleIds=await this.assertBlueprintReadableInClient(client,scope,blueprint.id);
      const candidates = await client.query<DbRow>(
        `WITH targets AS (
          SELECT 'ENTITY'::text target_type,id target_id,created_at,state::text AS target_state
            FROM business_entities WHERE tenant_id=$1 AND factory_id=$2 AND blueprint_version_id=$3
              AND state IN ('VERIFIED','INFERRED','STALE')
          UNION ALL
          SELECT 'RELATION',id,created_at,state::text FROM business_relations
            WHERE tenant_id=$1 AND factory_id=$2 AND blueprint_version_id=$3
              AND state IN ('VERIFIED','INFERRED','STALE')
          UNION ALL
          SELECT 'PROCESS',id,created_at,state::text FROM business_processes
            WHERE tenant_id=$1 AND factory_id=$2 AND blueprint_version_id=$3
              AND state IN ('VERIFIED','INFERRED','STALE')
          UNION ALL
          SELECT 'PROCESS_STEP',id,created_at,state::text FROM business_process_steps
            WHERE tenant_id=$1 AND factory_id=$2 AND blueprint_version_id=$3
              AND state IN ('VERIFIED','INFERRED','STALE')
          UNION ALL
          SELECT 'RULE',id,created_at,state::text FROM business_rules
            WHERE tenant_id=$1 AND factory_id=$2 AND blueprint_version_id=$3
              AND state IN ('VERIFIED','INFERRED','STALE')
          UNION ALL
          SELECT 'TERM',id,created_at,state::text FROM business_terms
            WHERE tenant_id=$1 AND factory_id=$2 AND blueprint_version_id=$3
              AND state IN ('VERIFIED','INFERRED','STALE')
          UNION ALL
          SELECT 'EXCEPTION',id,created_at,state::text FROM business_exceptions
            WHERE tenant_id=$1 AND factory_id=$2 AND blueprint_version_id=$3
              AND state IN ('VERIFIED','INFERRED','STALE')
        ), accepted_support AS (
          SELECT l.target_type,l.target_id,
            MAX(COALESCE(e.source_timestamp,e.created_at)) AS last_evidence_at
          FROM business_evidence_links l
          JOIN business_evidence e
            ON e.id=l.evidence_id AND e.tenant_id=l.tenant_id AND e.factory_id=l.factory_id
          JOIN business_evidence_review_decisions rd
            ON rd.evidence_id=e.id AND rd.tenant_id=e.tenant_id AND rd.factory_id=e.factory_id
           AND rd.revision_no=e.revision_no AND rd.source_type=e.source_type AND rd.visibility=e.visibility
          WHERE l.tenant_id=$1 AND l.factory_id=$2 AND l.blueprint_id=$4 AND l.blueprint_version_id=$3
            AND l.link_type='SUPPORTS' AND rd.decision='ACCEPT'
            AND rd.source_origin=CASE WHEN e.source_type='RESEARCH_DOCUMENT'
              OR e.metadata->>'origin'='RESEARCH_SOURCE_DOCUMENT'
              THEN 'RESEARCH_SOURCE_DOCUMENT' ELSE 'CBB_SOURCE' END
            AND e.state='PROPOSED'
            AND e.source_key IS NOT NULL AND length(btrim(e.source_key))>0
            AND COALESCE(e.source_timestamp,e.created_at)<=NOW()+INTERVAL '5 minutes'
            AND NOT EXISTS (
              SELECT 1 FROM business_evidence newer
              WHERE newer.tenant_id=e.tenant_id AND newer.factory_id=e.factory_id
                AND newer.source_key=e.source_key AND newer.revision_no>e.revision_no
            )
          GROUP BY l.target_type,l.target_id
        )
        SELECT t.target_type,t.target_id::text AS target_id,t.created_at::text AS created_at,
          t.target_state,a.last_evidence_at::text AS last_evidence_at,
          COALESCE(p.stale_after_days,90)::integer AS stale_threshold_days,
          COALESCE(p.policy_version,0)::integer AS policy_version,
          r.id::text AS prior_review_id,r.review_status AS prior_review_status,
          r.review_version AS prior_review_version,r.last_evidence_at::text AS prior_review_evidence_at,
          COALESCE(r.last_reconfirmed_at::text,NULL) AS last_reconfirmed_at,
          r.owner_notification_event_id::text AS prior_notification_event_id,
          r.owner_notification_status AS prior_notification_status,
          COALESCE(owners.role_ids,ARRAY[]::text[]) AS owner_role_ids
        FROM targets t
        LEFT JOIN accepted_support a ON a.target_type=t.target_type AND a.target_id=t.target_id
        LEFT JOIN business_cbb_staleness_reviews r
          ON r.tenant_id=$1 AND r.factory_id=$2 AND r.blueprint_version_id=$3
         AND r.target_type=t.target_type AND r.target_id=t.target_id
        LEFT JOIN business_cbb_staleness_policies p
          ON p.tenant_id=$1 AND p.factory_id=$2 AND p.target_type=t.target_type
        LEFT JOIN LATERAL (
          SELECT ARRAY_AGG(DISTINCT acl.role_id::text) AS role_ids
          FROM business_acl acl
          JOIN roles ro ON ro.id=acl.role_id AND ro.tenant_id=acl.tenant_id
          WHERE acl.tenant_id=$1 AND acl.factory_id=$2
            AND acl.target_type=t.target_type AND acl.target_id=t.target_id
            AND acl.field_name IS NULL AND acl.access_level='OWNER'
            AND EXISTS (
              SELECT 1 FROM user_roles ur
              JOIN tenant_memberships tm ON tm.id=ur.membership_id
              JOIN users active_owner ON active_owner.id=tm.user_id AND active_owner.status='ACTIVE'
              WHERE ur.role_id=acl.role_id AND tm.tenant_id=$1 AND tm.status='ACTIVE'
                AND (ur.factory_id IS NULL OR ur.factory_id=$2)
            )
        ) owners ON TRUE
        WHERE (
          (
            t.target_state IN ('VERIFIED','INFERRED')
            AND COALESCE(r.review_status,'') <> 'MARKED_STALE'
            AND GREATEST(t.created_at,COALESCE(a.last_evidence_at,t.created_at),
                         COALESCE(r.last_reconfirmed_at,t.created_at))
                < NOW() - (COALESCE(p.stale_after_days,90) * INTERVAL '1 day')
          )
          OR r.review_status='OPEN'
          OR (
            t.target_state='STALE'
            AND r.review_status='MARKED_STALE'
            AND a.last_evidence_at IS NOT NULL
            AND a.last_evidence_at > COALESCE(r.last_evidence_at,t.created_at)
            AND a.last_evidence_at >= NOW() - (COALESCE(p.stale_after_days,90) * INTERVAL '1 day')
            AND a.last_evidence_at <= NOW() + INTERVAL '5 minutes'
          )
        )
        AND (
          r.id IS NULL OR r.review_status='OPEN' OR r.review_status='RECONFIRMED'
          OR (r.review_status='DISMISSED' AND (
            r.last_evidence_at IS DISTINCT FROM a.last_evidence_at
            OR r.stale_threshold_days IS DISTINCT FROM COALESCE(p.stale_after_days,90)
            OR r.last_policy_version IS DISTINCT FROM COALESCE(p.policy_version,0)
          ))
          OR (r.review_status='MARKED_STALE' AND t.target_state='STALE'
            AND a.last_evidence_at IS NOT NULL
            AND a.last_evidence_at > COALESCE(r.last_evidence_at,t.created_at))
        )
        ORDER BY GREATEST(t.created_at,COALESCE(a.last_evidence_at,t.created_at),
                          COALESCE(r.last_reconfirmed_at,t.created_at)),t.target_type,t.target_id`,
        [scope.tenantId,scope.factoryId,blueprint.current_version_id,blueprint.id],
      );

      let refreshedCount = 0;
      let ownerRequestCount = 0;
      let unassignedCount = 0;
      let notificationRequestCount = 0;
      const visibleCandidates: DbRow[] = [];
      for (const candidate of candidates.rows) {
        const candidateType=String(candidate.target_type) as Exclude<TargetType,'BLUEPRINT'>;
        const targetIsVisible=await this.isTargetReadableInClient(
          client,scope,candidateType,String(candidate.target_id),blueprint.current_version_id,readableRoleIds,
        );
        if(!targetIsVisible) continue;
        const reviewResult = await client.query<DbRow>(
          `INSERT INTO business_cbb_staleness_reviews
             (tenant_id,factory_id,blueprint_id,blueprint_version_id,target_type,target_id,last_evidence_at,
              stale_threshold_days,last_policy_version,review_status,created_by,last_scanned_at,owner_notification_status)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'OPEN',$10,NOW(),'PENDING')
           ON CONFLICT (tenant_id,factory_id,blueprint_version_id,target_type,target_id)
           DO UPDATE SET last_evidence_at=EXCLUDED.last_evidence_at,
             stale_threshold_days=EXCLUDED.stale_threshold_days,last_policy_version=EXCLUDED.last_policy_version,
             last_scanned_at=NOW(),
             review_status=CASE
               WHEN business_cbb_staleness_reviews.review_status IN ('RECONFIRMED','DISMISSED')
                 OR (business_cbb_staleness_reviews.review_status='MARKED_STALE'
                   AND business_cbb_staleness_reviews.last_evidence_at IS DISTINCT FROM EXCLUDED.last_evidence_at)
               THEN 'OPEN' ELSE business_cbb_staleness_reviews.review_status END,
             review_version=CASE
               WHEN business_cbb_staleness_reviews.review_status IN ('RECONFIRMED','DISMISSED')
                 OR business_cbb_staleness_reviews.last_evidence_at IS DISTINCT FROM EXCLUDED.last_evidence_at
                 OR business_cbb_staleness_reviews.stale_threshold_days IS DISTINCT FROM EXCLUDED.stale_threshold_days
                 OR business_cbb_staleness_reviews.last_policy_version IS DISTINCT FROM EXCLUDED.last_policy_version
               THEN business_cbb_staleness_reviews.review_version+1
               ELSE business_cbb_staleness_reviews.review_version END,
             reviewed_by=CASE
               WHEN business_cbb_staleness_reviews.review_status IN ('RECONFIRMED','DISMISSED')
                 OR (business_cbb_staleness_reviews.review_status='MARKED_STALE'
                   AND business_cbb_staleness_reviews.last_evidence_at IS DISTINCT FROM EXCLUDED.last_evidence_at)
               THEN NULL ELSE business_cbb_staleness_reviews.reviewed_by END,
             reviewed_at=CASE
               WHEN business_cbb_staleness_reviews.review_status IN ('RECONFIRMED','DISMISSED')
                 OR (business_cbb_staleness_reviews.review_status='MARKED_STALE'
                   AND business_cbb_staleness_reviews.last_evidence_at IS DISTINCT FROM EXCLUDED.last_evidence_at)
               THEN NULL ELSE business_cbb_staleness_reviews.reviewed_at END,
             review_reason=CASE
               WHEN business_cbb_staleness_reviews.review_status IN ('RECONFIRMED','DISMISSED')
                 OR (business_cbb_staleness_reviews.review_status='MARKED_STALE'
                   AND business_cbb_staleness_reviews.last_evidence_at IS DISTINCT FROM EXCLUDED.last_evidence_at)
               THEN NULL ELSE business_cbb_staleness_reviews.review_reason END,
             owner_notification_event_id=CASE
               WHEN business_cbb_staleness_reviews.review_status IN ('RECONFIRMED','DISMISSED')
                 OR business_cbb_staleness_reviews.last_evidence_at IS DISTINCT FROM EXCLUDED.last_evidence_at
                 OR business_cbb_staleness_reviews.stale_threshold_days IS DISTINCT FROM EXCLUDED.stale_threshold_days
                 OR business_cbb_staleness_reviews.last_policy_version IS DISTINCT FROM EXCLUDED.last_policy_version
               THEN NULL ELSE business_cbb_staleness_reviews.owner_notification_event_id END,
             owner_notification_status=CASE
               WHEN business_cbb_staleness_reviews.review_status IN ('RECONFIRMED','DISMISSED')
                 OR business_cbb_staleness_reviews.last_evidence_at IS DISTINCT FROM EXCLUDED.last_evidence_at
                 OR business_cbb_staleness_reviews.stale_threshold_days IS DISTINCT FROM EXCLUDED.stale_threshold_days
                 OR business_cbb_staleness_reviews.last_policy_version IS DISTINCT FROM EXCLUDED.last_policy_version
               THEN 'PENDING'
               WHEN business_cbb_staleness_reviews.owner_notification_event_id IS NULL
                 AND business_cbb_staleness_reviews.owner_notification_status='NOT_REQUESTED'
               THEN 'PENDING' ELSE business_cbb_staleness_reviews.owner_notification_status END,
             reconfirmed_evidence_id=CASE
               WHEN business_cbb_staleness_reviews.review_status IN ('RECONFIRMED','DISMISSED')
                 OR business_cbb_staleness_reviews.last_evidence_at IS DISTINCT FROM EXCLUDED.last_evidence_at
                 OR business_cbb_staleness_reviews.stale_threshold_days IS DISTINCT FROM EXCLUDED.stale_threshold_days
               THEN NULL ELSE business_cbb_staleness_reviews.reconfirmed_evidence_id END,
             reconfirm_proposal_id=CASE
               WHEN business_cbb_staleness_reviews.review_status IN ('RECONFIRMED','DISMISSED')
                 OR business_cbb_staleness_reviews.last_evidence_at IS DISTINCT FROM EXCLUDED.last_evidence_at
                 OR business_cbb_staleness_reviews.stale_threshold_days IS DISTINCT FROM EXCLUDED.stale_threshold_days
               THEN NULL ELSE business_cbb_staleness_reviews.reconfirm_proposal_id END
           RETURNING id::text AS id,review_status,review_version,
             owner_notification_event_id::text AS owner_notification_event_id,owner_notification_status`,
          [scope.tenantId,scope.factoryId,blueprint.id,blueprint.current_version_id,candidate.target_type,
            candidate.target_id,candidate.last_evidence_at,candidate.stale_threshold_days,candidate.policy_version,scope.userId],
        );
        let review = reviewResult.rows[0];
        if (!review) continue;
        refreshedCount += 1;
        const roleIds = Array.isArray(candidate.owner_role_ids) ? candidate.owner_role_ids.map(String) : [];
        const assignments: Array<string|null> = roleIds.length ? roleIds : [null];
        const existingOwnerTasks = await client.query<DbRow>(
          `SELECT owner_role_id::text AS owner_role_id
           FROM business_cbb_owner_reconfirmation_requests
           WHERE tenant_id=$1 AND factory_id=$2 AND staleness_review_id=$3
             AND status IN ('PENDING','UNASSIGNED')
           ORDER BY owner_role_id NULLS FIRST FOR UPDATE`,
          [scope.tenantId,scope.factoryId,review.id],
        );
        const expectedAssignments = assignments.map(roleId=>roleId??'UNASSIGNED').sort();
        const existingAssignments = existingOwnerTasks.rows.map(row=>String(row.owner_role_id??'UNASSIGNED')).sort();
        const ownerAssignmentsChanged = existingAssignments.length>0
          && (expectedAssignments.length!==existingAssignments.length
            || expectedAssignments.some((roleId,index)=>roleId!==existingAssignments[index]));
        const reviewVersionChangedAtUpsert = candidate.prior_review_version !== null
          && candidate.prior_review_version !== undefined
          && Number(review.review_version) > Number(candidate.prior_review_version);
        if(ownerAssignmentsChanged && !reviewVersionChangedAtUpsert && String(review.review_status)==='OPEN') {
          const bumped=await client.query<DbRow>(
            `UPDATE business_cbb_staleness_reviews
             SET review_version=review_version+1,owner_notification_event_id=NULL,
                 owner_notification_status='PENDING',last_scanned_at=NOW()
             WHERE id=$1 AND tenant_id=$2 AND factory_id=$3 AND review_version=$4 AND review_status='OPEN'
             RETURNING id::text AS id,review_status,review_version,owner_notification_event_id::text AS owner_notification_event_id,
               owner_notification_status`,
            [review.id,scope.tenantId,scope.factoryId,review.review_version],
          );
          if(!bumped.rows[0]) throw new ConflictException('CBB owner assignment changed while refreshing the staleness review');
          review=bumped.rows[0];
        }
        const reviewVersionChanged = reviewVersionChangedAtUpsert || ownerAssignmentsChanged;
        if (reviewVersionChanged) {
          await this.supersedeOwnerReconfirmationRequests(client,scope,String(review.id),null,
            ownerAssignmentsChanged
              ? 'The active target OWNER assignment set changed; the previous owner tasks and notification were superseded.'
              : 'New accepted evidence or a changed freshness policy superseded the previous owner request.');
        }
        let targetRequestCount = 0;
        if (String(review.review_status)==='OPEN') {
          for (const roleId of assignments) {
            const status = roleId ? 'PENDING' : 'UNASSIGNED';
            const reason = 'The configured evidence freshness window expired; an accountable owner must add current accepted SUPPORTS evidence and reconfirm this CBB node, or mark it stale.';
            const request = await client.query<DbRow>(
              `INSERT INTO business_cbb_owner_reconfirmation_requests
                 (tenant_id,factory_id,blueprint_id,blueprint_version_id,staleness_review_id,target_type,target_id,
                  owner_role_id,status,request_version,request_reason,last_evidence_at,stale_after_days,requested_by)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,1,$10,$11,$12,$13)
               ON CONFLICT DO NOTHING
               RETURNING id::text AS id,status,request_version`,
              [scope.tenantId,scope.factoryId,blueprint.id,blueprint.current_version_id,review.id,
                candidate.target_type,candidate.target_id,roleId,status,reason,candidate.last_evidence_at,
                candidate.stale_threshold_days,scope.userId],
            );
            if (request.rows[0]) {
              const created = request.rows[0];
              const eventType = status==='PENDING' ? 'REQUESTED' : 'UNASSIGNED';
              await client.query(
                `INSERT INTO business_cbb_owner_reconfirmation_events
                   (tenant_id,factory_id,request_id,event_type,request_version,actor_user_id,reason,metadata)
                 VALUES ($1,$2,$3,$4,1,$5,$6,$7::jsonb)`,
                [scope.tenantId,scope.factoryId,created.id,eventType,scope.userId,reason,
                  JSON.stringify({targetType:candidate.target_type,targetId:candidate.target_id,ownerRoleId:roleId})],
              );
              targetRequestCount += 1;
              ownerRequestCount += 1;
              if (!roleId) unassignedCount += 1;
            }
          }
        }
        if (String(review.review_status)==='OPEN'
            && !review.owner_notification_event_id
            && String(review.owner_notification_status)==='PENDING') {
          const event = await client.query<DbRow>(
            `INSERT INTO outbox_events
               (tenant_id,factory_id,aggregate_type,aggregate_id,event_type,event_version,payload)
             VALUES ($1,$2,'CBB_STALENESS_REVIEW',$3,'CBB.STALENESS_RECONFIRM_REQUESTED',1,$4::jsonb)
             RETURNING id::text AS event_id`,
            [scope.tenantId,scope.factoryId,candidate.target_id,JSON.stringify({
              staleness_review_id:String(review.id),
              blueprint_id:String(blueprint.id),
              blueprint_version_id:String(blueprint.current_version_id),
              target_type:String(candidate.target_type),
              target_id:String(candidate.target_id),
              review_version:Number(review.review_version),
              threshold_days:Number(candidate.stale_threshold_days),
              last_evidence_at:candidate.last_evidence_at,
            })],
          );
          const eventId=event.rows[0]?.event_id;
          if(!eventId) throw new Error('CBB_STALENESS_RECONFIRM_OUTBOX_INSERT_FAILED');
          const bound=await client.query<DbRow>(
            `UPDATE business_cbb_staleness_reviews
             SET owner_notification_event_id=$1::uuid,owner_notification_status='PENDING'
             WHERE id=$2::uuid AND tenant_id=$3::uuid AND factory_id=$4::uuid
               AND review_version=$5 AND review_status='OPEN' AND owner_notification_event_id IS NULL
             RETURNING id::text AS id`,
            [eventId,review.id,scope.tenantId,scope.factoryId,review.review_version],
          );
          if(!bound.rows[0]) throw new ConflictException('CBB staleness review changed before its notification was bound');
          notificationRequestCount += 1;
        }
        visibleCandidates.push({...candidate,review_id:review.id,review_status:review.review_status,
          review_version:review.review_version,owner_request_count:targetRequestCount});
      }

      await this.auditService.recordWithClient(client, {
        tenantId:scope.tenantId,factoryId:scope.factoryId,actorUserId:scope.userId,
        eventType:'CBB_STALENESS',action:'SCAN_STALE_EVIDENCE',
        resourceType:'CBB_BLUEPRINT_VERSION',resourceId:blueprint.current_version_id,
        payload:{candidateCount:candidates.rows.length,refreshedCount,ownerRequestCount,unassignedCount,notificationRequestCount},
      });
      return { blueprintVersionId:blueprint.current_version_id,candidates:visibleCandidates,
        candidateCount:visibleCandidates.length,refreshedCount,ownerRequestCount,unassignedCount,notificationRequestCount };
    });

    if (!(await this.canReadActiveBlueprint(scope.tenantId,scope.factoryId,scope.userId))) {
      return {...scan,candidates:[],candidateCount:0,refreshedCount:0,ownerRequestCount:0,unassignedCount:0,notificationRequestCount:0};
    }
    const visible = await this.filterTargetRowsByAcl(scope.tenantId,scope.factoryId,scope.userId,scan.candidates);
    const visibleRequests = visible.reduce((count,row)=>count+Number(row.owner_request_count??0),0);
    const visibleUnassigned = visible.filter(row=>Number(row.owner_request_count??0)>0).reduce((count,row)=>count+(Array.isArray(row.owner_role_ids)&&row.owner_role_ids.length===0?1:0),0);
    return {...scan,candidates:visible.map(row=>{
      const {owner_role_ids: _ownerRoleIds, owner_request_count: _ownerRequestCount, ...safe}=row;
      return safe;
    }),candidateCount:visible.length,refreshedCount:visible.length,ownerRequestCount:visibleRequests,unassignedCount:visibleUnassigned};
  }

  async listStaleness(
    tenantId: string,
    factoryId: string,
    userId: string,
    status?: 'OPEN' | 'MARKED_STALE' | 'RECONFIRMED' | 'DISMISSED',
  ) {
    this.validateReadScope(tenantId,factoryId);
    this.uuid(userId,'userId');
    if (!(await this.canReadActiveBlueprint(tenantId,factoryId,userId))) return [];
    const rows = await this.database.query<DbRow>(
      `SELECT id::text AS id,blueprint_id::text AS blueprint_id,blueprint_version_id::text AS blueprint_version_id,
         target_type,target_id::text AS target_id,last_evidence_at::text AS last_evidence_at,
         stale_threshold_days,last_policy_version,last_reconfirmed_at::text AS last_reconfirmed_at,
         review_status,review_version,reviewed_by::text AS reviewed_by,reviewed_at::text AS reviewed_at,
         review_reason,last_scanned_at::text AS last_scanned_at
       FROM business_cbb_staleness_reviews
       WHERE tenant_id=$1 AND factory_id=$2 AND ($3::text IS NULL OR review_status=$3)
       ORDER BY CASE WHEN review_status='OPEN' THEN 0 ELSE 1 END,last_scanned_at DESC,id DESC LIMIT 500`,
      [tenantId,factoryId,status??null],{tenantId},
    );
    return this.filterTargetRowsByAcl(tenantId,factoryId,userId,rows.rows);
  }


  async listStalenessReviewHistory(
    tenantId: string,
    factoryId: string,
    userId: string,
    reviewId: string,
    options: { limit?: number; offset?: number } = {},
  ) {
    this.validateReadScope(tenantId, factoryId);
    this.uuid(userId, 'userId');
    this.uuid(reviewId, 'reviewId');
    const limit = options.limit ?? 50;
    const offset = options.offset ?? 0;
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      throw new BadRequestException('Staleness history page limit must be between 1 and 100');
    }
    if (!Number.isInteger(offset) || offset < 0 || offset > 10000) {
      throw new BadRequestException('Staleness history page offset must be between 0 and 10000');
    }
    if (!(await this.canReadActiveBlueprint(tenantId, factoryId, userId))) {
      throw new NotFoundException('CBB blueprint was not found or is not visible to this role');
    }

    const reviewResult = await this.database.query<DbRow>(
      `SELECT sr.id::text AS id,sr.blueprint_id::text AS blueprint_id,
         sr.blueprint_version_id::text AS blueprint_version_id,
         sr.target_type,sr.target_id::text AS target_id
       FROM business_cbb_staleness_reviews sr
       INNER JOIN business_blueprints b
         ON b.id=sr.blueprint_id AND b.tenant_id=sr.tenant_id
        AND b.factory_id=sr.factory_id AND b.status='ACTIVE'
        AND b.current_version_id=sr.blueprint_version_id
       WHERE sr.id=$1 AND sr.tenant_id=$2 AND sr.factory_id=$3
       LIMIT 1`,
      [reviewId, tenantId, factoryId],
      { tenantId },
    );
    const review = reviewResult.rows[0];
    if (!review) {
      throw new NotFoundException('CBB staleness review was not found in this active factory blueprint');
    }
    const visibleReviews = await this.filterTargetRowsByAcl(
      tenantId, factoryId, userId, [review],
    );
    if (!visibleReviews.length) {
      throw new NotFoundException('CBB staleness review was not found in this active factory blueprint');
    }

    // Never expose the raw JSON snapshot: it contains the full review record.
    // Return only the allow-listed fields required by the audit timeline.
    const historyResult = await this.database.query<DbRow>(
      `SELECT h.id::text AS id,h.review_id::text AS review_id,h.review_version,
         h.action,h.from_status,h.to_status,h.target_type,h.target_id::text AS target_id,
         h.actor_user_id::text AS actor_user_id,h.reason,h.created_at::text AS created_at,
         h.snapshot->>'last_evidence_at' AS last_evidence_at,
         h.snapshot->>'stale_threshold_days' AS stale_threshold_days,
         h.snapshot->>'last_policy_version' AS last_policy_version,
         h.snapshot->>'last_reconfirmed_at' AS last_reconfirmed_at
       FROM business_cbb_staleness_review_history h
       WHERE h.tenant_id=$1 AND h.factory_id=$2 AND h.review_id=$3
       ORDER BY h.review_version DESC,h.created_at DESC,h.id DESC
       LIMIT $4 OFFSET $5`,
      [tenantId, factoryId, reviewId, limit + 1, offset],
      { tenantId },
    );
    return {
      items: historyResult.rows.slice(0, limit),
      limit,
      offset,
      has_more: historyResult.rows.length > limit,
    };
  }

  async listStalenessOwnerInbox(scope: Scope) {
    this.validateScope(scope);
    if (!(await this.canReadActiveBlueprint(scope.tenantId,scope.factoryId,scope.userId))) return [];
    const result = await this.database.query<DbRow>(
      `SELECT req.id::text AS id,req.blueprint_id::text AS blueprint_id,
         req.blueprint_version_id::text AS blueprint_version_id,
         req.staleness_review_id::text AS staleness_review_id,req.target_type,req.target_id::text AS target_id,
         req.owner_role_id::text AS owner_role_id,req.status,req.request_version,req.request_reason,
         req.last_evidence_at::text AS last_evidence_at,req.stale_after_days,
         req.requested_by::text AS requested_by,req.requested_at::text AS requested_at,
         (req.status='PENDING' AND req.requested_by<>$3 AND EXISTS (
           SELECT 1 FROM tenant_memberships tm
           JOIN user_roles ur ON ur.membership_id=tm.id
           JOIN roles r ON r.id=ur.role_id AND r.tenant_id=tm.tenant_id
           JOIN business_acl acl ON acl.role_id=ur.role_id
           WHERE tm.tenant_id=req.tenant_id AND tm.user_id=$3 AND tm.status='ACTIVE'
             AND (ur.factory_id IS NULL OR ur.factory_id=req.factory_id)
             AND ur.role_id=req.owner_role_id
             AND acl.tenant_id=req.tenant_id AND acl.factory_id=req.factory_id
             AND acl.target_type=req.target_type AND acl.target_id=req.target_id
             AND acl.field_name IS NULL AND acl.access_level='OWNER'
         )) AS can_decide
       FROM business_cbb_owner_reconfirmation_requests req
       JOIN business_blueprints b ON b.id=req.blueprint_id AND b.tenant_id=req.tenant_id
         AND b.factory_id=req.factory_id AND b.current_version_id=req.blueprint_version_id AND b.status='ACTIVE'
       JOIN business_cbb_staleness_reviews sr ON sr.id=req.staleness_review_id
         AND sr.tenant_id=req.tenant_id AND sr.factory_id=req.factory_id AND sr.review_status='OPEN'
       WHERE req.tenant_id=$1 AND req.factory_id=$2
         AND (req.status='UNASSIGNED' OR (req.status='PENDING' AND req.requested_by<>$3
           AND EXISTS (
             SELECT 1 FROM tenant_memberships tm JOIN user_roles ur ON ur.membership_id=tm.id
             WHERE tm.tenant_id=req.tenant_id AND tm.user_id=$3 AND tm.status='ACTIVE'
               AND ur.role_id=req.owner_role_id AND (ur.factory_id IS NULL OR ur.factory_id=req.factory_id)
           )))
       ORDER BY CASE req.status WHEN 'PENDING' THEN 0 ELSE 1 END,req.requested_at DESC,req.id DESC
       LIMIT 200`,
      [scope.tenantId,scope.factoryId,scope.userId],{tenantId:scope.tenantId},
    );
    return this.filterTargetRowsByAcl(scope.tenantId,scope.factoryId,scope.userId,result.rows);
  }

  async decideOwnerReconfirmationRequest(scope: Scope, requestId: string, dto: DecideCbbOwnerReconfirmationDto) {
    this.validateScope(scope);
    this.uuid(requestId,'requestId');
    if (!Number.isInteger(dto.expected_request_version) || dto.expected_request_version<1) {
      throw new BadRequestException('expected_request_version must be a positive integer');
    }
    const reason=this.requiredText(dto.reason,'reason',2000);
    if (reason.length<10) throw new BadRequestException('reason must contain at least 10 characters');
    return this.database.transaction({tenantId:scope.tenantId,userId:scope.userId},async(client:PoolClient)=>{
      const blueprint=await this.currentBlueprint(client,scope,true);
      const selected=await client.query<DbRow>(
        `SELECT id::text AS id,blueprint_id::text AS blueprint_id,blueprint_version_id::text AS blueprint_version_id,
           staleness_review_id::text AS staleness_review_id,target_type,target_id::text AS target_id,
           owner_role_id::text AS owner_role_id,requested_by::text AS requested_by,status,request_version,
           last_evidence_at::text AS last_evidence_at,stale_after_days
         FROM business_cbb_owner_reconfirmation_requests
         WHERE id=$1 AND tenant_id=$2 AND factory_id=$3 FOR UPDATE`,
        [requestId,scope.tenantId,scope.factoryId],
      );
      const request=selected.rows[0];
      if(!request) throw new NotFoundException('CBB owner reconfirmation request was not found in this factory');
      if(String(request.status)!=='PENDING'||Number(request.request_version)!==dto.expected_request_version) {
        throw new ConflictException('CBB owner reconfirmation request is no longer pending or its version has changed');
      }
      if(String(request.requested_by)===scope.userId) throw new ForbiddenException('The scanner/requester cannot decide their own reconfirmation request');
      if(String(request.blueprint_id)!==blueprint.id||String(request.blueprint_version_id)!==blueprint.current_version_id) {
        throw new ConflictException('CBB blueprint version advanced; rescan evidence freshness before owner decision');
      }
      const targetType=String(request.target_type) as TargetType;
      const targetId=String(request.target_id);
      this.validateTargetType(targetType);
      await this.assertTarget(client,scope,targetType,targetId,blueprint.id,blueprint.current_version_id);
      await this.assertTargetOwnerAccessInClient(client,scope,targetType,targetId,String(request.owner_role_id??''));
      const review=await client.query<DbRow>(
        `SELECT id::text AS id,review_status,review_version,last_evidence_at::text AS last_evidence_at
         FROM business_cbb_staleness_reviews
         WHERE id=$1 AND tenant_id=$2 AND factory_id=$3 AND blueprint_id=$4 AND blueprint_version_id=$5
         FOR UPDATE`,
        [request.staleness_review_id,scope.tenantId,scope.factoryId,blueprint.id,blueprint.current_version_id],
      );
      if(!review.rows[0]||String(review.rows[0].review_status)!=='OPEN') {
        throw new ConflictException('The related staleness review is no longer open');
      }
      const targetResult=await client.query<DbRow>(
        `SELECT state,created_at::text AS created_at
         FROM ${TARGET_TABLE[targetType as Exclude<TargetType,'BLUEPRINT'>]}
         WHERE id=$1 AND tenant_id=$2 AND factory_id=$3 AND blueprint_version_id=$4
         LIMIT 1 FOR SHARE`,
        [targetId,scope.tenantId,scope.factoryId,blueprint.current_version_id],
      );
      const target=targetResult.rows[0];
      if(!target) throw new NotFoundException('CBB staleness target no longer exists in the active blueprint version');
      let reconfirmedEvidenceId:string|null=null;
      let reconfirmedEvidenceAt:string|null=null;
      let proposalId:string|null=null;
      if(dto.action==='RECONFIRM') {
        await this.evidenceAdmissibilityService.assertCurrentAcceptedSupportingEvidence(client,{
          tenantId:scope.tenantId,factoryId:scope.factoryId,
          blueprintId:blueprint.id,blueprintVersionId:blueprint.current_version_id,
          targetType,targetId,
        });
        const supporting=await client.query<DbRow>(
          `SELECT e.id::text AS evidence_id,COALESCE(e.source_timestamp,e.created_at)::text AS evidence_at
           FROM business_evidence_links l
           JOIN business_evidence e
             ON e.id=l.evidence_id AND e.tenant_id=l.tenant_id AND e.factory_id=l.factory_id
           JOIN business_evidence_review_decisions rd
             ON rd.evidence_id=e.id AND rd.tenant_id=e.tenant_id AND rd.factory_id=e.factory_id
            AND rd.revision_no=e.revision_no AND rd.visibility=e.visibility AND rd.source_type=e.source_type
           WHERE l.tenant_id=$1 AND l.factory_id=$2 AND l.blueprint_id=$3 AND l.blueprint_version_id=$4
             AND l.target_type=$5 AND l.target_id=$6::uuid AND l.link_type='SUPPORTS'
             AND rd.decision='ACCEPT'
             AND rd.source_origin=CASE WHEN e.source_type='RESEARCH_DOCUMENT'
               OR e.metadata->>'origin'='RESEARCH_SOURCE_DOCUMENT'
               THEN 'RESEARCH_SOURCE_DOCUMENT' ELSE 'CBB_SOURCE' END
             AND e.state='PROPOSED'
             AND e.source_key IS NOT NULL AND length(btrim(e.source_key))>0
             AND COALESCE(e.source_timestamp,e.created_at)>COALESCE($7::timestamptz,$8::timestamptz)
             AND COALESCE(e.source_timestamp,e.created_at)>=NOW()-($9::integer*INTERVAL '1 day')
             AND COALESCE(e.source_timestamp,e.created_at)<=NOW()+INTERVAL '5 minutes'
             AND NOT EXISTS (
               SELECT 1 FROM business_evidence newer
               WHERE newer.tenant_id=e.tenant_id AND newer.factory_id=e.factory_id
                 AND newer.source_key=e.source_key AND newer.revision_no>e.revision_no
             )
           ORDER BY COALESCE(e.source_timestamp,e.created_at) DESC,e.created_at DESC,e.id DESC
           LIMIT 1 FOR SHARE OF e`,
          [scope.tenantId,scope.factoryId,blueprint.id,blueprint.current_version_id,
            targetType,targetId,request.last_evidence_at??review.rows[0]?.last_evidence_at,
            target.created_at,Number(request.stale_after_days)],
        );
        if(!supporting.rows[0]) {
          throw new ConflictException({
            code:'CBB_STALENESS_RECONFIRM_REQUIRES_NEW_ACCEPTED_SUPPORT',
            message:'Owner reconfirmation requires newer, latest-revision SUPPORTS evidence with an independent ACCEPT decision inside the configured freshness window',
          });
        }
        reconfirmedEvidenceId=String(supporting.rows[0].evidence_id);
        reconfirmedEvidenceAt=String(supporting.rows[0].evidence_at);
        if(String(target.state)==='STALE') {
          const proposal=await client.query<DbRow>(
            `INSERT INTO business_change_proposals
               (tenant_id,factory_id,blueprint_id,source_version_id,target_type,target_id,proposal_type,
                proposed_state,proposed_payload,status,reason,requested_by)
             VALUES ($1,$2,$3,$4,$5,$6,'SET_STATE','VERIFIED',$7::jsonb,'PENDING',$8,$9)
             RETURNING id::text AS id`,
            [scope.tenantId,scope.factoryId,blueprint.id,blueprint.current_version_id,targetType,targetId,
              JSON.stringify({state:'VERIFIED',stalenessReviewId:String(review.rows[0].id),
                evidenceId:reconfirmedEvidenceId,sourceTimestamp:reconfirmedEvidenceAt}),reason,scope.userId],
          );
          proposalId=proposal.rows[0]?.id?String(proposal.rows[0].id):null;
          if(!proposalId) throw new Error('CBB_STALENESS_RECONFIRM_PROPOSAL_FAILED');
        }
      }
      if(dto.action==='MARK_STALE' && String(target.state)!=='STALE') {
        const proposal=await client.query<DbRow>(
          `INSERT INTO business_change_proposals
             (tenant_id,factory_id,blueprint_id,source_version_id,target_type,target_id,proposal_type,
              proposed_state,proposed_payload,status,reason,requested_by)
           VALUES ($1,$2,$3,$4,$5,$6,'SET_STATE','STALE',$7::jsonb,'PENDING',$8,$9)
           RETURNING id::text AS id`,
          [scope.tenantId,scope.factoryId,blueprint.id,blueprint.current_version_id,targetType,targetId,
            JSON.stringify({state:'STALE',stalenessReviewId:String(review.rows[0].id),lastEvidenceAt:review.rows[0].last_evidence_at}),
            reason,scope.userId],
        );
        proposalId=proposal.rows[0]?String(proposal.rows[0].id):null;
        if(!proposalId) throw new Error('CBB_OWNER_STALENESS_PROPOSAL_FAILED');
      }
      const nextStatus=dto.action==='RECONFIRM'?'RECONFIRMED':'MARKED_STALE';
      const updatedReview=await client.query<DbRow>(
        `UPDATE business_cbb_staleness_reviews
         SET review_status=$1,review_version=review_version+1,reviewed_by=$2,reviewed_at=NOW(),
             review_reason=$3,
             owner_notification_event_id=CASE WHEN owner_notification_status='PENDING' THEN NULL ELSE owner_notification_event_id END,
             owner_notification_status=CASE WHEN owner_notification_status='PENDING' THEN 'NOT_REQUESTED' ELSE owner_notification_status END,
             last_reconfirmed_at=CASE WHEN $1='RECONFIRMED' THEN NOW() ELSE last_reconfirmed_at END,
             last_evidence_at=CASE WHEN $1='RECONFIRMED' THEN $7::timestamptz ELSE last_evidence_at END,
             reconfirmed_evidence_id=CASE WHEN $1='RECONFIRMED' THEN $8::uuid ELSE NULL END,
             reconfirm_proposal_id=CASE WHEN $1='RECONFIRMED' THEN $9::uuid ELSE NULL END
         WHERE id=$4 AND tenant_id=$5 AND factory_id=$6 AND review_status='OPEN'
         RETURNING id::text AS id,review_status,review_version,last_reconfirmed_at::text AS last_reconfirmed_at,
           reconfirmed_evidence_id::text AS reconfirmed_evidence_id,reconfirm_proposal_id::text AS reconfirm_proposal_id`,
        [nextStatus,scope.userId,reason,review.rows[0].id,scope.tenantId,scope.factoryId,
          reconfirmedEvidenceAt,reconfirmedEvidenceId,proposalId],
      );
      if(!updatedReview.rows[0]) throw new ConflictException('Staleness review changed before owner decision');
      const updatedRequest=await client.query<DbRow>(
        `UPDATE business_cbb_owner_reconfirmation_requests
         SET status=$1,request_version=2,decided_by=$2,decided_at=clock_timestamp(),decision_reason=$3
         WHERE id=$4 AND tenant_id=$5 AND factory_id=$6 AND status='PENDING' AND request_version=$7
         RETURNING id::text AS id,status,request_version`,
        [nextStatus,scope.userId,reason,requestId,scope.tenantId,scope.factoryId,dto.expected_request_version],
      );
      if(!updatedRequest.rows[0]) throw new ConflictException('Owner reconfirmation request changed before decision');
      await client.query(
        `INSERT INTO business_cbb_owner_reconfirmation_events
           (tenant_id,factory_id,request_id,event_type,request_version,actor_user_id,reason,metadata)
         VALUES ($1,$2,$3,$4,2,$5,$6,$7::jsonb)`,
        [scope.tenantId,scope.factoryId,requestId,nextStatus,scope.userId,reason,
          JSON.stringify({targetType,targetId,proposalId,evidenceId:reconfirmedEvidenceId,evidenceAt:reconfirmedEvidenceAt,reviewVersion:Number(updatedReview.rows[0].review_version)})],
      );
      await this.supersedeOwnerReconfirmationRequests(client,scope,String(review.rows[0].id),requestId,
        'Another active owner completed the reconfirmation decision for this CBB node.');
      await this.auditService.recordWithClient(client,{
        tenantId:scope.tenantId,factoryId:scope.factoryId,actorUserId:scope.userId,
        eventType:'CBB_STALENESS',action:'OWNER_'+nextStatus,resourceType:'CBB_OWNER_RECONFIRMATION_REQUEST',
        resourceId:requestId,payload:{targetType,targetId,proposalId,evidenceId:reconfirmedEvidenceId,evidenceAt:reconfirmedEvidenceAt,reviewVersion:Number(updatedReview.rows[0].review_version),reason},
      });
      return {...updatedRequest.rows[0],review:updatedReview.rows[0],proposalId};
    });
  }

  async decideStaleness(scope: Scope, reviewId: string, dto: DecideCbbStalenessDto) {
    this.validateScope(scope);
    this.uuid(reviewId,'reviewId');
    const reason=this.requiredText(dto.reason,'reason',2000);
    if(reason.length<10) throw new BadRequestException('reason must contain at least 10 characters');
    if(!Number.isInteger(dto.expected_version)||dto.expected_version<1) throw new BadRequestException('expected_version must be positive');
    return this.database.transaction({tenantId:scope.tenantId,userId:scope.userId},async(client:PoolClient)=>{
      const selected=await client.query<DbRow>(
        `SELECT id::text AS id,blueprint_id::text AS blueprint_id,blueprint_version_id::text AS blueprint_version_id,
           target_type,target_id::text AS target_id,review_status,review_version,last_evidence_at::text AS last_evidence_at
         FROM business_cbb_staleness_reviews WHERE id=$1 AND tenant_id=$2 AND factory_id=$3 FOR UPDATE`,
        [reviewId,scope.tenantId,scope.factoryId],
      );
      const review=selected.rows[0];
      if(!review) throw new NotFoundException('CBB staleness review was not found in this factory');
      const blueprint=await this.currentBlueprint(client,scope,true);
      if(blueprint.id!==String(review.blueprint_id)||blueprint.current_version_id!==String(review.blueprint_version_id)) {
        throw new ConflictException({code:'CBB_STALENESS_SOURCE_VERSION_ADVANCED',message:'Rescan staleness against the active CBB blueprint version before deciding this review'});
      }
      await this.assertBlueprintReadableInClient(client,scope,blueprint.id);
      if(Number(review.review_version)!==dto.expected_version) throw new ConflictException({code:'CBB_STALENESS_VERSION_MISMATCH',currentVersion:Number(review.review_version)});
      if(String(review.review_status)!=='OPEN') throw new ConflictException('Only open staleness reviews may be decided');
      const targetType=String(review.target_type) as TargetType;
      await this.assertTargetWriteAccessInClient(client,scope,targetType,String(review.target_id),dto.action==='MARK_STALE'?['state']:[]);
      let proposalId:string|null=null;
      if(dto.action==='MARK_STALE') {
        const proposal=await client.query<DbRow>(
          `INSERT INTO business_change_proposals
             (tenant_id,factory_id,blueprint_id,source_version_id,target_type,target_id,proposal_type,
              proposed_state,proposed_payload,status,reason,requested_by)
           VALUES ($1,$2,$3,$4,$5,$6,'SET_STATE','STALE',$7::jsonb,'PENDING',$8,$9)
           RETURNING id::text AS id`,
          [scope.tenantId,scope.factoryId,review.blueprint_id,review.blueprint_version_id,targetType,review.target_id,
            JSON.stringify({state:'STALE',stalenessReviewId:reviewId,lastEvidenceAt:review.last_evidence_at}),reason,scope.userId],
        );
        proposalId=proposal.rows[0]?String(proposal.rows[0].id):null;
        if(!proposalId) throw new Error('CBB_STALENESS_CHANGE_PROPOSAL_FAILED');
      }
      const status=dto.action==='MARK_STALE'?'MARKED_STALE':'DISMISSED';
      const updated=await client.query<DbRow>(
        `UPDATE business_cbb_staleness_reviews SET review_status=$1,review_version=review_version+1,
           reviewed_by=$2,reviewed_at=NOW(),review_reason=$3,
           owner_notification_event_id=CASE WHEN owner_notification_status='PENDING' THEN NULL ELSE owner_notification_event_id END,
           owner_notification_status=CASE WHEN owner_notification_status='PENDING' THEN 'NOT_REQUESTED' ELSE owner_notification_status END
         WHERE id=$4 AND tenant_id=$5 AND factory_id=$6 AND review_status='OPEN' AND review_version=$7
         RETURNING id::text AS id,review_status,review_version,reviewed_at::text AS reviewed_at`,
        [status,scope.userId,reason,reviewId,scope.tenantId,scope.factoryId,dto.expected_version],
      );
      if(!updated.rows[0]) throw new ConflictException('Staleness review changed before the decision could be committed');
      const supersededCount=await this.supersedeOwnerReconfirmationRequests(client,scope,reviewId,null,
        'The reviewer closed this stale-evidence review; outstanding owner tasks are no longer actionable.');
      await this.auditService.recordWithClient(client,{
        tenantId:scope.tenantId,factoryId:scope.factoryId,actorUserId:scope.userId,
        eventType:'CBB_STALENESS',action:dto.action,resourceType:'CBB_STALENESS_REVIEW',resourceId:reviewId,
        payload:{status,proposalId,reason,version:Number(updated.rows[0].review_version),supersededOwnerRequests:supersededCount},
      });
      return {...updated.rows[0],proposalId,supersededOwnerRequests:supersededCount};
    });
  }

  private async supersedeOwnerReconfirmationRequests(
    client:PoolClient,scope:Scope,reviewId:string,exceptRequestId:string|null,reason:string,
  ):Promise<number> {
    const superseded=await client.query<DbRow>(
      `UPDATE business_cbb_owner_reconfirmation_requests
       SET status='SUPERSEDED',request_version=2,decided_by=$1,decided_at=clock_timestamp(),decision_reason=$2
       WHERE tenant_id=$3 AND factory_id=$4 AND staleness_review_id=$5
         AND status IN ('PENDING','UNASSIGNED') AND ($6::uuid IS NULL OR id<>$6::uuid)
       RETURNING id::text AS id`,
      [scope.userId,reason,scope.tenantId,scope.factoryId,reviewId,exceptRequestId],
    );
    for(const row of superseded.rows) {
      await client.query(
        `INSERT INTO business_cbb_owner_reconfirmation_events
           (tenant_id,factory_id,request_id,event_type,request_version,actor_user_id,reason,metadata)
         VALUES ($1,$2,$3,'SUPERSEDED',2,$4,$5,'{}'::jsonb)`,
        [scope.tenantId,scope.factoryId,row.id,scope.userId,reason],
      );
    }
    return superseded.rows.length;
  }

  private validateStalenessTargetType(value:string):asserts value is Exclude<TargetType,'BLUEPRINT'> {
    if(!['ENTITY','RELATION','PROCESS','PROCESS_STEP','RULE','TERM','EXCEPTION'].includes(value)) {
      throw new BadRequestException('Unsupported CBB staleness target type');
    }
  }

    async listTerminology(tenantId: string, factoryId: string, userId: string, search?: string) {
    this.validateReadScope(tenantId, factoryId);
    this.uuid(userId, 'userId');
    const blueprint = await this.database.query<DbRow>(
      `SELECT b.id::text AS blueprint_id,b.current_version_id::text AS version_id FROM business_blueprints b
       WHERE b.tenant_id=$1 AND b.factory_id=$2 AND b.status='ACTIVE' LIMIT 1`,
      [tenantId, factoryId], { tenantId },
    );
    const blueprintId = blueprint.rows[0]?.blueprint_id ? String(blueprint.rows[0].blueprint_id) : null;
    const versionId = blueprint.rows[0]?.version_id ? String(blueprint.rows[0].version_id) : null;
    if (!blueprintId || !versionId ||
        !(await this.filterItemsByAcl(tenantId, factoryId, userId, 'BLUEPRINT', [{ id: blueprintId }])).length) {
      return { canonicalTerms: [], aliases: [] };
    }

    const termRows = await this.database.query<DbRow>(
      `SELECT id::text AS id,term,canonical_term,language_code,source_system,state,confidence,metadata
       FROM business_terms WHERE tenant_id=$1 AND factory_id=$2 AND blueprint_version_id=$3
         AND ($4::text IS NULL OR term ILIKE '%' || $4 || '%' OR canonical_term ILIKE '%' || $4 || '%')
       ORDER BY lower(canonical_term),lower(term) LIMIT 500`,
      [tenantId, factoryId, versionId, search?.trim() || null], { tenantId },
    );
    const canonicalTerms = await this.filterItemsByAcl(
      tenantId, factoryId, userId, 'TERM', termRows.rows as Array<Record<string, unknown>>,
    );
    const aliasResult = await this.database.query<DbRow>(
      `SELECT id::text AS id,alias,canonical_term,language_code,source_system,state,metadata,
         version,created_by::text AS created_by,updated_by::text AS updated_by,created_at::text AS created_at,
         updated_at::text AS updated_at
       FROM business_terminology_aliases WHERE tenant_id=$1 AND factory_id=$2
         AND ($3::text IS NULL OR alias ILIKE '%' || $3 || '%' OR canonical_term ILIKE '%' || $3 || '%')
       ORDER BY lower(canonical_term),lower(alias),source_system NULLS FIRST,language_code NULLS FIRST LIMIT 500`,
      [tenantId, factoryId, search?.trim() || null], { tenantId },
    );
    const aliases = await this.filterTerminologyAliasesByAcl(
      tenantId, factoryId, userId, versionId, aliasResult.rows,
    );
    return { blueprintVersionId: versionId, canonicalTerms, aliases };
  }

  async createTerminologyAlias(scope: Scope, dto: CreateCbbTerminologyAliasDto) {
    this.validateScope(scope);
    const alias = this.requiredText(dto.alias, 'alias', 300).normalize('NFKC');
    const canonical = this.requiredText(dto.canonical_term, 'canonical_term', 300).normalize('NFKC');
    if (alias.toLocaleLowerCase() === canonical.toLocaleLowerCase()) {
      throw new BadRequestException('Alias must differ from its canonical term');
    }
    const languageCode = dto.language_code?.trim().normalize('NFKC').toLocaleLowerCase() || null;
    const sourceSystem = dto.source_system?.trim().normalize('NFKC') || null;
    const metadata = dto.metadata ?? {};
    if (Buffer.byteLength(JSON.stringify(metadata), 'utf8') > 8192) {
      throw new BadRequestException('Terminology metadata cannot exceed 8 KiB');
    }
    return this.database.transaction({ tenantId: scope.tenantId, userId: scope.userId }, async (client: PoolClient) => {
      const blueprint = await this.currentBlueprint(client, scope, true);
      const canonicalFound = await client.query<DbRow>(
        `SELECT id::text AS id,canonical_term FROM business_terms WHERE tenant_id=$1 AND factory_id=$2
           AND blueprint_version_id=$3 AND lower(canonical_term)=lower($4)
           AND state IN ('VERIFIED','INFERRED') LIMIT 1`,
        [scope.tenantId, scope.factoryId, blueprint.current_version_id, canonical],
      );
      if (!canonicalFound.rows[0]) throw new NotFoundException('Canonical term must exist in the current CBB dictionary');
      await this.assertTargetWriteAccessInClient(client, scope, 'TERM', String(canonicalFound.rows[0].id), ['canonical_term']);

      const conflictingCanonical = await client.query<DbRow>(
        `SELECT canonical_term FROM business_terms WHERE tenant_id=$1 AND factory_id=$2
           AND blueprint_version_id=$3 AND lower(term)=lower($4) AND lower(canonical_term)<>lower($5)
           AND ($6::text IS NULL OR source_system IS NULL OR lower(source_system)=lower($6))
           AND ($7::text IS NULL OR language_code IS NULL OR lower(language_code)=lower($7)) LIMIT 1`,
        [scope.tenantId, scope.factoryId, blueprint.current_version_id, alias, canonical, sourceSystem, languageCode],
      );
      if (conflictingCanonical.rows[0]) {
        throw new ConflictException({
          code: 'CBB_TERMINOLOGY_CANONICAL_CONFLICT',
          existingCanonicalTerm: conflictingCanonical.rows[0].canonical_term,
        });
      }

      // A source/language-qualified alias is a separate dictionary entry. Serialize
      // the exact uniqueness key so concurrent imports cannot create duplicate mappings.
      await client.query(
        'SELECT pg_advisory_xact_lock(hashtextextended($1,0))',
        [`cbb-terminology:${scope.tenantId}:${scope.factoryId}:${alias.toLocaleLowerCase()}:${languageCode ?? '*'}:${sourceSystem?.toLocaleLowerCase() ?? '*'}`],
      );
      const foundAlias = await client.query<DbRow>(
        `SELECT id::text AS id,canonical_term FROM business_terminology_aliases
         WHERE tenant_id=$1 AND factory_id=$2 AND lower(alias)=lower($3)
           AND COALESCE(lower(language_code),'')=COALESCE(lower($4),'')
           AND COALESCE(lower(source_system),'')=COALESCE(lower($5),'') FOR UPDATE`,
        [scope.tenantId, scope.factoryId, alias, languageCode, sourceSystem],
      );
      if (foundAlias.rows[0]) {
        throw new ConflictException({
          code: 'CBB_TERMINOLOGY_ALIAS_EXISTS',
          existingCanonicalTerm: foundAlias.rows[0].canonical_term,
          message: 'An alias already exists for this source/language context',
        });
      }
      const inserted = await client.query<DbRow>(
        `INSERT INTO business_terminology_aliases
           (tenant_id,factory_id,alias,canonical_term,language_code,source_system,state,metadata,created_by,updated_by)
         VALUES ($1,$2,$3,$4,$5,$6,'PROPOSED',$7::jsonb,$8,$8)
         RETURNING id::text AS id,alias,canonical_term,language_code,source_system,state,metadata,version,created_at::text AS created_at`,
        [scope.tenantId, scope.factoryId, alias, String(canonicalFound.rows[0].canonical_term),
          languageCode, sourceSystem, JSON.stringify(metadata), scope.userId],
      );
      const row = inserted.rows[0];
      if (!row) throw new Error('CBB_TERMINOLOGY_ALIAS_INSERT_FAILED');
      await this.auditService.recordWithClient(client, {
        tenantId: scope.tenantId, factoryId: scope.factoryId, actorUserId: scope.userId,
        eventType: 'CBB_TERMINOLOGY', action: 'CREATE_ALIAS', resourceType: 'CBB_TERMINOLOGY_ALIAS',
        resourceId: String(row.id),
        payload: { alias, canonicalTerm: row.canonical_term, sourceSystem, languageCode },
      });
      return row;
    });
  }

  async decideTerminologyAlias(scope: Scope, aliasId: string, dto: DecideCbbTerminologyAliasDto) {
    this.validateScope(scope);
    this.uuid(aliasId, 'aliasId');
    const reason = this.requiredText(dto.reason, 'reason', 2000);
    if (reason.length < 10) throw new BadRequestException('reason must contain at least 10 characters');
    return this.database.transaction({ tenantId: scope.tenantId, userId: scope.userId }, async (client: PoolClient) => {
      const selected = await client.query<DbRow>(
        `SELECT a.id::text AS id,a.state,a.version,a.alias,a.canonical_term,
            t.id::text AS canonical_term_id,b.id::text AS blueprint_id
         FROM business_terminology_aliases a
         JOIN business_blueprints b ON b.tenant_id=a.tenant_id AND b.factory_id=a.factory_id AND b.status='ACTIVE'
         LEFT JOIN LATERAL (
           SELECT term.id FROM business_terms term
           WHERE term.tenant_id=a.tenant_id AND term.factory_id=a.factory_id
             AND term.blueprint_version_id=b.current_version_id
             AND lower(term.canonical_term)=lower(a.canonical_term)
             AND term.state IN ('VERIFIED','INFERRED')
           ORDER BY CASE term.state WHEN 'VERIFIED' THEN 0 ELSE 1 END,term.id
           LIMIT 1
         ) t ON TRUE
         WHERE a.id=$1 AND a.tenant_id=$2 AND a.factory_id=$3
         FOR UPDATE OF a`,
        [aliasId, scope.tenantId, scope.factoryId],
      );
      const alias = selected.rows[0];
      if (!alias) throw new NotFoundException('Terminology alias or its current canonical term was not found in this factory');
      if (Number(alias.version) !== dto.expected_version) {
        throw new ConflictException({ code: 'CBB_TERMINOLOGY_VERSION_MISMATCH', currentVersion: Number(alias.version) });
      }
      if (dto.action === 'VERIFY' && !alias.canonical_term_id) {
        throw new NotFoundException('A terminology alias cannot be verified unless its canonical term exists in the current dictionary');
      }
      if (alias.canonical_term_id) {
        await this.assertTargetWriteAccessInClient(
          client, scope, 'TERM', String(alias.canonical_term_id), ['canonical_term'],
        );
      } else {
        // A broken/stale mapping can still be retired, but only by a blueprint editor.
        await this.assertTargetWriteAccessInClient(client, scope, 'BLUEPRINT', String(alias.blueprint_id));
      }
      if (alias.state === 'STALE') throw new ConflictException('A stale alias cannot be reactivated; create a new alias revision');
      if (dto.action === 'VERIFY' && alias.state !== 'PROPOSED') {
        throw new ConflictException('Only proposed terminology aliases can be verified');
      }
      const nextState = dto.action === 'VERIFY' ? 'VERIFIED' : 'STALE';
      const updated = await client.query<DbRow>(
        `UPDATE business_terminology_aliases SET state=$1,updated_by=$2,updated_at=NOW(),version=version+1
         WHERE id=$3 AND tenant_id=$4 AND factory_id=$5 AND version=$6
         RETURNING id::text AS id,alias,canonical_term,state,version,updated_at::text AS updated_at`,
        [nextState, scope.userId, aliasId, scope.tenantId, scope.factoryId, dto.expected_version],
      );
      if (!updated.rows[0]) throw new ConflictException('Terminology alias changed before the decision could be committed');
      await this.auditService.recordWithClient(client, {
        tenantId: scope.tenantId, factoryId: scope.factoryId, actorUserId: scope.userId,
        eventType: 'CBB_TERMINOLOGY', action: dto.action === 'VERIFY' ? 'VERIFY_ALIAS' : 'MARK_ALIAS_STALE',
        resourceType: 'CBB_TERMINOLOGY_ALIAS', resourceId: aliasId,
        payload: { state: nextState, version: Number(updated.rows[0].version), reason },
      });
      return updated.rows[0];
    });
  }

  async resolveTerminology(
    tenantId: string,
    factoryId: string,
    userId: string,
    term: string,
    sourceSystem?: string,
    languageCode?: string,
  ) {
    this.validateReadScope(tenantId, factoryId);
    this.uuid(userId, 'userId');
    const needle = this.requiredText(term, 'term', 300).normalize('NFKC');
    const normalizedSourceSystem = sourceSystem?.trim().normalize('NFKC') || null;
    const normalizedLanguage = languageCode?.trim().normalize('NFKC').toLocaleLowerCase() || null;
    const blueprint = await this.database.query<DbRow>(
      `SELECT id::text AS blueprint_id,current_version_id::text AS version_id FROM business_blueprints
       WHERE tenant_id=$1 AND factory_id=$2 AND status='ACTIVE' LIMIT 1`,
      [tenantId, factoryId], { tenantId },
    );
    const blueprintId = blueprint.rows[0]?.blueprint_id ? String(blueprint.rows[0].blueprint_id) : null;
    const versionId = blueprint.rows[0]?.version_id ? String(blueprint.rows[0].version_id) : null;
    if (!blueprintId || !versionId ||
        !(await this.filterItemsByAcl(tenantId, factoryId, userId, 'BLUEPRINT', [{ id: blueprintId }])).length) {
      return { input: needle, match: null, matchedBy: null, candidates: [] };
    }

    const direct = await this.database.query<DbRow>(
      `WITH candidates AS (
         SELECT id::text AS id,term,canonical_term,language_code,source_system,state,confidence,
           (CASE WHEN $5::text IS NOT NULL AND source_system IS NOT NULL AND lower(source_system)=lower($5) THEN 1 ELSE 0 END
            + CASE WHEN $6::text IS NOT NULL AND language_code IS NOT NULL AND lower(language_code)=lower($6) THEN 1 ELSE 0 END)
             AS context_specificity
         FROM business_terms WHERE tenant_id=$1 AND factory_id=$2 AND blueprint_version_id=$3
           AND (lower(term)=lower($4) OR lower(canonical_term)=lower($4))
           AND state IN ('VERIFIED','INFERRED')
           AND ($5::text IS NULL OR source_system IS NULL OR lower(source_system)=lower($5))
           AND ($6::text IS NULL OR language_code IS NULL OR lower(language_code)=lower($6))
       )
       SELECT id,term,canonical_term,language_code,source_system,state,confidence
       FROM candidates WHERE context_specificity=(SELECT MAX(context_specificity) FROM candidates)
       ORDER BY CASE state WHEN 'VERIFIED' THEN 0 WHEN 'INFERRED' THEN 1 ELSE 2 END,lower(term) LIMIT 20`,
      [tenantId, factoryId, versionId, needle, normalizedSourceSystem, normalizedLanguage], { tenantId },
    );
    const visibleDirect = await this.filterItemsByAcl(
      tenantId, factoryId, userId, 'TERM', direct.rows as Array<Record<string, unknown>>,
    );
    const trustedDirect = visibleDirect.filter((row) => ['VERIFIED', 'INFERRED'].includes(String(row.state)));
    if (trustedDirect.length) {
      const canonicalKeys = new Set(trustedDirect.map((row) =>
        String(row.canonical_term ?? row.term).normalize('NFKC').toLocaleLowerCase()));
      if (canonicalKeys.size === 1) {
        return { input: needle, match: trustedDirect[0], matchedBy: 'CBB_TERM', candidates: trustedDirect };
      }
      return { input: needle, match: null, matchedBy: null, ambiguous: true, candidates: trustedDirect };
    }

    const aliases = await this.database.query<DbRow>(
      `WITH candidates AS (
         SELECT a.id::text AS alias_id,a.alias,a.canonical_term,a.language_code,a.source_system,a.state,a.version,
           t.id::text AS canonical_term_id,
           (CASE WHEN $5::text IS NOT NULL AND a.source_system IS NOT NULL AND lower(a.source_system)=lower($5) THEN 1 ELSE 0 END
            + CASE WHEN $6::text IS NOT NULL AND a.language_code IS NOT NULL AND lower(a.language_code)=lower($6) THEN 1 ELSE 0 END)
             AS context_specificity
         FROM business_terminology_aliases a
         JOIN business_terms t ON t.tenant_id=a.tenant_id AND t.factory_id=a.factory_id
           AND t.blueprint_version_id=$4 AND lower(t.canonical_term)=lower(a.canonical_term)
           AND t.state IN ('VERIFIED','INFERRED')
         WHERE a.tenant_id=$1 AND a.factory_id=$2 AND lower(a.alias)=lower($3)
           AND a.state IN ('VERIFIED','INFERRED')
           AND ($5::text IS NULL OR a.source_system IS NULL OR lower(a.source_system)=lower($5))
           AND ($6::text IS NULL OR a.language_code IS NULL OR lower(a.language_code)=lower($6))
       )
       SELECT DISTINCT ON (alias_id,canonical_term_id)
         alias_id,alias,canonical_term,language_code,source_system,state,version,canonical_term_id,context_specificity
       FROM candidates
       WHERE context_specificity=(SELECT MAX(context_specificity) FROM candidates)
       ORDER BY alias_id,canonical_term_id,CASE state WHEN 'VERIFIED' THEN 0 ELSE 1 END,version DESC LIMIT 20`,
      [tenantId, factoryId, needle, versionId, normalizedSourceSystem, normalizedLanguage], { tenantId },
    );
    const visibleCanonicalTerms = await this.filterItemsByAcl(
      tenantId, factoryId, userId, 'TERM',
      aliases.rows.map((row) => ({ ...row, id: String(row.canonical_term_id) })),
    );
    const visibleCanonicalIds = new Set(visibleCanonicalTerms.map((row) => String(row.id)));
    const visibleAliases = aliases.rows.filter((row) => visibleCanonicalIds.has(String(row.canonical_term_id)));
    const stripCanonicalTermId = (row: DbRow) => {
      const value = { ...row };
      delete value.canonical_term_id;
      delete value.alias_id;
      delete value.context_specificity;
      return value;
    };
    if (visibleAliases.length) {
      const canonicals = new Set(visibleAliases.map((row) => String(row.canonical_term).normalize('NFKC').toLocaleLowerCase()));
      const safeAliases = visibleAliases.map(stripCanonicalTermId);
      if (canonicals.size === 1) {
        return { input: needle, match: safeAliases[0], matchedBy: 'ALIAS', candidates: safeAliases };
      }
      return { input: needle, match: null, matchedBy: null, ambiguous: true, candidates: safeAliases };
    }

    const suggestions = await this.database.query<DbRow>(
      `SELECT a.alias,a.canonical_term,a.language_code,a.source_system,a.state,t.id::text AS canonical_term_id
       FROM business_terminology_aliases a
       JOIN business_terms t ON t.tenant_id=a.tenant_id AND t.factory_id=a.factory_id
         AND t.blueprint_version_id=$4 AND lower(t.canonical_term)=lower(a.canonical_term)
         AND t.state IN ('VERIFIED','INFERRED')
       WHERE a.tenant_id=$1 AND a.factory_id=$2
         AND lower(a.alias) LIKE '%' || lower($3) || '%' AND a.state='PROPOSED'
         AND ($5::text IS NULL OR a.language_code IS NULL OR lower(a.language_code)=lower($5))
         AND ($6::text IS NULL OR a.source_system IS NULL OR lower(a.source_system)=lower($6))
       ORDER BY lower(a.alias) LIMIT 10`,
      [tenantId, factoryId, needle, versionId, normalizedLanguage, normalizedSourceSystem], { tenantId },
    );
    const visibleSuggestionTerms = await this.filterItemsByAcl(
      tenantId, factoryId, userId, 'TERM',
      suggestions.rows.map((row) => ({ ...row, id: String(row.canonical_term_id) })),
    );
    const visibleSuggestionIds = new Set(visibleSuggestionTerms.map((row) => String(row.id)));
    const safeSuggestions = suggestions.rows
      .filter((row) => visibleSuggestionIds.has(String(row.canonical_term_id)))
      .map(stripCanonicalTermId);
    return { input: needle, match: null, matchedBy: null, candidates: safeSuggestions };
  }

  /**
   * An alias is visible only when its canonical CBB term is visible.
   * Resolve the canonical independently of the user's search string; otherwise
   * searching by alias alone leaks either nothing or alias rows for hidden terms.
   */
  private async filterTerminologyAliasesByAcl(
    tenantId: string,
    factoryId: string,
    userId: string,
    versionId: string,
    aliases: DbRow[],
  ): Promise<DbRow[]> {
    if (!aliases.length) return [];
    const canonicalKeys = [...new Set(aliases.map((row) =>
      String(row.canonical_term).normalize('NFKC').toLocaleLowerCase()).filter(Boolean))];
    if (!canonicalKeys.length) return [];
    const terms = await this.database.query<DbRow>(
      `SELECT DISTINCT ON (lower(canonical_term)) id::text AS id,canonical_term,term,state
       FROM business_terms WHERE tenant_id=$1 AND factory_id=$2 AND blueprint_version_id=$3
         AND lower(canonical_term)=ANY($4::text[]) AND state IN ('VERIFIED','INFERRED')
       ORDER BY lower(canonical_term),CASE state WHEN 'VERIFIED' THEN 0 ELSE 1 END,lower(term)`,
      [tenantId, factoryId, versionId, canonicalKeys], { tenantId },
    );
    const visibleTerms = await this.filterItemsByAcl(
      tenantId, factoryId, userId, 'TERM', terms.rows as Array<Record<string, unknown>>,
    );
    const visibleKeys = new Set(visibleTerms.map((row) =>
      String(row.canonical_term ?? '').normalize('NFKC').toLocaleLowerCase()));
    return aliases.filter((row) =>
      visibleKeys.has(String(row.canonical_term).normalize('NFKC').toLocaleLowerCase()));
  }

  async addImpactLink(scope: Scope, dto: CreateCbbImpactLinkDto) {
    this.validateScope(scope);
    this.validateTargetType(dto.source_type);
    this.uuid(dto.source_id, 'source_id');
    const impactedRef = this.requiredText(dto.impacted_ref, 'impacted_ref', 300);
    const description = dto.description?.trim() || null;
    const metadata = dto.metadata ?? {};
    if (Buffer.byteLength(JSON.stringify(metadata), 'utf8') > 8192) throw new BadRequestException('Impact metadata cannot exceed 8 KiB');
    return this.database.transaction({ tenantId: scope.tenantId, userId: scope.userId }, async (client: PoolClient) => {
      const blueprint = await this.currentBlueprint(client, scope, true);
      await this.assertTarget(client, scope, dto.source_type, dto.source_id, blueprint.id, blueprint.current_version_id);
      await this.assertTargetWriteAccessInClient(client, scope, dto.source_type, dto.source_id);
      const existing = await client.query<DbRow>(
        `SELECT id::text AS id FROM business_cbb_impact_links WHERE tenant_id=$1 AND factory_id=$2
         AND blueprint_version_id=$3 AND source_type=$4 AND source_id=$5 AND impacted_type=$6
         AND lower(impacted_ref)=lower($7) AND impact_type=$8 LIMIT 1`,
        [scope.tenantId, scope.factoryId, blueprint.current_version_id, dto.source_type, dto.source_id,
          dto.impacted_type, impactedRef, dto.impact_type ?? 'DEPENDS_ON'],
      );
      if (existing.rows[0]) throw new ConflictException('This CBB impact link already exists in the current version');
      const inserted = await client.query<DbRow>(
        `INSERT INTO business_cbb_impact_links
          (tenant_id,factory_id,blueprint_id,blueprint_version_id,source_type,source_id,impacted_type,impacted_ref,impact_type,description,metadata,created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12)
         RETURNING id::text AS id,source_type,source_id::text AS source_id,impacted_type,impacted_ref,impact_type,description,created_at::text AS created_at`,
        [scope.tenantId, scope.factoryId, blueprint.id, blueprint.current_version_id, dto.source_type,
          dto.source_id, dto.impacted_type, impactedRef, dto.impact_type ?? 'DEPENDS_ON', description, JSON.stringify(metadata), scope.userId],
      );
      const row = inserted.rows[0];
      if (!row) throw new Error('CBB_IMPACT_LINK_INSERT_FAILED');
      await this.auditService.recordWithClient(client, {
        tenantId: scope.tenantId, factoryId: scope.factoryId, actorUserId: scope.userId,
        eventType: 'CBB_IMPACT_TRACE', action: 'ADD_IMPACT_LINK', resourceType: 'CBB_IMPACT_LINK',
        resourceId: String(row.id), payload: { sourceType: dto.source_type, sourceId: dto.source_id,
          impactedType: dto.impacted_type, impactedRef, impactType: dto.impact_type ?? 'DEPENDS_ON' },
      });
      return row;
    });
  }

  async getImpactTrace(tenantId: string, factoryId: string, userId: string, sourceType: TargetType, sourceId: string, depth = 3) {
    this.validateReadScope(tenantId, factoryId);
    this.uuid(userId, 'userId');
    this.validateTargetType(sourceType);
    if (sourceType === 'BLUEPRINT') throw new BadRequestException('Impact trace requires a typed graph target, not the whole blueprint');
    this.uuid(sourceId, 'sourceId');
    if (!(await this.canReadActiveBlueprint(tenantId, factoryId, userId))) {
      throw new NotFoundException('CBB blueprint was not found or is not visible to this role');
    }
    if (!Number.isInteger(depth) || depth < 1 || depth > 5) throw new BadRequestException('depth must be between 1 and 5');
    await this.assertTargetReadable(tenantId, factoryId, userId, sourceType, sourceId);
    const bp = await this.database.query<DbRow>(
      `SELECT id::text AS blueprint_id,current_version_id::text AS version_id FROM business_blueprints
       WHERE tenant_id=$1 AND factory_id=$2 AND status='ACTIVE' LIMIT 1`,
      [tenantId, factoryId], { tenantId },
    );
    const blueprintId = bp.rows[0]?.blueprint_id ? String(bp.rows[0].blueprint_id) : null;
    const versionId = bp.rows[0]?.version_id ? String(bp.rows[0].version_id) : null;
    if (!blueprintId || !versionId) return { sourceType, sourceId, graph: [], externalImpacts: [] };

    let graph: Array<Record<string, unknown>> = [];
    if (sourceType === 'ENTITY') {
      const trace = await this.database.query<DbRow>(
        `WITH RECURSIVE walk AS (
           SELECT e.id,e.entity_type,e.name,e.state,e.confidence,0::int AS depth,ARRAY[e.id]::uuid[] AS path
           FROM business_entities e WHERE e.id=$5 AND e.tenant_id=$1 AND e.factory_id=$2 AND e.blueprint_version_id=$3
           UNION ALL
           SELECT target.id,target.entity_type,target.name,target.state,target.confidence,w.depth+1,w.path || target.id
           FROM walk w
           JOIN business_relations r ON r.from_entity_id=w.id AND r.tenant_id=$1 AND r.factory_id=$2
             AND r.blueprint_version_id=$3 AND r.state IN ('VERIFIED','INFERRED')
             AND (
               NOT EXISTS (
                 SELECT 1 FROM business_acl relation_acl
                 WHERE relation_acl.tenant_id=$1 AND relation_acl.factory_id=$2
                   AND relation_acl.target_type='RELATION' AND relation_acl.target_id=r.id
                   AND relation_acl.field_name IS NULL
               )
               OR EXISTS (
                 SELECT 1
                 FROM business_acl relation_acl
                 JOIN tenant_memberships membership ON membership.tenant_id=relation_acl.tenant_id
                   AND membership.user_id=$7 AND membership.status='ACTIVE'
                 JOIN user_roles assigned_role ON assigned_role.membership_id=membership.id
                   AND assigned_role.role_id=relation_acl.role_id
                   AND (assigned_role.factory_id IS NULL OR assigned_role.factory_id=$2)
                 WHERE relation_acl.tenant_id=$1 AND relation_acl.factory_id=$2
                   AND relation_acl.target_type='RELATION' AND relation_acl.target_id=r.id
                   AND relation_acl.field_name IS NULL
               )
             )
           JOIN business_entities target ON target.id=r.to_entity_id AND target.tenant_id=$1 AND target.factory_id=$2
             AND target.blueprint_version_id=$3 AND target.state IN ('VERIFIED','INFERRED')
             AND (
               NOT EXISTS (
                 SELECT 1 FROM business_acl entity_acl
                 WHERE entity_acl.tenant_id=$1 AND entity_acl.factory_id=$2
                   AND entity_acl.target_type='ENTITY' AND entity_acl.target_id=target.id
                   AND entity_acl.field_name IS NULL
               )
               OR EXISTS (
                 SELECT 1
                 FROM business_acl entity_acl
                 JOIN tenant_memberships membership ON membership.tenant_id=entity_acl.tenant_id
                   AND membership.user_id=$7 AND membership.status='ACTIVE'
                 JOIN user_roles assigned_role ON assigned_role.membership_id=membership.id
                   AND assigned_role.role_id=entity_acl.role_id
                   AND (assigned_role.factory_id IS NULL OR assigned_role.factory_id=$2)
                 WHERE entity_acl.tenant_id=$1 AND entity_acl.factory_id=$2
                   AND entity_acl.target_type='ENTITY' AND entity_acl.target_id=target.id
                   AND entity_acl.field_name IS NULL
               )
             )
           WHERE w.depth < $4 AND NOT target.id=ANY(w.path)
             AND NOT EXISTS (SELECT 1 FROM business_conflicts c WHERE c.tenant_id=$1 AND c.factory_id=$2
               AND c.blueprint_id=$6 AND c.subject_type='ENTITY' AND c.subject_id=target.id AND c.status='OPEN')
         )
         SELECT DISTINCT id::text AS id,entity_type,name,state,confidence,MIN(depth) AS depth FROM walk GROUP BY id,entity_type,name,state,confidence
         ORDER BY depth,name LIMIT 250`,
        [tenantId, factoryId, versionId, depth, sourceId, blueprintId, userId], { tenantId },
      );
      graph = await this.filterItemsByAcl(tenantId, factoryId, userId, 'ENTITY',
        trace.rows.map((row) => ({ ...row, id: String(row.id), depth: Number(row.depth) })) as Array<Record<string, unknown>>);
    }
    const graphIds = graph.map((item) => String(item.id));
    const externalRows = await this.database.query<DbRow>(
      `SELECT id::text AS id,source_type,source_id::text AS source_id,impacted_type,impacted_ref,impact_type,description,metadata
       FROM business_cbb_impact_links WHERE tenant_id=$1 AND factory_id=$2 AND blueprint_id=$3 AND blueprint_version_id=$4
         AND ((source_type=$5 AND source_id=$6) OR (source_type='ENTITY' AND source_id=ANY($7::uuid[])))
       ORDER BY source_type,source_id,impacted_type,impacted_ref`,
      [tenantId, factoryId, blueprintId, versionId, sourceType, sourceId, graphIds], { tenantId },
    );
    return {
      sourceType, sourceId, blueprintId, blueprintVersionId: versionId,
      graph,
      externalImpacts: externalRows.rows,
      depth,
      caveat: 'Graph traversal follows directed, verified/inferred CBB entity relations. External impacts are explicit, version-bound references, not inferred order/KPI/workflow state.',
    };
  }


  /**
   * Creates a rollback request and snapshots every OWNER role assigned to
   * each process in both the current and restoration snapshots. ACL target
   * locks serialize this snapshot with concurrent grant/revoke operations.
   */
  async createRollbackRequest(scope: Scope, dto: CreateCbbRollbackRequestDto) {
    this.validateScope(scope);
    this.uuid(dto.source_version_id, 'source_version_id');
    this.uuid(dto.expected_current_version_id, 'expected_current_version_id');
    const reason = this.requiredText(dto.reason, 'reason', 2000);
    if (reason.length < 10) throw new BadRequestException('reason must contain at least 10 characters');
    if (dto.correlation_id) this.uuid(dto.correlation_id, 'correlation_id');

    return this.database.transaction({ tenantId: scope.tenantId, userId: scope.userId }, async (client: PoolClient) => {
      const blueprintResult = await client.query<DbRow>(
        `SELECT id::text AS id,current_version_id::text AS current_version_id
         FROM business_blueprints WHERE tenant_id=$1 AND factory_id=$2 AND status='ACTIVE' FOR UPDATE`,
        [scope.tenantId, scope.factoryId],
      );
      const blueprint = blueprintResult.rows[0];
      if (!blueprint?.id || !blueprint.current_version_id) {
        throw new NotFoundException('Active CBB blueprint/version was not found');
      }
      const currentVersionId = String(blueprint.current_version_id);
      if (currentVersionId !== dto.expected_current_version_id) {
        throw new ConflictException({ code: 'CBB_ROLLBACK_CURRENT_VERSION_MISMATCH', currentVersionId });
      }
      if (currentVersionId === dto.source_version_id) {
        throw new ConflictException('Rollback target is already the current version');
      }
      const sourceResult = await client.query<DbRow>(
        `SELECT id::text AS id,version FROM business_blueprint_versions
         WHERE id=$1 AND tenant_id=$2 AND factory_id=$3 AND blueprint_id=$4 FOR SHARE`,
        [dto.source_version_id, scope.tenantId, scope.factoryId, blueprint.id],
      );
      if (!sourceResult.rows[0]) {
        throw new NotFoundException('Rollback target version was not found in this factory blueprint');
      }
      await this.assertTargetWriteAccessInClient(client, scope, 'BLUEPRINT', String(blueprint.id));

      const processIdsResult = await client.query<DbRow>(
        `SELECT id::text AS id FROM business_processes
         WHERE tenant_id=$1 AND factory_id=$2 AND blueprint_version_id=ANY($3::uuid[])
         ORDER BY id`,
        [scope.tenantId, scope.factoryId, [currentVersionId, dto.source_version_id]],
      );
      const processIds = [...new Set(processIdsResult.rows.map((row) => String(row.id)))].sort();
      for (const processId of processIds) {
        await client.query(
          'SELECT pg_advisory_xact_lock(hashtextextended($1,0))',
          [`cbb-acl-target:${scope.tenantId}:${scope.factoryId}:PROCESS:${processId}`],
        );
      }
      const ownersResult = await client.query<DbRow>(
        `SELECT p.id::text AS process_id,p.blueprint_version_id::text AS process_version_id,
           p.name AS process_name,a.role_id::text AS role_id,r.code AS role_code,
           COUNT(DISTINCT u.id) FILTER (WHERE u.id IS DISTINCT FROM $4::uuid)::int AS independent_owner_members
         FROM business_processes p
         LEFT JOIN business_acl a
           ON a.tenant_id=p.tenant_id AND a.factory_id=p.factory_id
          AND a.target_type='PROCESS' AND a.target_id=p.id
          AND a.field_name IS NULL AND a.access_level='OWNER'
         LEFT JOIN roles r ON r.id=a.role_id AND r.tenant_id=p.tenant_id
         LEFT JOIN user_roles ur
           ON ur.role_id=a.role_id AND (ur.factory_id IS NULL OR ur.factory_id=p.factory_id)
         LEFT JOIN tenant_memberships tm
           ON tm.id=ur.membership_id AND tm.tenant_id=p.tenant_id AND tm.status='ACTIVE'
         LEFT JOIN users u ON u.id=tm.user_id AND u.status='ACTIVE'
         WHERE p.tenant_id=$1 AND p.factory_id=$2
           AND p.blueprint_version_id=ANY($3::uuid[])
         GROUP BY p.id,p.blueprint_version_id,p.name,a.role_id,r.code
         ORDER BY p.blueprint_version_id,p.id,a.role_id`,
        [scope.tenantId, scope.factoryId, [currentVersionId, dto.source_version_id], scope.userId],
      );
      const processOwnerCounts = new Map<string, number>();
      for (const row of ownersResult.rows) {
        const key = String(row.process_version_id) + ':' + String(row.process_id);
        processOwnerCounts.set(key, (processOwnerCounts.get(key) ?? 0) + 1);
        if (!row.role_id || Number(row.independent_owner_members) < 1) {
          throw new ConflictException({
            code: 'CBB_ROLLBACK_PROCESS_OWNER_UNASSIGNED',
            processId: String(row.process_id),
            processName: String(row.process_name),
            message: 'Every affected process in both snapshots must have an OWNER ACL role with at least one active factory member other than the rollback requester',
          });
        }
      }
      if ([...processOwnerCounts.values()].some((count) => count < 1)) {
        throw new ConflictException('Rollback owner requirements could not be resolved');
      }

      const initialStatus = ownersResult.rows.length === 0 ? 'APPROVED' : 'PENDING';
      const inserted = await client.query<DbRow>(
        `INSERT INTO business_cbb_rollback_requests
           (tenant_id,factory_id,blueprint_id,from_version_id,restore_version_id,reason,
            correlation_id,status,version,requested_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,1,$9)
         RETURNING id::text AS id,status,version,requested_at::text AS requested_at`,
        [scope.tenantId, scope.factoryId, blueprint.id, currentVersionId, dto.source_version_id,
          reason, dto.correlation_id ?? null, initialStatus, scope.userId],
      );
      const request = inserted.rows[0];
      if (!request?.id) throw new Error('CBB_ROLLBACK_REQUEST_INSERT_FAILED');

      const requirements: DbRow[] = [];
      for (const owner of ownersResult.rows) {
        const requirement = await client.query<DbRow>(
          `INSERT INTO business_cbb_rollback_owner_requirements
             (tenant_id,factory_id,request_id,process_id,process_version_id,process_name,role_id,role_code)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
           RETURNING id::text AS id,process_id::text AS process_id,process_version_id::text AS process_version_id,
             process_name,role_id::text AS role_id,role_code`,
          [scope.tenantId, scope.factoryId, request.id, owner.process_id, owner.process_version_id,
            owner.process_name, owner.role_id, owner.role_code],
        );
        if (!requirement.rows[0]) throw new Error('CBB_ROLLBACK_OWNER_REQUIREMENT_INSERT_FAILED');
        requirements.push(requirement.rows[0]);
      }
      await this.auditService.recordWithClient(client, {
        tenantId: scope.tenantId, factoryId: scope.factoryId, actorUserId: scope.userId,
        eventType: 'BUSINESS_MODEL_ROLLBACK', action: 'REQUEST_OWNER_APPROVAL',
        resourceType: 'CBB_ROLLBACK_REQUEST', resourceId: String(request.id),
        correlationId: dto.correlation_id ?? null,
        payload: {
          fromVersionId: currentVersionId, restoreVersionId: dto.source_version_id,
          requirementCount: requirements.length, status: initialStatus, reason,
        },
      });
      return {
        id: String(request.id), status: String(request.status), version: Number(request.version),
        requestedAt: request.requested_at, fromVersionId: currentVersionId,
        restoreVersionId: dto.source_version_id, reason, requirementCount: requirements.length,
        approvedRequirementCount: 0, requirements,
      };
    });
  }

  async listRollbackRequests(tenantId: string, factoryId: string, userId: string) {
    this.validateReadScope(tenantId, factoryId);
    this.uuid(userId, 'userId');
    // Process OWNER membership is a direct scoped visibility grant for its own
    // rollback request; do not require the broader blueprint read ACL here.
    // Both request and requirement projections remain requester/owner filtered.
    const requestsResult = await this.database.query<DbRow>(
      `SELECT r.id::text AS id,r.blueprint_id::text AS blueprint_id,
         r.from_version_id::text AS from_version_id,r.restore_version_id::text AS restore_version_id,
         r.reason,r.correlation_id::text AS correlation_id,r.status,r.version,
         r.requested_at::text AS requested_at,
         (SELECT COUNT(*)::int FROM business_cbb_rollback_owner_requirements q
           WHERE q.request_id=r.id AND q.tenant_id=r.tenant_id AND q.factory_id=r.factory_id) AS requirement_count,
         (SELECT COUNT(*)::int FROM business_cbb_rollback_approvals a
           WHERE a.request_id=r.id AND a.tenant_id=r.tenant_id AND a.factory_id=r.factory_id
             AND a.decision='APPROVE') AS approved_count
       FROM business_cbb_rollback_requests r
       WHERE r.tenant_id=$1 AND r.factory_id=$2
         AND (r.requested_by=$3 OR EXISTS (
           SELECT 1 FROM business_cbb_rollback_owner_requirements q
           JOIN user_roles ur ON ur.role_id=q.role_id
             AND (ur.factory_id IS NULL OR ur.factory_id=r.factory_id)
           JOIN tenant_memberships tm ON tm.id=ur.membership_id
             AND tm.tenant_id=r.tenant_id AND tm.user_id=$3 AND tm.status='ACTIVE'
           JOIN users u ON u.id=tm.user_id AND u.status='ACTIVE'
           JOIN business_acl owner_acl ON owner_acl.tenant_id=q.tenant_id
             AND owner_acl.factory_id=q.factory_id AND owner_acl.role_id=q.role_id
             AND owner_acl.target_type='PROCESS' AND owner_acl.target_id=q.process_id
             AND owner_acl.field_name IS NULL AND owner_acl.access_level='OWNER'
           WHERE q.request_id=r.id AND q.tenant_id=r.tenant_id AND q.factory_id=r.factory_id
         ))
       ORDER BY r.requested_at DESC,r.id DESC LIMIT 100`,
      [tenantId, factoryId, userId], { tenantId },
    );
    if (!requestsResult.rows.length) return [];
    const requestIds = requestsResult.rows.map((row) => String(row.id));
    const requirementsResult = await this.database.query<DbRow>(
      `SELECT q.id::text AS id,q.request_id::text AS request_id,
         q.process_id::text AS process_id,q.process_version_id::text AS process_version_id,
         q.process_name,q.role_id::text AS role_id,q.role_code,
         a.decision,a.reason AS decision_reason,a.decided_at::text AS decided_at,
         EXISTS (
           SELECT 1 FROM user_roles ur
           JOIN tenant_memberships tm ON tm.id=ur.membership_id
             AND tm.tenant_id=q.tenant_id AND tm.user_id=$3 AND tm.status='ACTIVE'
           JOIN business_cbb_rollback_requests decision_request
             ON decision_request.id=q.request_id AND decision_request.tenant_id=q.tenant_id
            AND decision_request.factory_id=q.factory_id AND decision_request.requested_by<>tm.user_id
           JOIN users u ON u.id=tm.user_id AND u.status='ACTIVE'
           JOIN business_acl owner_acl ON owner_acl.tenant_id=q.tenant_id
             AND owner_acl.factory_id=q.factory_id AND owner_acl.role_id=q.role_id
             AND owner_acl.target_type='PROCESS' AND owner_acl.target_id=q.process_id
             AND owner_acl.field_name IS NULL AND owner_acl.access_level='OWNER'
           WHERE ur.role_id=q.role_id AND (ur.factory_id IS NULL OR ur.factory_id=q.factory_id)
         ) AS can_approve
       FROM business_cbb_rollback_owner_requirements q
       LEFT JOIN business_cbb_rollback_approvals a
         ON a.requirement_id=q.id AND a.request_id=q.request_id
        AND a.tenant_id=q.tenant_id AND a.factory_id=q.factory_id
       WHERE q.tenant_id=$1 AND q.factory_id=$2 AND q.request_id=ANY($4::uuid[])
         AND (
           EXISTS (
             SELECT 1 FROM business_cbb_rollback_requests own_request
             WHERE own_request.id=q.request_id AND own_request.tenant_id=q.tenant_id
               AND own_request.factory_id=q.factory_id AND own_request.requested_by=$3
           )
           OR EXISTS (
             SELECT 1 FROM user_roles own_ur
             JOIN tenant_memberships own_tm ON own_tm.id=own_ur.membership_id
               AND own_tm.tenant_id=q.tenant_id AND own_tm.user_id=$3 AND own_tm.status='ACTIVE'
             JOIN users own_u ON own_u.id=own_tm.user_id AND own_u.status='ACTIVE'
             JOIN business_acl own_acl ON own_acl.tenant_id=q.tenant_id
               AND own_acl.factory_id=q.factory_id AND own_acl.role_id=q.role_id
               AND own_acl.target_type='PROCESS' AND own_acl.target_id=q.process_id
               AND own_acl.field_name IS NULL AND own_acl.access_level='OWNER'
             WHERE own_ur.role_id=q.role_id AND (own_ur.factory_id IS NULL OR own_ur.factory_id=q.factory_id)
           )
         )
       ORDER BY q.request_id,q.process_version_id,q.process_name,q.role_code`,
      [tenantId, factoryId, userId, requestIds], { tenantId },
    );
    const grouped = new Map<string, DbRow[]>();
    for (const requirement of requirementsResult.rows) {
      const key = String(requirement.request_id);
      grouped.set(key, [...(grouped.get(key) ?? []), requirement]);
    }
    return requestsResult.rows.map((row) => ({
      ...row,
      requirements: (grouped.get(String(row.id)) ?? []).map((item) => ({
        id: String(item.id), processId: String(item.process_id),
        processVersionId: String(item.process_version_id), processName: String(item.process_name),
        roleId: String(item.role_id), roleCode: String(item.role_code ?? ''),
        decision: item.decision ?? null, decisionReason: item.decision_reason ?? null,
        decidedAt: item.decided_at ?? null,
        canApprove: item.can_approve === true,
      })),
    }));
  }

  async decideRollbackRequest(scope: Scope, requestId: string, dto: DecideCbbRollbackRequestDto) {
    this.validateScope(scope);
    this.uuid(requestId, 'requestId');
    this.uuid(dto.requirement_id, 'requirement_id');
    if (!Number.isInteger(dto.expected_version) || dto.expected_version < 1) {
      throw new BadRequestException('expected_version must be positive');
    }
    const reason = this.requiredText(dto.reason, 'reason', 2000);
    if (reason.length < 10) throw new BadRequestException('Approval reason must contain at least 10 characters');
    return this.database.transaction({ tenantId: scope.tenantId, userId: scope.userId }, async (client: PoolClient) => {
      const blueprintResult = await client.query<DbRow>(
        `SELECT id::text AS id,current_version_id::text AS current_version_id
         FROM business_blueprints WHERE tenant_id=$1 AND factory_id=$2 AND status='ACTIVE' FOR SHARE`,
        [scope.tenantId, scope.factoryId],
      );
      const activeBlueprint = blueprintResult.rows[0];
      if (!activeBlueprint?.id || !activeBlueprint.current_version_id) {
        throw new NotFoundException('Active CBB blueprint/version was not found');
      }
      const requestResult = await client.query<DbRow>(
        `SELECT id::text AS id,blueprint_id::text AS blueprint_id,
           from_version_id::text AS from_version_id,restore_version_id::text AS restore_version_id,
           status,version,requested_by::text AS requested_by
         FROM business_cbb_rollback_requests
         WHERE id=$1 AND tenant_id=$2 AND factory_id=$3 FOR UPDATE`,
        [requestId, scope.tenantId, scope.factoryId],
      );
      const request = requestResult.rows[0];
      if (!request) throw new NotFoundException('CBB rollback approval request was not found in this factory');
      if (Number(request.version) !== dto.expected_version) {
        throw new ConflictException({ code: 'CBB_ROLLBACK_REQUEST_VERSION_MISMATCH', currentVersion: Number(request.version) });
      }
      if (String(request.status) !== 'PENDING') {
        throw new ConflictException('Only pending rollback requests can receive owner decisions');
      }
      if (String(request.requested_by) === scope.userId) {
        throw new ForbiddenException('The rollback requester cannot approve or reject their own request; an independent process OWNER must decide');
      }
      if (String(activeBlueprint.id) !== String(request.blueprint_id)
        || String(activeBlueprint.current_version_id) !== String(request.from_version_id)) {
        const stale = await client.query<DbRow>(
          `UPDATE business_cbb_rollback_requests SET status='STALE',version=version+1
           WHERE id=$1 AND tenant_id=$2 AND factory_id=$3 AND status='PENDING'
           RETURNING id::text AS id,status,version`,
          [requestId, scope.tenantId, scope.factoryId],
        );
        await this.auditService.recordWithClient(client, {
          tenantId: scope.tenantId, factoryId: scope.factoryId, actorUserId: scope.userId,
          eventType: 'BUSINESS_MODEL_ROLLBACK', action: 'OWNER_APPROVAL_REQUEST_STALE',
          resourceType: 'CBB_ROLLBACK_REQUEST', resourceId: requestId,
          payload: { fromVersionId: request.from_version_id, currentVersionId: activeBlueprint.current_version_id },
        });
        return stale.rows[0] ?? { id: requestId, status: 'STALE', version: Number(request.version) + 1 };
      }
      try {
        await this.assertRollbackOwnerApprovalsInClient(
          client, scope, requestId, String(request.from_version_id), String(request.restore_version_id), false,
        );
      } catch (error) {
        const response = error instanceof ConflictException ? error.getResponse() : null;
        if (response && typeof response === 'object'
          && (response as Record<string, unknown>).code === 'CBB_ROLLBACK_OWNER_ASSIGNMENTS_CHANGED') {
          const stale = await client.query<DbRow>(
            `UPDATE business_cbb_rollback_requests SET status='STALE',version=version+1
             WHERE id=$1 AND tenant_id=$2 AND factory_id=$3 AND status='PENDING'
             RETURNING id::text AS id,status,version`,
            [requestId, scope.tenantId, scope.factoryId],
          );
          await this.auditService.recordWithClient(client, {
            tenantId: scope.tenantId, factoryId: scope.factoryId, actorUserId: scope.userId,
            eventType: 'BUSINESS_MODEL_ROLLBACK', action: 'OWNER_ASSIGNMENTS_CHANGED_REQUEST_STALE',
            resourceType: 'CBB_ROLLBACK_REQUEST', resourceId: requestId,
            payload: {
              fromVersionId: request.from_version_id, restoreVersionId: request.restore_version_id,
              reason: 'The process OWNER role assignments changed while owner approval was pending',
            },
          });
          return stale.rows[0] ?? { id: requestId, status: 'STALE', version: Number(request.version) + 1 };
        }
        throw error;
      }
      const requirementResult = await client.query<DbRow>(
        `SELECT id::text AS id,process_id::text AS process_id,role_id::text AS role_id,
           process_name FROM business_cbb_rollback_owner_requirements
         WHERE id=$1 AND request_id=$2 AND tenant_id=$3 AND factory_id=$4 FOR SHARE`,
        [dto.requirement_id, requestId, scope.tenantId, scope.factoryId],
      );
      const requirement = requirementResult.rows[0];
      if (!requirement) throw new NotFoundException('Rollback owner requirement was not found in this request');

      await client.query(
        'SELECT pg_advisory_xact_lock(hashtextextended($1,0))',
        [`cbb-acl-target:${scope.tenantId}:${scope.factoryId}:PROCESS:${String(requirement.process_id)}`],
      );
      const membership = await client.query<DbRow>(
        `SELECT 1 FROM tenant_memberships tm
         JOIN user_roles ur ON ur.membership_id=tm.id
         JOIN roles r ON r.id=ur.role_id AND r.tenant_id=tm.tenant_id
         JOIN users u ON u.id=tm.user_id AND u.status='ACTIVE'
         JOIN business_acl a ON a.role_id=ur.role_id AND a.tenant_id=tm.tenant_id
           AND a.factory_id=$3 AND a.target_type='PROCESS' AND a.target_id=$4
           AND a.field_name IS NULL AND a.access_level='OWNER'
         WHERE tm.tenant_id=$1 AND tm.user_id=$2 AND tm.status='ACTIVE'
           AND ur.role_id=$5 AND (ur.factory_id IS NULL OR ur.factory_id=$3)
         LIMIT 1 FOR SHARE OF tm,ur,a`,
        [scope.tenantId, scope.userId, scope.factoryId, requirement.process_id, requirement.role_id],
      );
      if (!membership.rows[0]) {
        throw new ForbiddenException('Only an active member of the assigned process OWNER role may approve this rollback');
      }
      const existing = await client.query<DbRow>(
        `SELECT id FROM business_cbb_rollback_approvals
         WHERE request_id=$1 AND requirement_id=$2 AND tenant_id=$3 AND factory_id=$4`,
        [requestId, dto.requirement_id, scope.tenantId, scope.factoryId],
      );
      if (existing.rows[0]) throw new ConflictException('This process OWNER requirement already has an immutable decision');

      const approval = await client.query<DbRow>(
        `INSERT INTO business_cbb_rollback_approvals
           (tenant_id,factory_id,request_id,requirement_id,decision,reason,approver_user_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7)
         RETURNING id::text AS id,decision,decided_at::text AS decided_at`,
        [scope.tenantId, scope.factoryId, requestId, dto.requirement_id, dto.decision, reason, scope.userId],
      );
      if (!approval.rows[0]) throw new Error('CBB_ROLLBACK_APPROVAL_INSERT_FAILED');
      const counts = await client.query<DbRow>(
        `SELECT
           (SELECT COUNT(*)::int FROM business_cbb_rollback_owner_requirements
             WHERE request_id=$1 AND tenant_id=$2 AND factory_id=$3) AS required_count,
           COUNT(*) FILTER (WHERE decision='APPROVE')::int AS approved_count,
           COUNT(*) FILTER (WHERE decision='REJECT')::int AS rejected_count
         FROM business_cbb_rollback_approvals
         WHERE request_id=$1 AND tenant_id=$2 AND factory_id=$3`,
        [requestId, scope.tenantId, scope.factoryId],
      );
      const count = counts.rows[0] ?? {};
      const required = Number(count.required_count ?? 0);
      const approved = Number(count.approved_count ?? 0);
      const rejected = Number(count.rejected_count ?? 0);
      const status = rejected > 0 ? 'REJECTED' : approved === required ? 'APPROVED' : 'PENDING';
      const updated = await client.query<DbRow>(
        `UPDATE business_cbb_rollback_requests SET status=$1,version=version+1
         WHERE id=$2 AND tenant_id=$3 AND factory_id=$4 AND status='PENDING' AND version=$5
         RETURNING id::text AS id,status,version`,
        [status, requestId, scope.tenantId, scope.factoryId, dto.expected_version],
      );
      if (!updated.rows[0]) throw new ConflictException('Rollback request changed before the owner decision committed');
      await this.auditService.recordWithClient(client, {
        tenantId: scope.tenantId, factoryId: scope.factoryId, actorUserId: scope.userId,
        eventType: 'BUSINESS_MODEL_ROLLBACK',
        action: dto.decision === 'APPROVE' ? 'APPROVE_ROLLBACK_AS_PROCESS_OWNER' : 'REJECT_ROLLBACK_AS_PROCESS_OWNER',
        resourceType: 'CBB_ROLLBACK_REQUEST', resourceId: requestId,
        payload: {
          requirementId: dto.requirement_id, processId: requirement.process_id,
          processName: requirement.process_name, roleId: requirement.role_id,
          approvalId: approval.rows[0].id, decision: dto.decision, reason,
          approvedCount: approved, requiredCount: required, requestStatus: status,
        },
      });
      return {
        id: String(updated.rows[0].id), status: String(updated.rows[0].status),
        version: Number(updated.rows[0].version), approvalId: String(approval.rows[0].id),
        approvedRequirementCount: approved, requirementCount: required,
      };
    });
  }

  private async assertRollbackOwnerApprovalsInClient(
    client: PoolClient,
    scope: Scope,
    requestId: string,
    fromVersionId: string,
    restoreVersionId: string,
    requireAllApprovals = true,
  ) {
    const processRows = await client.query<DbRow>(
      `SELECT id::text AS id FROM business_processes
       WHERE tenant_id=$1 AND factory_id=$2 AND blueprint_version_id=ANY($3::uuid[])
       ORDER BY id`,
      [scope.tenantId, scope.factoryId, [fromVersionId, restoreVersionId]],
    );
    const processIds = [...new Set(processRows.rows.map((row) => String(row.id)))].sort();
    for (const processId of processIds) {
      await client.query(
        'SELECT pg_advisory_xact_lock(hashtextextended($1,0))',
        [`cbb-acl-target:${scope.tenantId}:${scope.factoryId}:PROCESS:${processId}`],
      );
    }
    const owners = await client.query<DbRow>(
      `SELECT p.id::text AS process_id,p.blueprint_version_id::text AS process_version_id,
         a.role_id::text AS role_id
       FROM business_processes p
       LEFT JOIN business_acl a ON a.tenant_id=p.tenant_id AND a.factory_id=p.factory_id
         AND a.target_type='PROCESS' AND a.target_id=p.id
         AND a.field_name IS NULL AND a.access_level='OWNER'
       WHERE p.tenant_id=$1 AND p.factory_id=$2
         AND p.blueprint_version_id=ANY($3::uuid[])
       ORDER BY p.blueprint_version_id,p.id,a.role_id`,
      [scope.tenantId, scope.factoryId, [fromVersionId, restoreVersionId]],
    );
    const currentKeys = new Set(owners.rows.map((row) =>
      String(row.process_version_id) + ':' + String(row.process_id) + ':' + String(row.role_id ?? '')));
    const requirements = await client.query<DbRow>(
      `SELECT id::text AS requirement_id,process_id::text AS process_id,
         process_version_id::text AS process_version_id,role_id::text AS role_id
       FROM business_cbb_rollback_owner_requirements
       WHERE request_id=$1 AND tenant_id=$2 AND factory_id=$3
       ORDER BY process_version_id,process_id,role_id`,
      [requestId, scope.tenantId, scope.factoryId],
    );
    const requirementKeys = new Set(requirements.rows.map((row) =>
      String(row.process_version_id) + ':' + String(row.process_id) + ':' + String(row.role_id)));
    if (currentKeys.size !== requirementKeys.size || [...currentKeys].some((key) => !requirementKeys.has(key))) {
      throw new ConflictException({
        code: 'CBB_ROLLBACK_OWNER_ASSIGNMENTS_CHANGED',
        message: 'Process OWNER role assignments changed after the approval request; create a new request',
      });
    }
    if (requireAllApprovals) {
      const approved = await client.query<DbRow>(
        `SELECT requirement_id::text AS requirement_id,decision
         FROM business_cbb_rollback_approvals
         WHERE request_id=$1 AND tenant_id=$2 AND factory_id=$3`,
        [requestId, scope.tenantId, scope.factoryId],
      );
      const approvedByRequirement = new Map(approved.rows.map((row) => [String(row.requirement_id), String(row.decision)]));
      const missing = requirements.rows.filter((row) => approvedByRequirement.get(String(row.requirement_id)) !== 'APPROVE');
      if (missing.length) {
        throw new ConflictException({
          code: 'CBB_ROLLBACK_OWNER_APPROVALS_INCOMPLETE',
          missingRequirementIds: missing.map((row) => String(row.requirement_id)),
        });
      }
    }
    return { requirements: requirements.rows.length };
  }

  async rollbackToVersion(scope: Scope, dto: RollbackCbbVersionDto) {
    this.validateScope(scope);
    this.uuid(dto.source_version_id, 'source_version_id');
    this.uuid(dto.expected_current_version_id, 'expected_current_version_id');
    this.uuid(dto.approval_request_id, 'approval_request_id');
    const reason = this.requiredText(dto.reason, 'reason', 2000);
    if (reason.length < 10) throw new BadRequestException('reason must contain at least 10 characters');
    if (dto.correlation_id) this.uuid(dto.correlation_id, 'correlation_id');
    const rollbackOutcome = await this.database.transaction({ tenantId: scope.tenantId, userId: scope.userId }, async (client: PoolClient) => {
      const blueprintResult = await client.query<DbRow>(
        `SELECT id::text AS id,current_version_id::text AS current_version_id FROM business_blueprints
         WHERE tenant_id=$1 AND factory_id=$2 AND status='ACTIVE' FOR UPDATE`,
        [scope.tenantId, scope.factoryId],
      );
      const blueprint = blueprintResult.rows[0];
      if (!blueprint || !blueprint.current_version_id) throw new NotFoundException('Active CBB blueprint/version was not found');
      const currentVersionId = String(blueprint.current_version_id);
      if (currentVersionId !== dto.expected_current_version_id) {
        const stale = await client.query<DbRow>(
          `UPDATE business_cbb_rollback_requests
           SET status='STALE',version=version+1
           WHERE id=$1 AND tenant_id=$2 AND factory_id=$3
             AND blueprint_id=$4 AND from_version_id=$5 AND restore_version_id=$6
             AND reason=$7 AND correlation_id IS NOT DISTINCT FROM $8
             AND status IN ('PENDING','APPROVED')
           RETURNING id::text AS id,status,version`,
          [dto.approval_request_id, scope.tenantId, scope.factoryId, blueprint.id,
            dto.expected_current_version_id, dto.source_version_id, reason, dto.correlation_id ?? null],
        );
        if (stale.rows[0]) {
          await this.auditService.recordWithClient(client, {
            tenantId: scope.tenantId, factoryId: scope.factoryId, actorUserId: scope.userId,
            eventType: 'BUSINESS_MODEL_ROLLBACK', action: 'OWNER_APPROVAL_REQUEST_STALE',
            resourceType: 'CBB_ROLLBACK_REQUEST', resourceId: dto.approval_request_id,
            correlationId: dto.correlation_id ?? null,
            payload: {
              requestStatus: 'STALE', requestVersion: Number(stale.rows[0].version),
              expectedCurrentVersionId: dto.expected_current_version_id,
              currentVersionId, reason: 'The active blueprint changed before rollback execution',
            },
          });
          return { rollbackStale: true, staleCode: 'CBB_ROLLBACK_REQUEST_STALE', currentVersionId, requestVersion: Number(stale.rows[0].version) };
        }
        throw new ConflictException({ code: 'CBB_ROLLBACK_CURRENT_VERSION_MISMATCH', currentVersionId });
      }
      if (currentVersionId === dto.source_version_id) throw new ConflictException('Rollback target is already the current version');
      const targetResult = await client.query<DbRow>(
        `SELECT id::text AS id,version,graph_hash,evidence_count,readiness_score
         FROM business_blueprint_versions WHERE id=$1 AND tenant_id=$2 AND factory_id=$3 AND blueprint_id=$4 FOR SHARE`,
        [dto.source_version_id, scope.tenantId, scope.factoryId, blueprint.id],
      );
      const source = targetResult.rows[0];
      if (!source) throw new NotFoundException('Rollback target version was not found in this factory blueprint');
      await this.assertTargetWriteAccessInClient(client, scope, 'BLUEPRINT', String(blueprint.id));
      const approvalRequestResult = await client.query<DbRow>(
        `SELECT id::text AS id,status,version,from_version_id::text AS from_version_id,
           restore_version_id::text AS restore_version_id,reason,correlation_id::text AS correlation_id
         FROM business_cbb_rollback_requests
         WHERE id=$1 AND tenant_id=$2 AND factory_id=$3 AND blueprint_id=$4 FOR UPDATE`,
        [dto.approval_request_id, scope.tenantId, scope.factoryId, blueprint.id],
      );
      const approvalRequest = approvalRequestResult.rows[0];
      if (!approvalRequest || String(approvalRequest.status) !== 'APPROVED'
        || String(approvalRequest.from_version_id) !== currentVersionId
        || String(approvalRequest.restore_version_id) !== dto.source_version_id
        || String(approvalRequest.reason) !== reason
        || String(approvalRequest.correlation_id ?? '') !== String(dto.correlation_id ?? '')) {
        throw new ConflictException({
          code: 'CBB_ROLLBACK_OWNER_APPROVAL_REQUIRED',
          message: 'A fully owner-approved request matching the current and restoration versions is required',
        });
      }
      let ownerApprovalSummary: { requirements: number };
      try {
        ownerApprovalSummary = await this.assertRollbackOwnerApprovalsInClient(
          client, scope, String(approvalRequest.id), currentVersionId, dto.source_version_id,
        );
      } catch (error) {
        const response = error instanceof ConflictException ? error.getResponse() : null;
        if (response && typeof response === 'object'
          && (response as Record<string, unknown>).code === 'CBB_ROLLBACK_OWNER_ASSIGNMENTS_CHANGED') {
          const stale = await client.query<DbRow>(
            `UPDATE business_cbb_rollback_requests SET status='STALE',version=version+1
             WHERE id=$1 AND tenant_id=$2 AND factory_id=$3 AND status='APPROVED'
             RETURNING id::text AS id,status,version`,
            [dto.approval_request_id, scope.tenantId, scope.factoryId],
          );
          if (stale.rows[0]) {
            await this.auditService.recordWithClient(client, {
              tenantId: scope.tenantId, factoryId: scope.factoryId, actorUserId: scope.userId,
              eventType: 'BUSINESS_MODEL_ROLLBACK', action: 'OWNER_ASSIGNMENTS_CHANGED_ROLLBACK_STALE',
              resourceType: 'CBB_ROLLBACK_REQUEST', resourceId: dto.approval_request_id,
              correlationId: dto.correlation_id ?? null,
              payload: {
                fromVersionId: currentVersionId, restoreVersionId: dto.source_version_id,
                requestVersion: Number(stale.rows[0].version),
                reason: 'The process OWNER role assignments changed after approval and before execution',
              },
            });
            return {
              rollbackStale: true, staleCode: 'CBB_ROLLBACK_OWNER_ASSIGNMENTS_CHANGED',
              currentVersionId, requestVersion: Number(stale.rows[0].version),
            };
          }
        }
        throw error;
      }
      const next = await client.query<DbRow>(
        `SELECT COALESCE(MAX(version),0)+1 AS next_version FROM business_blueprint_versions
         WHERE blueprint_id=$1 AND tenant_id=$2 AND factory_id=$3`,
        [blueprint.id, scope.tenantId, scope.factoryId],
      );
      const nextVersion = Number(next.rows[0]?.next_version ?? 0);
      if (!Number.isInteger(nextVersion) || nextVersion < 1) throw new Error('CBB_ROLLBACK_VERSION_ALLOCATION_FAILED');
      const created = await client.query<DbRow>(
        `INSERT INTO business_blueprint_versions
           (tenant_id,factory_id,blueprint_id,version,graph_hash,evidence_count,readiness_score,status,change_reason,created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,'ACTIVE',$8,$9)
         RETURNING id::text AS id,version`,
        [scope.tenantId, scope.factoryId, blueprint.id, nextVersion, source.graph_hash,
          source.evidence_count, source.readiness_score, `Audited rollback to CBB version ${source.version}: ${reason}`, scope.userId],
      );
      const versionRow = created.rows[0];
      if (!versionRow) throw new Error('CBB_ROLLBACK_VERSION_INSERT_FAILED');
      const newVersionId = String(versionRow.id);
      const maps: Record<string, Map<string, string>> = {};
      for (const type of ['ENTITY','RELATION','PROCESS','PROCESS_STEP','RULE','TERM','EXCEPTION'] as const) maps[type] = new Map();

      const entities = await client.query<DbRow>(
        `SELECT id::text AS id,entity_type,name,description,state,confidence,metadata,created_by::text AS created_by
         FROM business_entities WHERE tenant_id=$1 AND factory_id=$2 AND blueprint_version_id=$3 ORDER BY id`,
        [scope.tenantId, scope.factoryId, dto.source_version_id],
      );
      for (const row of entities.rows) {
        const copy = await client.query<DbRow>(
          `INSERT INTO business_entities (tenant_id,factory_id,blueprint_version_id,entity_type,name,description,state,confidence,metadata,created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10) RETURNING id::text AS id`,
          [scope.tenantId, scope.factoryId, newVersionId, row.entity_type, row.name, row.description, row.state,
            row.confidence, JSON.stringify(row.metadata ?? {}), row.created_by ?? scope.userId],
        );
        if (!copy.rows[0]) throw new Error('CBB_ROLLBACK_ENTITY_CLONE_FAILED');
        maps.ENTITY.set(String(row.id), String(copy.rows[0].id));
      }

      const relations = await client.query<DbRow>(
        `SELECT id::text AS id,from_entity_id::text AS from_entity_id,to_entity_id::text AS to_entity_id,
           relation_type,state,confidence,metadata,created_by::text AS created_by
         FROM business_relations WHERE tenant_id=$1 AND factory_id=$2 AND blueprint_version_id=$3 ORDER BY id`,
        [scope.tenantId, scope.factoryId, dto.source_version_id],
      );
      for (const row of relations.rows) {
        const from = maps.ENTITY.get(String(row.from_entity_id));
        const to = maps.ENTITY.get(String(row.to_entity_id));
        if (!from || !to) throw new Error('CBB_ROLLBACK_RELATION_ENDPOINT_MISSING');
        const copy = await client.query<DbRow>(
          `INSERT INTO business_relations (tenant_id,factory_id,blueprint_version_id,from_entity_id,to_entity_id,relation_type,state,confidence,metadata,created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10) RETURNING id::text AS id`,
          [scope.tenantId, scope.factoryId, newVersionId, from, to, row.relation_type, row.state,
            row.confidence, JSON.stringify(row.metadata ?? {}), row.created_by ?? scope.userId],
        );
        if (!copy.rows[0]) throw new Error('CBB_ROLLBACK_RELATION_CLONE_FAILED');
        maps.RELATION.set(String(row.id), String(copy.rows[0].id));
      }

      const processes = await client.query<DbRow>(
        `SELECT id::text AS id,name,description,owner_ref,state,confidence,metadata,created_by::text AS created_by
         FROM business_processes WHERE tenant_id=$1 AND factory_id=$2 AND blueprint_version_id=$3 ORDER BY id`,
        [scope.tenantId, scope.factoryId, dto.source_version_id],
      );
      for (const row of processes.rows) {
        const copy = await client.query<DbRow>(
          `INSERT INTO business_processes (tenant_id,factory_id,blueprint_version_id,name,description,owner_ref,state,confidence,metadata,created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10) RETURNING id::text AS id`,
          [scope.tenantId, scope.factoryId, newVersionId, row.name, row.description, row.owner_ref, row.state,
            row.confidence, JSON.stringify(row.metadata ?? {}), row.created_by ?? scope.userId],
        );
        if (!copy.rows[0]) throw new Error('CBB_ROLLBACK_PROCESS_CLONE_FAILED');
        maps.PROCESS.set(String(row.id), String(copy.rows[0].id));
      }

      const steps = await client.query<DbRow>(
        `SELECT id::text AS id,process_id::text AS process_id,sequence_no,name,description,owner_ref,inputs,outputs,state,confidence,metadata,created_by::text AS created_by
         FROM business_process_steps WHERE tenant_id=$1 AND factory_id=$2 AND blueprint_version_id=$3 ORDER BY process_id,sequence_no`,
        [scope.tenantId, scope.factoryId, dto.source_version_id],
      );
      for (const row of steps.rows) {
        const processId = maps.PROCESS.get(String(row.process_id));
        if (!processId) throw new Error('CBB_ROLLBACK_PROCESS_STEP_PARENT_MISSING');
        const copy = await client.query<DbRow>(
          `INSERT INTO business_process_steps
             (tenant_id,factory_id,blueprint_version_id,process_id,sequence_no,name,description,owner_ref,inputs,outputs,state,confidence,metadata,created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10::jsonb,$11,$12,$13::jsonb,$14) RETURNING id::text AS id`,
          [scope.tenantId, scope.factoryId, newVersionId, processId, row.sequence_no, row.name, row.description,
            row.owner_ref, JSON.stringify(row.inputs ?? []), JSON.stringify(row.outputs ?? []), row.state,
            row.confidence, JSON.stringify(row.metadata ?? {}), row.created_by ?? scope.userId],
        );
        if (!copy.rows[0]) throw new Error('CBB_ROLLBACK_PROCESS_STEP_CLONE_FAILED');
        maps.PROCESS_STEP.set(String(row.id), String(copy.rows[0].id));
      }

      const rules = await client.query<DbRow>(
        `SELECT id::text AS id,name,rule_type,description,expression_ref,state,confidence,metadata,created_by::text AS created_by
         FROM business_rules WHERE tenant_id=$1 AND factory_id=$2 AND blueprint_version_id=$3 ORDER BY id`,
        [scope.tenantId, scope.factoryId, dto.source_version_id],
      );
      for (const row of rules.rows) {
        const copy = await client.query<DbRow>(
          `INSERT INTO business_rules (tenant_id,factory_id,blueprint_version_id,name,rule_type,description,expression_ref,state,confidence,metadata,created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11) RETURNING id::text AS id`,
          [scope.tenantId, scope.factoryId, newVersionId, row.name, row.rule_type, row.description, row.expression_ref,
            row.state, row.confidence, JSON.stringify(row.metadata ?? {}), row.created_by ?? scope.userId],
        );
        if (!copy.rows[0]) throw new Error('CBB_ROLLBACK_RULE_CLONE_FAILED');
        maps.RULE.set(String(row.id), String(copy.rows[0].id));
      }

      const terms = await client.query<DbRow>(
        `SELECT id::text AS id,term,canonical_term,language_code,source_system,state,confidence,metadata,created_by::text AS created_by
         FROM business_terms WHERE tenant_id=$1 AND factory_id=$2 AND blueprint_version_id=$3 ORDER BY id`,
        [scope.tenantId, scope.factoryId, dto.source_version_id],
      );
      for (const row of terms.rows) {
        const copy = await client.query<DbRow>(
          `INSERT INTO business_terms (tenant_id,factory_id,blueprint_version_id,term,canonical_term,language_code,source_system,state,confidence,metadata,created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11) RETURNING id::text AS id`,
          [scope.tenantId, scope.factoryId, newVersionId, row.term, row.canonical_term, row.language_code, row.source_system,
            row.state, row.confidence, JSON.stringify(row.metadata ?? {}), row.created_by ?? scope.userId],
        );
        if (!copy.rows[0]) throw new Error('CBB_ROLLBACK_TERM_CLONE_FAILED');
        maps.TERM.set(String(row.id), String(copy.rows[0].id));
      }

      const exceptions = await client.query<DbRow>(
        `SELECT id::text AS id,name,description,trigger_ref,handling_ref,state,confidence,metadata,created_by::text AS created_by
         FROM business_exceptions WHERE tenant_id=$1 AND factory_id=$2 AND blueprint_version_id=$3 ORDER BY id`,
        [scope.tenantId, scope.factoryId, dto.source_version_id],
      );
      for (const row of exceptions.rows) {
        const copy = await client.query<DbRow>(
          `INSERT INTO business_exceptions (tenant_id,factory_id,blueprint_version_id,name,description,trigger_ref,handling_ref,state,confidence,metadata,created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11) RETURNING id::text AS id`,
          [scope.tenantId, scope.factoryId, newVersionId, row.name, row.description, row.trigger_ref, row.handling_ref,
            row.state, row.confidence, JSON.stringify(row.metadata ?? {}), row.created_by ?? scope.userId],
        );
        if (!copy.rows[0]) throw new Error('CBB_ROLLBACK_EXCEPTION_CLONE_FAILED');
        maps.EXCEPTION.set(String(row.id), String(copy.rows[0].id));
      }

      const promoted = await client.query<DbRow>(
        `UPDATE business_blueprints SET current_version_id=$1
         WHERE id=$2 AND tenant_id=$3 AND factory_id=$4 AND current_version_id=$5
         RETURNING id::text AS id`,
        [newVersionId, blueprint.id, scope.tenantId, scope.factoryId, currentVersionId],
      );
      if (!promoted.rows[0]) throw new ConflictException('CBB changed while rollback was being committed');

      const links = await client.query<DbRow>(
        `SELECT evidence_id::text AS evidence_id,target_type,target_id::text AS target_id,link_type,created_by::text AS created_by
         FROM business_evidence_links WHERE tenant_id=$1 AND factory_id=$2 AND blueprint_id=$3 AND blueprint_version_id=$4
         ORDER BY id`,
        [scope.tenantId, scope.factoryId, blueprint.id, dto.source_version_id],
      );
      let clonedLinks = 0;
      for (const link of links.rows) {
        const targetType = String(link.target_type) as TargetType;
        const targetId = targetType === 'BLUEPRINT' ? String(blueprint.id) : maps[targetType]?.get(String(link.target_id));
        if (!targetId) throw new Error('CBB_ROLLBACK_EVIDENCE_LINK_TARGET_MISSING');
        await client.query(
          `INSERT INTO business_evidence_links
             (tenant_id,factory_id,evidence_id,target_type,target_id,link_type,created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7)`,
          [scope.tenantId, scope.factoryId, link.evidence_id, targetType, targetId, link.link_type, link.created_by ?? scope.userId],
        );
        clonedLinks += 1;
      }

      const impactLinks = await client.query<DbRow>(
        `SELECT source_type,source_id::text AS source_id,impacted_type,impacted_ref,impact_type,description,metadata,created_by::text AS created_by
         FROM business_cbb_impact_links WHERE tenant_id=$1 AND factory_id=$2 AND blueprint_id=$3 AND blueprint_version_id=$4`,
        [scope.tenantId, scope.factoryId, blueprint.id, dto.source_version_id],
      );
      let clonedImpactLinks = 0;
      for (const link of impactLinks.rows) {
        const targetId = maps[String(link.source_type)]?.get(String(link.source_id));
        if (!targetId) throw new Error('CBB_ROLLBACK_IMPACT_LINK_TARGET_MISSING');
        await client.query(
          `INSERT INTO business_cbb_impact_links
             (tenant_id,factory_id,blueprint_id,blueprint_version_id,source_type,source_id,impacted_type,impacted_ref,impact_type,description,metadata,created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12)`,
          [scope.tenantId, scope.factoryId, blueprint.id, newVersionId, link.source_type, targetId, link.impacted_type,
            link.impacted_ref, link.impact_type, link.description, JSON.stringify(link.metadata ?? {}), link.created_by ?? scope.userId],
        );
        clonedImpactLinks += 1;
      }

      const aclRows = await client.query<DbRow>(
        `SELECT role_id::text AS role_id,target_type,target_id::text AS target_id,field_name,access_level
         FROM business_acl WHERE tenant_id=$1 AND factory_id=$2`,
        [scope.tenantId, scope.factoryId],
      );
      let clonedAclGrants = 0;
      for (const grant of aclRows.rows) {
        const aclType = String(grant.target_type) as TargetType;
        const targetId = aclType === 'BLUEPRINT' ? String(blueprint.id) : maps[aclType]?.get(String(grant.target_id));
        if (!targetId) continue;
        if (targetId === String(grant.target_id)) continue;
        await client.query(
          `INSERT INTO business_acl (tenant_id,factory_id,role_id,target_type,target_id,field_name,access_level,created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
          [scope.tenantId, scope.factoryId, grant.role_id, aclType, targetId, grant.field_name, grant.access_level, scope.userId],
        );
        clonedAclGrants += 1;
      }

      const openConflicts = await client.query<DbRow>(
        `SELECT subject_type,subject_id::text AS subject_id,description,evidence_refs
         FROM business_conflicts WHERE tenant_id=$1 AND factory_id=$2 AND blueprint_id=$3 AND status='OPEN'`,
        [scope.tenantId, scope.factoryId, blueprint.id],
      );
      let clonedConflicts = 0;
      for (const conflict of openConflicts.rows) {
        const conflictTargetId = maps[String(conflict.subject_type)]?.get(String(conflict.subject_id));
        if (!conflictTargetId) continue;
        const already = await client.query<DbRow>(
          `SELECT id FROM business_conflicts WHERE tenant_id=$1 AND factory_id=$2 AND blueprint_id=$3
             AND subject_type=$4 AND subject_id=$5 AND status='OPEN' LIMIT 1`,
          [scope.tenantId, scope.factoryId, blueprint.id, conflict.subject_type, conflictTargetId],
        );
        if (already.rows[0]) continue;
        await client.query(
          `INSERT INTO business_conflicts
             (tenant_id,factory_id,blueprint_id,subject_type,subject_id,status,description,evidence_refs,created_by,version,updated_by,updated_at)
           VALUES ($1,$2,$3,$4,$5,'OPEN',$6,$7::jsonb,$8,1,$8,NOW())`,
          [scope.tenantId, scope.factoryId, blueprint.id, conflict.subject_type, conflictTargetId,
            conflict.description, JSON.stringify(conflict.evidence_refs ?? []), scope.userId],
        );
        clonedConflicts += 1;
      }

      const requestExecution = await client.query<DbRow>(
        `UPDATE business_cbb_rollback_requests
         SET status='EXECUTED',version=version+1,executed_by=$1,executed_at=NOW(),to_version_id=$2
         WHERE id=$3 AND tenant_id=$4 AND factory_id=$5 AND status='APPROVED'
         RETURNING id::text AS id,status,version`,
        [scope.userId, newVersionId, dto.approval_request_id, scope.tenantId, scope.factoryId],
      );
      if (!requestExecution.rows[0]) throw new ConflictException('Rollback approval request was consumed or changed');
      const rollback = await client.query<DbRow>(
        `INSERT INTO business_cbb_rollback_events
          (tenant_id,factory_id,blueprint_id,from_version_id,restored_from_version_id,to_version_id,reason,actor_user_id,correlation_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
         RETURNING id::text AS id,created_at::text AS created_at`,
        [scope.tenantId, scope.factoryId, blueprint.id, currentVersionId, dto.source_version_id,
          newVersionId, reason, scope.userId, dto.correlation_id ?? null],
      );
      const rollbackEvent = rollback.rows[0];
      if (!rollbackEvent) throw new Error('CBB_ROLLBACK_EVENT_INSERT_FAILED');
      await this.auditService.recordWithClient(client, {
        tenantId: scope.tenantId, factoryId: scope.factoryId, actorUserId: scope.userId,
        eventType: 'BUSINESS_MODEL_ROLLBACK', action: 'ROLLBACK_TO_VERSION', resourceType: 'CBB_BLUEPRINT_VERSION',
        resourceId: newVersionId,
        correlationId: dto.correlation_id ?? null,
        payload: { rollbackEventId: rollbackEvent.id, fromVersionId: currentVersionId,
          restoredFromVersionId: dto.source_version_id, toVersionId: newVersionId,
          restoredVersionNumber: Number(source.version), createdVersionNumber: nextVersion, reason,
          entities: maps.ENTITY.size, relations: maps.RELATION.size, processes: maps.PROCESS.size,
          processSteps: maps.PROCESS_STEP.size, rules: maps.RULE.size, terms: maps.TERM.size,
          exceptions: maps.EXCEPTION.size, evidenceLinks: clonedLinks, impactLinks: clonedImpactLinks,
          accessGrants: clonedAclGrants, openConflicts: clonedConflicts },
      });
      return {
        rollbackEventId: String(rollbackEvent.id), approvalRequestId: String(requestExecution.rows[0].id),
        ownerRequirementCount: ownerApprovalSummary.requirements,
        fromVersionId: currentVersionId,
        restoredFromVersionId: dto.source_version_id,
        version: { id: newVersionId, number: nextVersion },
        counts: { entities: maps.ENTITY.size, relations: maps.RELATION.size, processes: maps.PROCESS.size,
          processSteps: maps.PROCESS_STEP.size, rules: maps.RULE.size, terms: maps.TERM.size,
          exceptions: maps.EXCEPTION.size, evidenceLinks: clonedLinks, impactLinks: clonedImpactLinks,
          accessGrants: clonedAclGrants, openConflicts: clonedConflicts },
      };
    });
    if (rollbackOutcome && typeof rollbackOutcome === 'object' && 'rollbackStale' in rollbackOutcome) {
      throw new ConflictException({
        code: rollbackOutcome.staleCode ?? 'CBB_ROLLBACK_REQUEST_STALE',
        currentVersionId: rollbackOutcome.currentVersionId,
        requestVersion: rollbackOutcome.requestVersion,
      });
    }
    return rollbackOutcome;
  }

  async listRollbackEvents(tenantId: string, factoryId: string, userId: string) {
    this.validateReadScope(tenantId, factoryId);
    this.uuid(userId, 'userId');
    if (!(await this.canReadActiveBlueprint(tenantId, factoryId, userId))) return [];
    const rows = await this.database.query<DbRow>(
      `SELECT id::text AS id,blueprint_id::text AS blueprint_id,from_version_id::text AS from_version_id,
         restored_from_version_id::text AS restored_from_version_id,to_version_id::text AS to_version_id,
         reason,actor_user_id::text AS actor_user_id,correlation_id::text AS correlation_id,created_at::text AS created_at
       FROM business_cbb_rollback_events WHERE tenant_id=$1 AND factory_id=$2 ORDER BY created_at DESC,id DESC LIMIT 200`,
      [tenantId, factoryId], { tenantId },
    );
    return rows.rows;
  }


  async listAuditEvents(
    scope: Scope,
    options: { category?: string; limit?: number; offset?: number } = {},
  ) {
    this.validateScope(scope);
    const categories: Record<string, string[]> = {
      ALL: ['BUSINESS_MODEL_CHANGE','BUSINESS_MODEL_FEEDBACK','BUSINESS_MODEL_EVIDENCE','BUSINESS_MODEL_CONFLICT','CBB_ACCESS_CONTROL','CBB_STALENESS','CBB_TERMINOLOGY','CBB_IMPACT_TRACE','BUSINESS_MODEL_ROLLBACK'],
      CHANGES: ['BUSINESS_MODEL_CHANGE'], EVIDENCE: ['BUSINESS_MODEL_EVIDENCE'],
      CONFLICTS: ['BUSINESS_MODEL_CONFLICT'], ACCESS: ['CBB_ACCESS_CONTROL'],
      STALENESS: ['CBB_STALENESS'], TERMINOLOGY: ['CBB_TERMINOLOGY'],
      IMPACT: ['CBB_IMPACT_TRACE'], ROLLBACK: ['BUSINESS_MODEL_ROLLBACK'],
      FEEDBACK: ['BUSINESS_MODEL_FEEDBACK'],
    };
    const category = String(options.category ?? 'ALL').trim().toUpperCase();
    if (!categories[category]) throw new BadRequestException('Unsupported CBB audit category');
    const limit = options.limit ?? 50, offset = options.offset ?? 0;
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new BadRequestException('Audit page limit must be between 1 and 100');
    if (!Number.isInteger(offset) || offset < 0 || offset > 1000) throw new BadRequestException('Audit page offset must be between 0 and 1000');
    if (!(await this.canReadActiveBlueprint(scope.tenantId, scope.factoryId, scope.userId))) {
      return { items: [], total: 0, limit, offset, truncated: false };
    }
    const result = await this.database.query<DbRow>(
      `SELECT id::text AS id, actor_user_id::text AS actor_user_id, event_type, action,
         resource_type, resource_id::text AS resource_id, correlation_id::text AS correlation_id,
         request_id::text AS request_id, created_at::text AS created_at, payload
       FROM audit_events
       WHERE tenant_id=$1
         AND (factory_id=$2 OR (factory_id IS NULL AND payload->>'factoryId'=$2))
         AND (
           data_class='INTERNAL'
           OR (
             data_class='RESTRICTED'
             AND event_type='BUSINESS_MODEL_EVIDENCE'
             AND resource_type='BUSINESS_EVIDENCE'
             AND action IN ('REVIEW_ACCEPT','REVIEW_REJECT','REVIEW_REQUEST_REVISION')
           )
         )
         AND event_type=ANY($3::text[])
       ORDER BY created_at DESC, id DESC
       LIMIT 1000`,
      [scope.tenantId, scope.factoryId, categories[category]],
      { tenantId: scope.tenantId },
    );
    const events = result.rows;
    const parsePayload = (value: unknown): Record<string, unknown> => {
      if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
      if (typeof value === 'string') {
        try { const parsed = JSON.parse(value); return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {}; }
        catch { return {}; }
      }
      return {};
    };
    const textValue = (value: unknown) => typeof value === 'string' ? value.trim() : '';
    const validTypes = ['BLUEPRINT','ENTITY','RELATION','PROCESS','PROCESS_STEP','RULE','TERM','EXCEPTION'];
    const addReference = (map: Map<string, { refs: DbRow[]; wide: boolean }>, eventId: string, type: unknown, id: unknown) => {
      const normalized = textValue(type).toUpperCase(), targetId = textValue(id);
      const value = map.get(eventId) ?? { refs: [], wide: false };
      if (normalized === 'BLUEPRINT') value.wide = true;
      else if (validTypes.includes(normalized) && isUUID(targetId)) value.refs.push({ target_type: normalized, target_id: targetId });
      map.set(eventId, value);
    };
    const resourceIds = (resourceType: string, eventType: string) => [...new Set(events
      .filter((row) => String(row.resource_type) === resourceType && String(row.event_type) === eventType)
      .map((row) => String(row.resource_id ?? '')).filter((id) => isUUID(id)))];
    const proposalIds = resourceIds('BUSINESS_CHANGE_PROPOSAL','BUSINESS_MODEL_CHANGE');
    const conflictIds = resourceIds('BUSINESS_CONFLICT','BUSINESS_MODEL_CONFLICT');
    const reviewIds = resourceIds('CBB_STALENESS_REVIEW','CBB_STALENESS');
    const aliasIds = resourceIds('CBB_TERMINOLOGY_ALIAS','CBB_TERMINOLOGY');
    const evidenceIds = resourceIds('BUSINESS_EVIDENCE','BUSINESS_MODEL_EVIDENCE');
    const [proposalRows, conflictRows, reviewRows, aliasRows, evidenceLinks] = await Promise.all([
      proposalIds.length ? this.database.query<DbRow>(
        'SELECT id::text AS id,target_type,target_id::text AS target_id FROM business_change_proposals WHERE tenant_id=$1 AND factory_id=$2 AND id=ANY($3::uuid[])',
        [scope.tenantId,scope.factoryId,proposalIds],{tenantId:scope.tenantId}) : Promise.resolve({rows:[] as DbRow[]}),
      conflictIds.length ? this.database.query<DbRow>(
        'SELECT id::text AS id,subject_type AS target_type,subject_id::text AS target_id FROM business_conflicts WHERE tenant_id=$1 AND factory_id=$2 AND id=ANY($3::uuid[])',
        [scope.tenantId,scope.factoryId,conflictIds],{tenantId:scope.tenantId}) : Promise.resolve({rows:[] as DbRow[]}),
      reviewIds.length ? this.database.query<DbRow>(
        'SELECT id::text AS id,target_type,target_id::text AS target_id FROM business_cbb_staleness_reviews WHERE tenant_id=$1 AND factory_id=$2 AND id=ANY($3::uuid[])',
        [scope.tenantId,scope.factoryId,reviewIds],{tenantId:scope.tenantId}) : Promise.resolve({rows:[] as DbRow[]}),
      aliasIds.length ? this.database.query<DbRow>(
        'SELECT id::text AS id,canonical_term FROM business_terminology_aliases WHERE tenant_id=$1 AND factory_id=$2 AND id=ANY($3::uuid[])',
        [scope.tenantId,scope.factoryId,aliasIds],{tenantId:scope.tenantId}) : Promise.resolve({rows:[] as DbRow[]}),
      evidenceIds.length ? this.database.query<DbRow>(
        'SELECT evidence_id::text AS evidence_id,target_type,target_id::text AS target_id FROM business_evidence_links WHERE tenant_id=$1 AND factory_id=$2 AND evidence_id=ANY($3::uuid[])',
        [scope.tenantId,scope.factoryId,evidenceIds],{tenantId:scope.tenantId}) : Promise.resolve({rows:[] as DbRow[]}),
    ]);
    const byId = (rows: DbRow[]) => new Map(rows.map((row) => [String(row.id), row]));
    const proposals = byId(proposalRows.rows), conflicts = byId(conflictRows.rows), reviews = byId(reviewRows.rows);
    const evidenceById = new Map<string, DbRow[]>();
    for (const link of evidenceLinks.rows) {
      const key = String(link.evidence_id);
      evidenceById.set(key,[...(evidenceById.get(key) ?? []),link]);
    }
    const aliasTargets = new Map<string,string[]>();
    if (aliasRows.rows.length) {
      const blueprint = await this.database.query<DbRow>(
        `SELECT current_version_id::text AS version_id FROM business_blueprints WHERE tenant_id=$1 AND factory_id=$2 AND status='ACTIVE' LIMIT 1`,
        [scope.tenantId,scope.factoryId],{tenantId:scope.tenantId});
      const versionId = textValue(blueprint.rows[0]?.version_id);
      const names = [...new Set(aliasRows.rows.map((r) => textValue(r.canonical_term).toLowerCase()).filter(Boolean))];
      if (versionId && names.length) {
        const terms = await this.database.query<DbRow>(
          'SELECT id::text AS id,term,canonical_term FROM business_terms WHERE tenant_id=$1 AND factory_id=$2 AND blueprint_version_id=$3 AND (LOWER(term)=ANY($4::text[]) OR LOWER(canonical_term)=ANY($4::text[]))',
          [scope.tenantId,scope.factoryId,versionId,names],{tenantId:scope.tenantId});
        for (const alias of aliasRows.rows) {
          const name = textValue(alias.canonical_term).toLowerCase();
          aliasTargets.set(String(alias.id),terms.rows.filter((r) =>
            textValue(r.term).toLowerCase()===name || textValue(r.canonical_term).toLowerCase()===name).map((r)=>String(r.id)));
        }
      }
    }
    const refsByEvent = new Map<string,{refs:DbRow[];wide:boolean}>();
    for (const event of events) {
      const key=String(event.id), payload=parsePayload(event.payload), type=String(event.event_type), action=String(event.action), resourceId=String(event.resource_id??'');
      switch(type) {
        case 'BUSINESS_MODEL_CHANGE': {
          const proposal=proposals.get(resourceId);
          addReference(refsByEvent,key,payload.targetType??proposal?.target_type,payload.targetId??proposal?.target_id);
          break;
        }
        case 'BUSINESS_MODEL_FEEDBACK':
          addReference(refsByEvent,key,payload.subjectType,payload.subjectId); break;
        case 'BUSINESS_MODEL_EVIDENCE': {
          if(action==='LINK_SOURCE_EVIDENCE') addReference(refsByEvent,key,payload.targetType,payload.targetId);
          else {
            const links=evidenceById.get(resourceId)??[];
            if(!links.length) addReference(refsByEvent,key,'BLUEPRINT',null);
            else for(const link of links) addReference(refsByEvent,key,link.target_type,link.target_id);
          }
          break;
        }
        case 'BUSINESS_MODEL_CONFLICT': {
          const target=conflicts.get(resourceId); addReference(refsByEvent,key,target?.target_type,target?.target_id); break;
        }
        case 'CBB_ACCESS_CONTROL':
          addReference(refsByEvent,key,payload.targetType,payload.targetId); break;
        case 'CBB_STALENESS': {
          if(action==='SCAN_STALE_EVIDENCE') addReference(refsByEvent,key,'BLUEPRINT',null);
          else { const target=reviews.get(resourceId); addReference(refsByEvent,key,target?.target_type,target?.target_id); }
          break;
        }
        case 'CBB_TERMINOLOGY':
          for(const id of aliasTargets.get(resourceId)??[]) addReference(refsByEvent,key,'TERM',id);
          break;
        case 'CBB_IMPACT_TRACE':
          addReference(refsByEvent,key,payload.sourceType,payload.sourceId); break;
        case 'BUSINESS_MODEL_ROLLBACK':
          addReference(refsByEvent,key,'BLUEPRINT',null); break;
      }
    }
    const allRefs=[...refsByEvent.values()].flatMap((entry)=>entry.refs);
    const visibleRefs=allRefs.length ? await this.filterTargetRowsByAcl(scope.tenantId,scope.factoryId,scope.userId,allRefs) : [];
    const visibleKeys=new Set(visibleRefs.map((row)=>String(row.target_type).toUpperCase()+':'+String(row.target_id).toLowerCase()));
    const stringKeys=['reason','decisionReason','reviewReason','status','proposalStatus','state','proposalType','proposedState','feedbackType','targetType','subjectType','sourceType','linkType','impactType','impactedType','accessLevel','fieldName','alias','canonicalTerm','sourceSystem','languageCode','result'];
    const numberKeys=['thresholdDays','candidateCount','refreshedCount','revisionNo','version','restoredVersionNumber','createdVersionNumber','sourceVersion','promotedVersion'];
    const visibleEvents=events.flatMap((event)=>{
      const access=refsByEvent.get(String(event.id));
      if(!access || (!access.wide && !access.refs.some((ref)=>visibleKeys.has(String(ref.target_type).toUpperCase()+':'+String(ref.target_id).toLowerCase())))) return [];
      const payload=parsePayload(event.payload), details:Record<string,string|number|boolean>={};
      for(const key of stringKeys){const v=payload[key];if(typeof v==='string'&&v.trim()&&v.length<=2000)details[key]=v.trim();}
      for(const key of numberKeys){const v=payload[key],n=typeof v==='number'?v:typeof v==='string'?Number(v):NaN;if(Number.isFinite(n))details[key]=n;}
      if(typeof payload.idempotent==='boolean')details.idempotent=payload.idempotent;
      const targets=access.refs.filter((ref)=>visibleKeys.has(String(ref.target_type).toUpperCase()+':'+String(ref.target_id).toLowerCase())).map((ref)=>({type:String(ref.target_type),id:String(ref.target_id)}));
      return [{id:String(event.id),actorUserId:event.actor_user_id?String(event.actor_user_id):null,eventType:String(event.event_type),action:String(event.action),resourceType:event.resource_type?String(event.resource_type):null,resourceId:event.resource_id?String(event.resource_id):null,correlationId:event.correlation_id?String(event.correlation_id):null,requestId:event.request_id?String(event.request_id):null,createdAt:String(event.created_at),targets,details}];
    });
    return {items:visibleEvents.slice(offset,offset+limit),total:visibleEvents.length,limit,offset,truncated:visibleEvents.length===1000};
  }

  async filterEvidenceResult(tenantId: string, factoryId: string, userId: string, result: unknown) {
    if (!(await this.canReadActiveBlueprint(tenantId, factoryId, userId))) {
      if (result && typeof result === 'object') {
        const value = result as Record<string, unknown>;
        if (Array.isArray(value.items)) return { ...value, items: [], total: 0 };
      }
      return result;
    }
    if (!result || typeof result !== 'object') return result;
    const value = result as Record<string, unknown>;
    if (!Array.isArray(value.items)) return result;
    const items = value.items as Array<Record<string, unknown>>;
    const links = items.flatMap((item) => Array.isArray(item.links)
      ? (item.links as Array<Record<string, unknown>>).map((link) => ({
          ...link,
          target_type: String(link.target_type),
          target_id: String(link.target_id),
        }))
      : []);
    const visibleLinks = await this.filterTargetRowsByAcl(tenantId, factoryId, userId, links as DbRow[]);
    const visibleKeys = new Set(visibleLinks.map((link) =>
      String(link.target_type) + ':' + String(link.target_id) + ':' + String(link.evidence_id ?? '')));
    const filteredItems = items.map((item) => {
      const sourceLinks = Array.isArray(item.links) ? item.links as Array<Record<string, unknown>> : [];
      return {
        ...item,
        links: sourceLinks.filter((link) => visibleKeys.has(
          String(link.target_type) + ':' + String(link.target_id) + ':' + String(link.evidence_id ?? ''),
        )),
      };
    });
    return { ...value, items: filteredItems };
  }

  async filterChangeProposalResult(tenantId: string, factoryId: string, userId: string, result: unknown) {
    if (!(await this.canReadActiveBlueprint(tenantId, factoryId, userId))) {
      if (result && typeof result === 'object') {
        const value = result as Record<string, unknown>;
        if (Array.isArray(value.items)) return { ...value, items: [], count: 0 };
      }
      return result;
    }
    if (!result || typeof result !== 'object') return result;
    const value = result as Record<string, unknown>;
    if (!Array.isArray(value.items)) return result;
    const items = value.items as Array<Record<string, unknown>>;
    const blueprintItems = items.filter((item) => String(item.targetType) === 'BLUEPRINT' && !item.targetId);
    const rows = items
      .filter((item) => item.targetId && String(item.targetType) !== 'BLUEPRINT')
      .map((item) => ({ ...item, target_type: String(item.targetType), target_id: String(item.targetId) })) as DbRow[];
    const visibleRows = await this.filterTargetRowsByAcl(tenantId, factoryId, userId, rows);
    const visibleKeys = new Set(visibleRows.map((row) => String(row.target_type) + ':' + String(row.target_id)));
    const visibleItems = items.filter((item) => {
      if (String(item.targetType) === 'BLUEPRINT') return blueprintItems.includes(item);
      return !!item.targetId && visibleKeys.has(String(item.targetType) + ':' + String(item.targetId));
    });
    return { ...value, items: visibleItems, count: visibleItems.length };
  }

  async filterConflictResult(tenantId: string, factoryId: string, userId: string, result: unknown) {
    if (!(await this.canReadActiveBlueprint(tenantId, factoryId, userId))) {
      if (result && typeof result === 'object') {
        const value = result as Record<string, unknown>;
        if (Array.isArray(value.items)) return { ...value, items: [], total: 0 };
      }
      return result;
    }
    if (!result || typeof result !== 'object') return result;
    const value = result as Record<string, unknown>;
    if (!Array.isArray(value.items)) return result;
    const items = value.items as Array<Record<string, unknown>>;
    const rows = items
      .filter((item) => item.subjectId && item.subjectType)
      .map((item) => ({ ...item, target_type: String(item.subjectType), target_id: String(item.subjectId) })) as DbRow[];
    const visibleRows = await this.filterTargetRowsByAcl(tenantId, factoryId, userId, rows);
    const visibleKeys = new Set(visibleRows.map((row) => String(row.target_type) + ':' + String(row.target_id)));
    const visibleItems = items.filter((item) =>
      !!item.subjectId && visibleKeys.has(String(item.subjectType) + ':' + String(item.subjectId)),
    );
    return { ...value, items: visibleItems, total: visibleItems.length };
  }

  async assertConflictReadAccess(tenantId: string, factoryId: string, userId: string, conflictId: string) {
    this.validateReadScope(tenantId, factoryId);
    this.uuid(userId, 'userId');
    this.uuid(conflictId, 'conflictId');
    const result = await this.database.query<DbRow>(
      `SELECT subject_type,subject_id::text AS subject_id FROM business_conflicts
       WHERE id=$1 AND tenant_id=$2 AND factory_id=$3`,
      [conflictId, tenantId, factoryId], { tenantId },
    );
    const row = result.rows[0];
    if (!row) throw new NotFoundException('CBB conflict was not found in this factory');
    await this.assertTargetReadAccess(
      tenantId, factoryId, userId, String(row.subject_type) as TargetType, String(row.subject_id),
    );
    return { allowed: true };
  }

  async canReadActiveBlueprint(tenantId: string, factoryId: string, userId: string): Promise<boolean> {
    this.validateReadScope(tenantId, factoryId);
    this.uuid(userId, 'userId');
    const result = await this.database.query<DbRow>(
      `SELECT id::text AS id FROM business_blueprints
       WHERE tenant_id=$1 AND factory_id=$2 AND status='ACTIVE' LIMIT 1`,
      [tenantId, factoryId], { tenantId },
    );
    const blueprintId = result.rows[0]?.id ? String(result.rows[0].id) : null;
    if (!blueprintId) return false;
    return (await this.filterItemsByAcl(tenantId, factoryId, userId, 'BLUEPRINT', [{ id: blueprintId }])).length > 0;
  }

  async assertTargetReadAccess(
    tenantId: string,
    factoryId: string,
    userId: string,
    targetType: TargetType,
    targetId: string,
  ) {
    this.validateReadScope(tenantId, factoryId);
    this.uuid(userId, 'userId');
    this.validateTargetType(targetType);
    this.uuid(targetId, 'targetId');
    if (!(await this.canReadActiveBlueprint(tenantId, factoryId, userId))) {
      throw new NotFoundException('CBB blueprint was not found or is not visible to this role');
    }
    await this.assertTargetReadable(tenantId, factoryId, userId, targetType, targetId);
    return { allowed: true };
  }

  async filterTargetRowsByAcl(
    tenantId: string,
    factoryId: string,
    userId: string,
    rows: DbRow[],
  ): Promise<DbRow[]> {
    const visibleKeys = new Set<string>();
    const groups = new Map<TargetType, DbRow[]>();
    for (const row of rows) {
      const targetType = String(row.target_type) as TargetType;
      const targetId = String(row.target_id ?? '');
      if (!targetId || !isUUID(targetId)) continue;
      this.validateTargetType(targetType);
      groups.set(targetType, [...(groups.get(targetType) ?? []), row]);
    }
    for (const [targetType, group] of groups) {
      const visible = await this.filterItemsByAcl(
        tenantId, factoryId, userId, targetType,
        group.map((row) => ({ ...row, id: String(row.target_id) })),
      );
      for (const row of visible) visibleKeys.add(targetType + ':' + String(row.id));
    }
    return rows.filter((row) =>
      visibleKeys.has(String(row.target_type) + ':' + String(row.target_id)),
    );
  }

  private async filterItemsByAcl(
    tenantId: string, factoryId: string, userId: string, targetType: TargetType,
    items: Array<Record<string, unknown>>,
  ): Promise<Array<Record<string, unknown>>> {
    if (!items.length) return [];
    const ids = items.map((item) => String(item.id)).filter((id) => isUUID(id));
    if (!ids.length) return items;
    const roleRows = await this.database.query<DbRow>(
      `SELECT ur.role_id::text AS role_id
       FROM tenant_memberships tm
       JOIN user_roles ur ON ur.membership_id=tm.id
       JOIN roles r ON r.id=ur.role_id AND r.tenant_id=tm.tenant_id
       WHERE tm.tenant_id=$1 AND tm.user_id=$2 AND tm.status='ACTIVE'
         AND (ur.factory_id IS NULL OR ur.factory_id=$3)`,
      [tenantId, userId, factoryId], { tenantId },
    );
    const roleIds = new Set(roleRows.rows.map((row) => String(row.role_id)));
    const acl = await this.database.query<DbRow>(
      `SELECT role_id::text AS role_id,target_type,target_id::text AS target_id,field_name,access_level
       FROM business_acl WHERE tenant_id=$1 AND factory_id=$2 AND target_type=$3 AND target_id=ANY($4::uuid[])`,
      [tenantId, factoryId, targetType, ids], { tenantId },
    );
    const groups = new Map<string, DbRow[]>();
    for (const row of acl.rows) {
      const key = String(row.target_id);
      groups.set(key, [...(groups.get(key) ?? []), row]);
    }
    const visible: Array<Record<string, unknown>> = [];
    for (const item of items) {
      const targetId = String(item.id);
      const grants = groups.get(targetId) ?? [];
      const objectGrants = grants.filter((grant) => grant.field_name === null || grant.field_name === undefined);
      if (objectGrants.length && !objectGrants.some((grant) => roleIds.has(String(grant.role_id)))) continue;
      const safe: Record<string, unknown> = { ...item };
      const fieldGroups = new Map<string, DbRow[]>();
      for (const grant of grants) {
        if (grant.field_name === null || grant.field_name === undefined) continue;
        const field = String(grant.field_name);
        fieldGroups.set(field, [...(fieldGroups.get(field) ?? []), grant]);
      }
      for (const [field, fieldGrants] of fieldGroups) {
        if (!fieldGrants.some((grant) => roleIds.has(String(grant.role_id)))) delete safe[field];
      }
      visible.push(safe);
    }
    return visible;
  }

  async assertTargetWriteAccess(scope: Scope, targetType: TargetType, targetId: string | null, fields: string[] = []) {
    this.validateScope(scope);
    this.validateTargetType(targetType);
    return this.database.transaction({ tenantId: scope.tenantId, userId: scope.userId }, async (client: PoolClient) => {
      let effectiveTargetId = targetId;
      if (targetType === 'BLUEPRINT' && !effectiveTargetId) {
        effectiveTargetId = String((await this.currentBlueprint(client, scope, true)).id);
      }
      if (!effectiveTargetId) throw new BadRequestException('targetId is required for this CBB target type');
      this.uuid(effectiveTargetId, 'targetId');
      await this.assertTargetWriteAccessInClient(client, scope, targetType, effectiveTargetId, fields);
      return { targetType, targetId: effectiveTargetId, allowed: true };
    });
  }

  async assertTargetWriteAccessInTransaction(
    client: PoolClient,
    scope: Scope,
    targetType: TargetType,
    targetId: string,
    fields: string[] = [],
  ) {
    this.validateScope(scope);
    this.validateTargetType(targetType);
    this.uuid(targetId, 'targetId');
    await this.assertTargetWriteAccessInClient(client, scope, targetType, targetId, fields);
    return { targetType, targetId, allowed: true };
  }

  async assertProposalWriteAccess(scope: Scope, proposalId: string) {
    this.validateScope(scope);
    this.uuid(proposalId, 'proposalId');
    const result = await this.database.query<DbRow>(
      `SELECT target_type,target_id::text AS target_id,proposal_type,proposed_state,proposed_payload
       FROM business_change_proposals WHERE id=$1 AND tenant_id=$2 AND factory_id=$3`,
      [proposalId, scope.tenantId, scope.factoryId], { tenantId: scope.tenantId },
    );
    const proposal = result.rows[0];
    if (!proposal) throw new NotFoundException('CBB proposal was not found in this factory');
    const targetType = String(proposal.target_type) as TargetType;
    const proposalType = String(proposal.proposal_type ?? '').trim().toUpperCase();
    let payload: Record<string, unknown> = {};
    if (proposal.proposed_payload && typeof proposal.proposed_payload === 'object' && !Array.isArray(proposal.proposed_payload)) {
      payload = proposal.proposed_payload as Record<string, unknown>;
    } else if (typeof proposal.proposed_payload === 'string') {
      try {
        const parsed: unknown = JSON.parse(proposal.proposed_payload);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) payload = parsed as Record<string, unknown>;
      } catch {
        throw new BadRequestException('CBB proposal payload is not valid JSON');
      }
    }
    const allowedFieldsByTarget: Record<TargetType, readonly string[]> = {
      BLUEPRINT: ['name', 'description', 'status', 'metadata'],
      ENTITY: ['entity_type', 'name', 'description', 'state', 'confidence', 'metadata'],
      RELATION: ['from_entity_id', 'to_entity_id', 'relation_type', 'state', 'confidence', 'metadata'],
      PROCESS: ['name', 'description', 'owner_ref', 'state', 'confidence', 'metadata'],
      PROCESS_STEP: ['process_id', 'sequence_no', 'name', 'description', 'owner_ref', 'inputs', 'outputs', 'state', 'confidence', 'metadata'],
      RULE: ['name', 'rule_type', 'description', 'expression_ref', 'state', 'confidence', 'metadata'],
      TERM: ['term', 'canonical_term', 'language_code', 'source_system', 'state', 'confidence', 'metadata'],
      EXCEPTION: ['name', 'description', 'trigger_ref', 'handling_ref', 'state', 'confidence', 'metadata'],
    };
    const fieldSet = new Set(Object.keys(payload).filter((key) => allowedFieldsByTarget[targetType]?.includes(key)));
    if (proposal.proposed_state) fieldSet.add('state');
    if (proposalType.includes('SET_STATE') || proposalType.includes('RETIRE') ||
        proposalType.includes('DELETE') || proposalType.includes('REMOVE') || proposalType.startsWith('VERIFY')) {
      fieldSet.add('state');
    }
    if (proposalType.includes('DESCRIPTION')) fieldSet.add('description');
    if (proposalType.includes('OWNER')) fieldSet.add('owner_ref');

    const resolvedTargetId = proposal.target_id ? String(proposal.target_id) : String((await this.database.query<DbRow>(
      'SELECT id::text AS id FROM business_blueprints WHERE tenant_id=$1 AND factory_id=$2 AND status=$3 LIMIT 1',
      [scope.tenantId, scope.factoryId, 'ACTIVE'], { tenantId: scope.tenantId },
    )).rows[0]?.id ?? '');
    await this.assertTargetWriteAccess(scope, targetType, resolvedTargetId, [...fieldSet]);
    return { allowed: true };
  }

  async assertConflictWriteAccess(scope: Scope, conflictId: string) {
    this.validateScope(scope);
    this.uuid(conflictId, 'conflictId');
    const result = await this.database.query<DbRow>(
      `SELECT subject_type,subject_id::text AS subject_id FROM business_conflicts
       WHERE id=$1 AND tenant_id=$2 AND factory_id=$3`,
      [conflictId, scope.tenantId, scope.factoryId], { tenantId: scope.tenantId },
    );
    const conflict = result.rows[0];
    if (!conflict) throw new NotFoundException('CBB conflict was not found in this factory');
    await this.assertTargetWriteAccess(scope, String(conflict.subject_type) as TargetType, String(conflict.subject_id));
    return { allowed: true };
  }

  private async assertTargetOwnerAccessInClient(
    client:PoolClient,scope:Scope,targetType:TargetType,targetId:string,ownerRoleId:string,
  ) {
    if(!isUUID(ownerRoleId)) throw new ForbiddenException('An explicit active target OWNER assignment is required');
    await client.query(
      'SELECT pg_advisory_xact_lock(hashtextextended($1,0))',
      [`cbb-acl-target:${scope.tenantId}:${scope.factoryId}:${targetType}:${targetId}`],
    );
    const roleRows=await client.query<DbRow>(
      `SELECT ur.role_id::text AS role_id
       FROM tenant_memberships tm JOIN user_roles ur ON ur.membership_id=tm.id
       JOIN users u ON u.id=tm.user_id AND u.status='ACTIVE'
       JOIN roles r ON r.id=ur.role_id AND r.tenant_id=tm.tenant_id
       WHERE tm.tenant_id=$1 AND tm.user_id=$2 AND tm.status='ACTIVE'
         AND ur.role_id=$3 AND (ur.factory_id IS NULL OR ur.factory_id=$4)
       FOR SHARE OF tm,ur,r`,
      [scope.tenantId,scope.userId,ownerRoleId,scope.factoryId],
    );
    if(!roleRows.rows.length) throw new ForbiddenException('The caller is not an active member of the assigned CBB OWNER role');
    const grants=await client.query<DbRow>(
      `SELECT role_id FROM business_acl
       WHERE tenant_id=$1 AND factory_id=$2 AND target_type=$3 AND target_id=$4
         AND role_id=$5 AND field_name IS NULL AND access_level='OWNER' FOR SHARE`,
      [scope.tenantId,scope.factoryId,targetType,targetId,ownerRoleId],
    );
    if(!grants.rows.length) throw new ForbiddenException('The assigned OWNER role no longer owns this CBB target');
  }

  private async assertBlueprintReadableInClient(
    client:PoolClient,scope:Scope,blueprintId:string,
  ):Promise<Set<string>> {
    await client.query(
      'SELECT pg_advisory_xact_lock(hashtextextended($1,0))',
      [`cbb-acl-target:${scope.tenantId}:${scope.factoryId}:BLUEPRINT:${blueprintId}`],
    );
    const roles=await client.query<DbRow>(
      `SELECT ur.role_id::text AS role_id
       FROM tenant_memberships tm
       JOIN user_roles ur ON ur.membership_id=tm.id
       JOIN users u ON u.id=tm.user_id AND u.status='ACTIVE'
       JOIN roles r ON r.id=ur.role_id AND r.tenant_id=tm.tenant_id
       WHERE tm.tenant_id=$1 AND tm.user_id=$2 AND tm.status='ACTIVE'
         AND (ur.factory_id IS NULL OR ur.factory_id=$3)
       FOR SHARE OF tm,ur,r,u`,
      [scope.tenantId,scope.userId,scope.factoryId],
    );
    const roleIds=new Set(roles.rows.map(row=>String(row.role_id)));
    const grants=await client.query<DbRow>(
      `SELECT role_id::text AS role_id FROM business_acl
       WHERE tenant_id=$1 AND factory_id=$2 AND target_type='BLUEPRINT'
         AND target_id=$3 AND field_name IS NULL FOR SHARE`,
      [scope.tenantId,scope.factoryId,blueprintId],
    );
    if(grants.rows.length && !grants.rows.some(row=>roleIds.has(String(row.role_id)))) {
      throw new NotFoundException('CBB blueprint was not found or is not visible to this role');
    }
    return roleIds;
  }

  private async isTargetReadableInClient(
    client:PoolClient,scope:Scope,targetType:Exclude<TargetType,'BLUEPRINT'>,
    targetId:string,blueprintVersionId:string,roleIds:ReadonlySet<string>,
  ):Promise<boolean> {
    await client.query(
      'SELECT pg_advisory_xact_lock(hashtextextended($1,0))',
      [`cbb-acl-target:${scope.tenantId}:${scope.factoryId}:${targetType}:${targetId}`],
    );
    const grants=await client.query<DbRow>(
      `SELECT role_id::text AS role_id,field_name,access_level
       FROM business_acl
       WHERE tenant_id=$1 AND factory_id=$2 AND target_type=$3 AND target_id=$4
       FOR SHARE`,
      [scope.tenantId,scope.factoryId,targetType,targetId],
    );
    const objectGrants=grants.rows.filter(row=>row.field_name===null||row.field_name===undefined);
    if(objectGrants.length && !objectGrants.some(row=>roleIds.has(String(row.role_id)))) return false;

    if(targetType==='RELATION') {
      const relation=await client.query<DbRow>(
        `SELECT from_entity_id::text AS from_entity_id,to_entity_id::text AS to_entity_id
         FROM business_relations
         WHERE id=$1 AND tenant_id=$2 AND factory_id=$3 AND blueprint_version_id=$4
         FOR SHARE`,
        [targetId,scope.tenantId,scope.factoryId,blueprintVersionId],
      );
      const row=relation.rows[0];
      if(!row) return false;
      const fromVisible=await this.isTargetReadableInClient(
        client,scope,'ENTITY',String(row.from_entity_id),blueprintVersionId,roleIds,
      );
      if(!fromVisible) return false;
      const toVisible=await this.isTargetReadableInClient(
        client,scope,'ENTITY',String(row.to_entity_id),blueprintVersionId,roleIds,
      );
      if(!toVisible) return false;
    } else if(targetType==='PROCESS_STEP') {
      const step=await client.query<DbRow>(
        `SELECT process_id::text AS process_id
         FROM business_process_steps
         WHERE id=$1 AND tenant_id=$2 AND factory_id=$3 AND blueprint_version_id=$4
         FOR SHARE`,
        [targetId,scope.tenantId,scope.factoryId,blueprintVersionId],
      );
      const processId=step.rows[0]?.process_id;
      if(!processId) return false;
      const parentVisible=await this.isTargetReadableInClient(
        client,scope,'PROCESS',String(processId),blueprintVersionId,roleIds,
      );
      if(!parentVisible) return false;
    }
    return true;
  }

  private async assertBlueprintOwnerAccessInClient(client: PoolClient, scope: Scope, blueprintId: string) {
    await client.query(
      'SELECT pg_advisory_xact_lock(hashtextextended($1,0))',
      [`cbb-acl-target:${scope.tenantId}:${scope.factoryId}:BLUEPRINT:${blueprintId}`],
    );
    const roles = await client.query<DbRow>(
      `SELECT ur.role_id::text AS role_id
       FROM tenant_memberships tm JOIN user_roles ur ON ur.membership_id=tm.id
       JOIN users u ON u.id=tm.user_id AND u.status='ACTIVE'
       JOIN roles r ON r.id=ur.role_id AND r.tenant_id=tm.tenant_id
       WHERE tm.tenant_id=$1 AND tm.user_id=$2 AND tm.status='ACTIVE'
         AND (ur.factory_id IS NULL OR ur.factory_id=$3)
       FOR SHARE OF tm,ur,r`,
      [scope.tenantId, scope.userId, scope.factoryId],
    );
    const roleIds = [...new Set(roles.rows.map((row) => String(row.role_id)))];
    if (!roleIds.length) throw new ForbiddenException('An active tenant role with explicit CBB Blueprint OWNER access is required');
    const grants = await client.query<DbRow>(
      `SELECT role_id::text AS role_id FROM business_acl
       WHERE tenant_id=$1 AND factory_id=$2 AND target_type='BLUEPRINT'
         AND target_id=$3 AND field_name IS NULL AND access_level='OWNER'
         AND role_id=ANY($4::uuid[]) FOR SHARE`,
      [scope.tenantId, scope.factoryId, blueprintId, roleIds],
    );
    if (!grants.rows.length) {
      throw new ForbiddenException('CBB rollback approval requires an explicit OWNER grant on the active Blueprint');
    }
  }

  private async assertTargetWriteAccessInClient(
    client: PoolClient,
    scope: Scope,
    targetType: TargetType,
    targetId: string,
    fields: string[] = [],
  ) {
    await client.query(
      'SELECT pg_advisory_xact_lock(hashtextextended($1,0))',
      [`cbb-acl-target:${scope.tenantId}:${scope.factoryId}:${targetType}:${targetId}`],
    );
    const roleRows = await client.query<DbRow>(
      `SELECT ur.role_id::text AS role_id
       FROM tenant_memberships tm JOIN user_roles ur ON ur.membership_id=tm.id
       JOIN roles r ON r.id=ur.role_id AND r.tenant_id=tm.tenant_id
       WHERE tm.tenant_id=$1 AND tm.user_id=$2 AND tm.status='ACTIVE'
         AND (ur.factory_id IS NULL OR ur.factory_id=$3)`,
      [scope.tenantId, scope.userId, scope.factoryId],
    );
    const roleIds = new Set(roleRows.rows.map((row) => String(row.role_id)));
    const grants = await client.query<DbRow>(
      `SELECT role_id::text AS role_id,field_name,access_level FROM business_acl
       WHERE tenant_id=$1 AND factory_id=$2 AND target_type=$3 AND target_id=$4 FOR SHARE`,
      [scope.tenantId, scope.factoryId, targetType, targetId],
    );
    const objectGrants = grants.rows.filter((row) => row.field_name === null || row.field_name === undefined);
    if (objectGrants.length && !objectGrants.some((row) =>
      roleIds.has(String(row.role_id)) && ['EDIT','OWNER'].includes(String(row.access_level)))) {
      throw new ForbiddenException('CBB target is read-only or restricted for this role');
    }
    for (const field of fields) {
      const fieldGrants = grants.rows.filter((row) => String(row.field_name ?? '').toLowerCase() === field.toLowerCase());
      if (fieldGrants.length && !fieldGrants.some((row) =>
        roleIds.has(String(row.role_id)) && ['EDIT','OWNER'].includes(String(row.access_level)))) {
        throw new ForbiddenException('CBB field ' + field + ' is read-only or restricted for this role');
      }
    }
  }

  private async assertTargetReadable(tenantId: string, factoryId: string, userId: string, targetType: TargetType, targetId: string) {
    const result = await this.filterItemsByAcl(tenantId, factoryId, userId, targetType, [{ id: targetId }]);
    if (!result.length) throw new NotFoundException('CBB target was not found or is not visible to this role');
  }

  private async currentBlueprint(client: PoolClient, scope: Scope, lock = false) {
    const result = await client.query<DbRow>(
      `SELECT id::text AS id,current_version_id::text AS current_version_id
       FROM business_blueprints WHERE tenant_id=$1 AND factory_id=$2 AND status='ACTIVE' ${lock ? 'FOR UPDATE' : ''} LIMIT 1`,
      [scope.tenantId, scope.factoryId],
    );
    const row = result.rows[0];
    if (!row || !row.current_version_id) throw new NotFoundException('An active CBB blueprint/version was not found');
    return { id: String(row.id), current_version_id: String(row.current_version_id) };
  }

  private async assertTarget(
    client: PoolClient, scope: Scope, targetType: TargetType, targetId: string, blueprintId: string, versionId: string,
  ) {
    if (targetType === 'BLUEPRINT') {
      if (targetId !== blueprintId) throw new NotFoundException('CBB blueprint target was not found in this factory');
      return;
    }
    const table = TARGET_TABLE[targetType as Exclude<TargetType, 'BLUEPRINT'>];
    const result = await client.query<DbRow>(
      `SELECT id FROM ${table} WHERE id=$1 AND tenant_id=$2 AND factory_id=$3 AND blueprint_version_id=$4 LIMIT 1 FOR SHARE`,
      [targetId, scope.tenantId, scope.factoryId, versionId],
    );
    if (!result.rows[0]) throw new NotFoundException('CBB target was not found in the current blueprint version');
  }

  private validateScope(scope: Scope) {
    this.validateReadScope(scope.tenantId, scope.factoryId);
    this.uuid(scope.userId, 'userId');
  }
  private validateReadScope(tenantId: string, factoryId: string) {
    this.uuid(tenantId, 'tenantId');
    this.uuid(factoryId, 'factoryId');
  }
  private uuid(value: string, field: string) {
    if (!isUUID(value)) throw new BadRequestException(field + ' must be a valid UUID');
  }
  private validateTargetType(value: string): asserts value is TargetType {
    if (!['BLUEPRINT','ENTITY','RELATION','PROCESS','PROCESS_STEP','RULE','TERM','EXCEPTION'].includes(value)) {
      throw new BadRequestException('Unsupported CBB target type');
    }
  }
  private requiredText(value: string, field: string, max: number) {
    if (typeof value !== 'string') throw new BadRequestException(field + ' is required');
    const normalized = value.trim();
    if (!normalized || normalized.length > max) throw new BadRequestException(field + ' must contain 1-' + max + ' characters');
    return normalized;
  }
}
