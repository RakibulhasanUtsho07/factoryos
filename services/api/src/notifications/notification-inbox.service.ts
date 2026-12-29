import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { isUUID } from 'class-validator';
import type { QueryResultRow } from 'pg';
import type { OutboxEvent } from '../outbox/outbox-event.contract';
import { DatabaseService } from '../database/database.service';
import type { AcknowledgeOperationalNotificationDto } from './notifications.dto';

export interface NotificationContext {
  userId:string;tenantId:string;factoryId:string;requestId?:string|null;traceId?:string|null;
}
type Row=QueryResultRow;

@Injectable()
export class NotificationInboxService {
  constructor(private readonly database:DatabaseService){}

  async enqueueUtilityThreshold(event:OutboxEvent){
    const c=this.eventScope(event);
    const p=event.payload;
    const policyId=this.requiredUuid(p.policy_id,'policy_id');
    const alertId=this.requiredUuid(p.alert_id,'alert_id');
    const observed=this.scalar(p.observed_value,'observed_value');
    const threshold=this.scalar(p.threshold,'threshold');
    const metric=this.requiredText(p.metric,'metric',24);
    const unit=this.requiredText(p.unit_code,'unit_code',24);
    const severity=this.severity(p.severity);
    const title=`Utility ${metric.toLowerCase()} threshold exceeded`;
    const body=`Observed ${observed} ${unit}; configured threshold ${threshold} ${unit}. Source alert ${alertId} requires review.`;
    return this.database.transaction(async client=>{
      const recipients=await client.query<Row>(
        `WITH recipient_ids AS (
           SELECT p.created_by_user_id AS user_id
             FROM utility_threshold_policies p
            WHERE p.id=$3::uuid AND p.tenant_id=$1::uuid AND p.factory_id=$2::uuid
           UNION
           SELECT tm.user_id
             FROM tenant_memberships tm
             JOIN users u ON u.id=tm.user_id AND u.status='ACTIVE'
             JOIN user_roles ur ON ur.membership_id=tm.id AND (ur.factory_id IS NULL OR ur.factory_id=$2::uuid)
             JOIN roles r ON r.id=ur.role_id AND r.tenant_id=tm.tenant_id
            WHERE tm.tenant_id=$1::uuid AND tm.status='ACTIVE'
              AND r.code IN ('ORG_ADMIN','FACTORY_MANAGER')
         )
         SELECT DISTINCT x.user_id::text AS user_id
           FROM recipient_ids x
           JOIN users u ON u.id=x.user_id AND u.status='ACTIVE'
           JOIN tenant_memberships tm ON tm.user_id=u.id AND tm.tenant_id=$1::uuid AND tm.status='ACTIVE'
          ORDER BY x.user_id::text`,
        [c.tenantId,c.factoryId,policyId]);
      if(!recipients.rows.length)throw new Error('No active utility notification recipient is configured for the alert');
      let created=0;
      for(const recipient of recipients.rows){
        const result=await client.query(
          `INSERT INTO operational_notifications(
             tenant_id,factory_id,recipient_user_id,source_event_id,source_event_type,aggregate_type,aggregate_id,
             category,severity,title,body,action_required,row_version,payload,correlation_id)
           VALUES($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5,$6,$7::uuid,'UTILITY_THRESHOLD',$8,$9,$10,TRUE,1,$11::jsonb,$12::uuid)
           ON CONFLICT(tenant_id,factory_id,recipient_user_id,source_event_id) DO NOTHING`,
          [c.tenantId,c.factoryId,String(recipient.user_id),event.id,event.eventType,event.aggregateType,event.aggregateId,
            severity,title,body,JSON.stringify({alert_id:alertId,policy_id:policyId,metric,observed_value:observed,
              threshold_value:threshold,unit_code:unit,source_event_id:event.id}),c.correlationId]);
        created+=result.rowCount??0;
      }
      return {recipients:recipients.rows.length,created,replayed:created===0};
    },{tenantId:c.tenantId,userId:null,requestId:event.id,traceId:c.correlationId});
  }

  async enqueueEhsLifecycle(event:OutboxEvent){
    const c=this.eventScope(event);
    const p=event.payload;
    const entityType=this.requiredText(p.entity_type,'entity_type',32);
    const entityId=this.requiredUuid(p.entity_id,'entity_id');
    const action=this.requiredText(p.action,'action',64);
    const version=this.positiveInt(p.version,'version');
    const allowed=['EMERGENCY_DRILL','DRILL_ATTENDANCE','DRILL_RESPONSE','CHEMICAL_SDS','CONTRACTOR_INDUCTION'];
    if(!allowed.includes(entityType))throw new BadRequestException('Unsupported EHS notification entity type');
    const title=`EHS ${entityType.toLowerCase().replace(/_/g,' ')}: ${action.toLowerCase().replace(/_/g,' ')}`;
    const body=`EHS record ${entityId} changed to ${action} at version ${version}. Review the factory-scoped source record and take the next required action.`;
    const severity=entityType==='EMERGENCY_DRILL'?'HIGH':'MEDIUM';
    return this.database.transaction(async client=>{
      const recipients=await client.query<Row>(
        `WITH responsible_ids AS (
           SELECT owner_user_id AS user_id FROM ehs_emergency_drills
            WHERE $3='EMERGENCY_DRILL' AND id=$4::uuid AND tenant_id=$1::uuid AND factory_id=$2::uuid
           UNION
           SELECT d.owner_user_id FROM ehs_drill_attendance a
             JOIN ehs_emergency_drills d ON d.id=a.drill_id AND d.tenant_id=a.tenant_id AND d.factory_id=a.factory_id
            WHERE $3='DRILL_ATTENDANCE' AND a.id=$4::uuid AND a.tenant_id=$1::uuid AND a.factory_id=$2::uuid
           UNION
           SELECT d.owner_user_id FROM ehs_drill_responses r
             JOIN ehs_emergency_drills d ON d.id=r.drill_id AND d.tenant_id=r.tenant_id AND d.factory_id=r.factory_id
            WHERE $3='DRILL_RESPONSE' AND r.id=$4::uuid AND r.tenant_id=$1::uuid AND r.factory_id=$2::uuid
           UNION
           SELECT created_by_user_id FROM ehs_chemical_sds_registry
            WHERE $3='CHEMICAL_SDS' AND id=$4::uuid AND tenant_id=$1::uuid AND factory_id=$2::uuid
           UNION
           SELECT recorded_by_user_id FROM ehs_contractor_inductions
            WHERE $3='CONTRACTOR_INDUCTION' AND id=$4::uuid AND tenant_id=$1::uuid AND factory_id=$2::uuid
         ), manager_ids AS (
           SELECT tm.user_id
             FROM tenant_memberships tm
             JOIN users u ON u.id=tm.user_id AND u.status='ACTIVE'
             JOIN user_roles ur ON ur.membership_id=tm.id AND (ur.factory_id IS NULL OR ur.factory_id=$2::uuid)
             JOIN roles r ON r.id=ur.role_id AND r.tenant_id=tm.tenant_id
            WHERE tm.tenant_id=$1::uuid AND tm.status='ACTIVE'
              AND r.code IN ('ORG_ADMIN','FACTORY_MANAGER','EHS_MANAGER')
         ), recipient_ids AS (
           SELECT user_id FROM responsible_ids
           UNION SELECT user_id FROM manager_ids
         )
         SELECT DISTINCT x.user_id::text AS user_id
           FROM recipient_ids x
           JOIN users u ON u.id=x.user_id AND u.status='ACTIVE'
           JOIN tenant_memberships tm ON tm.user_id=u.id AND tm.tenant_id=$1::uuid AND tm.status='ACTIVE'
          ORDER BY x.user_id::text`,
        [c.tenantId,c.factoryId,entityType,entityId]);
      if(!recipients.rows.length)throw new Error('No active EHS notification recipient is configured for the lifecycle event');
      let created=0;
      for(const recipient of recipients.rows){
        const result=await client.query(
          `INSERT INTO operational_notifications(
             tenant_id,factory_id,recipient_user_id,source_event_id,source_event_type,aggregate_type,aggregate_id,
             category,severity,title,body,action_required,row_version,payload,correlation_id)
           VALUES($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5,$6,$7::uuid,'EHS_LIFECYCLE',$8,$9,$10,TRUE,1,$11::jsonb,$12::uuid)
           ON CONFLICT(tenant_id,factory_id,recipient_user_id,source_event_id) DO NOTHING`,
          [c.tenantId,c.factoryId,String(recipient.user_id),event.id,event.eventType,event.aggregateType,event.aggregateId,
            severity,title,body,JSON.stringify({entity_type:entityType,entity_id:entityId,action,version,source_event_id:event.id}),
            c.correlationId]);
        created+=result.rowCount??0;
      }
      return {recipients:recipients.rows.length,created,replayed:created===0};
    },{tenantId:c.tenantId,userId:null,requestId:event.id,traceId:c.correlationId});
  }

  async enqueueCbbStaleness(event:OutboxEvent){
    const c=this.eventScope(event);
    const p=event.payload;
    const reviewId=this.requiredUuid(p.staleness_review_id,'staleness_review_id');
    const blueprintId=this.requiredUuid(p.blueprint_id,'blueprint_id');
    const blueprintVersionId=this.requiredUuid(p.blueprint_version_id,'blueprint_version_id');
    const targetId=this.requiredUuid(p.target_id,'target_id');
    const targetType=this.requiredText(p.target_type,'target_type',30).toUpperCase();
    if(!['ENTITY','RELATION','PROCESS','PROCESS_STEP','RULE','TERM','EXCEPTION'].includes(targetType))
      throw new Error('Unsupported CBB staleness notification target type');
    const reviewVersion=this.positiveInt(p.review_version,'review_version');
    const thresholdDays=this.positiveInt(p.threshold_days,'threshold_days');
    return this.database.transaction(async client=>{
      const currentReview=await client.query<Row>(
        `SELECT id::text AS id FROM business_cbb_staleness_reviews
         WHERE id=$1::uuid AND tenant_id=$2::uuid AND factory_id=$3::uuid
           AND blueprint_id=$4::uuid AND blueprint_version_id=$5::uuid
           AND target_type=$6 AND target_id=$7::uuid AND review_version=$8
           AND review_status='OPEN' AND owner_notification_event_id=$9::uuid
           AND EXISTS (
             SELECT 1 FROM business_blueprints active_blueprint
             WHERE active_blueprint.id=$4::uuid AND active_blueprint.tenant_id=$2::uuid
               AND active_blueprint.factory_id=$3::uuid AND active_blueprint.status='ACTIVE'
               AND active_blueprint.current_version_id=$5::uuid
           )
         FOR UPDATE`,
        [reviewId,c.tenantId,c.factoryId,blueprintId,blueprintVersionId,targetType,targetId,reviewVersion,event.id]);
      if(!currentReview.rows.length)
        return {recipients:0,created:0,replayed:true,staleRequest:true};
      const recipients=await client.query<Row>(
        `WITH target_owner_grants AS (
           SELECT role_id FROM business_acl
            WHERE tenant_id=$1::uuid AND factory_id=$2::uuid AND target_type=$3
              AND target_id=$4::uuid AND field_name IS NULL AND access_level='OWNER'
         ), owner_grants AS (
           SELECT role_id,TRUE AS is_target_owner FROM target_owner_grants
           UNION ALL
           SELECT role_id,FALSE AS is_target_owner FROM business_acl
            WHERE tenant_id=$1::uuid AND factory_id=$2::uuid AND target_type='BLUEPRINT'
              AND target_id=$5::uuid AND field_name IS NULL AND access_level='OWNER'
              AND NOT EXISTS (SELECT 1 FROM target_owner_grants)
         ), eligible AS (
           SELECT tm.user_id,g.is_target_owner
           FROM owner_grants g
           JOIN tenant_memberships tm ON tm.tenant_id=$1::uuid AND tm.status='ACTIVE'
           JOIN users u ON u.id=tm.user_id AND u.status='ACTIVE'
           JOIN user_roles ur ON ur.membership_id=tm.id AND ur.role_id=g.role_id
             AND (ur.factory_id IS NULL OR ur.factory_id=$2::uuid)
         )
         SELECT user_id::text AS user_id,bool_or(is_target_owner) AS is_target_owner
         FROM eligible GROUP BY user_id ORDER BY user_id::text`,
        [c.tenantId,c.factoryId,targetType,targetId,blueprintId]);
      if(!recipients.rows.length)
        throw new Error('No active CBB OWNER recipient is configured; the owner notification remains retryable');
      let created=0;
      for(const recipient of recipients.rows){
        const isTargetOwner=recipient.is_target_owner===true;
        const title=isTargetOwner
          ? 'CBB evidence requires owner reconfirmation'
          : 'CBB target has no active OWNER assignment';
        const body=isTargetOwner
          ? `CBB ${targetType.toLowerCase().replace(/_/g,' ')} ${targetId} has aging accepted support. Add newer supporting evidence, obtain an independent ACCEPT decision, then reconfirm as the assigned target OWNER.`
          : `CBB ${targetType.toLowerCase().replace(/_/g,' ')} ${targetId} has no active target-level OWNER assignment. This is an escalation only: assign an active target OWNER in Business Profile Access. A Blueprint OWNER cannot perform the target-owner reconfirmation for this task.`;
        const result=await client.query(
          `INSERT INTO operational_notifications(
             tenant_id,factory_id,recipient_user_id,source_event_id,source_event_type,aggregate_type,aggregate_id,
             category,severity,title,body,action_required,row_version,payload,correlation_id)
           VALUES($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5,$6,$7::uuid,'CBB_STALENESS','HIGH',
             $8,$9,TRUE,1,$10::jsonb,$11::uuid)
           ON CONFLICT(tenant_id,factory_id,recipient_user_id,source_event_id) DO NOTHING`,
          [c.tenantId,c.factoryId,String(recipient.user_id),event.id,event.eventType,event.aggregateType,
            targetId,title,body,JSON.stringify({staleness_review_id:reviewId,review_version:reviewVersion,
              blueprint_id:blueprintId,blueprint_version_id:blueprintVersionId,target_type:targetType,
              target_id:targetId,threshold_days:thresholdDays,is_target_owner:isTargetOwner,
              source_event_id:event.id}),c.correlationId??null]);
        created+=result.rowCount??0;
      }
      await client.query(
        `UPDATE business_cbb_staleness_reviews
         SET owner_notification_status='ENQUEUED'
         WHERE id=$1::uuid AND tenant_id=$2::uuid AND factory_id=$3::uuid
           AND owner_notification_event_id=$4::uuid AND review_version=$5 AND review_status='OPEN'`,
        [reviewId,c.tenantId,c.factoryId,event.id,reviewVersion]);
      return {recipients:recipients.rows.length,created,replayed:created===0,staleRequest:false};
    },{tenantId:c.tenantId,userId:null,requestId:event.id,traceId:c.correlationId});
  }

  private currentCbbNotificationFence(alias:string) {
    return `(
      ${alias}.category <> 'CBB_STALENESS'
      OR EXISTS (
        SELECT 1 FROM business_cbb_staleness_reviews sr
        WHERE sr.id=NULLIF(${alias}.payload->>'staleness_review_id','')::uuid
          AND sr.tenant_id=${alias}.tenant_id AND sr.factory_id=${alias}.factory_id
          AND sr.blueprint_id=NULLIF(${alias}.payload->>'blueprint_id','')::uuid
          AND sr.blueprint_version_id=NULLIF(${alias}.payload->>'blueprint_version_id','')::uuid
          AND sr.target_type=${alias}.payload->>'target_type'
          AND sr.target_id=NULLIF(${alias}.payload->>'target_id','')::uuid
          AND sr.review_version=NULLIF(${alias}.payload->>'review_version','')::integer
          AND sr.review_status='OPEN'
          AND sr.owner_notification_event_id=${alias}.source_event_id
          AND sr.owner_notification_status='ENQUEUED'
          AND EXISTS (
            SELECT 1 FROM business_blueprints active_blueprint
            WHERE active_blueprint.id=sr.blueprint_id
              AND active_blueprint.tenant_id=sr.tenant_id
              AND active_blueprint.factory_id=sr.factory_id
              AND active_blueprint.status='ACTIVE'
              AND active_blueprint.current_version_id=sr.blueprint_version_id
          )
          AND (
            (
              COALESCE((${alias}.payload->>'is_target_owner')::boolean,FALSE)
              AND EXISTS (
                SELECT 1 FROM business_acl target_acl
                JOIN roles r ON r.id=target_acl.role_id AND r.tenant_id=target_acl.tenant_id
                JOIN user_roles ur ON ur.role_id=target_acl.role_id
                JOIN tenant_memberships tm ON tm.id=ur.membership_id AND tm.user_id=${alias}.recipient_user_id
                  AND tm.tenant_id=${alias}.tenant_id AND tm.status='ACTIVE'
                JOIN users u ON u.id=tm.user_id AND u.status='ACTIVE'
                WHERE target_acl.tenant_id=${alias}.tenant_id AND target_acl.factory_id=${alias}.factory_id
                  AND target_acl.target_type=${alias}.payload->>'target_type'
                  AND target_acl.target_id=NULLIF(${alias}.payload->>'target_id','')::uuid
                  AND target_acl.field_name IS NULL AND target_acl.access_level='OWNER'
                  AND (ur.factory_id IS NULL OR ur.factory_id=${alias}.factory_id)
              )
            )
            OR (
              NOT COALESCE((${alias}.payload->>'is_target_owner')::boolean,FALSE)
              AND NOT EXISTS (
                SELECT 1 FROM business_acl target_acl
                WHERE target_acl.tenant_id=${alias}.tenant_id AND target_acl.factory_id=${alias}.factory_id
                  AND target_acl.target_type=${alias}.payload->>'target_type'
                  AND target_acl.target_id=NULLIF(${alias}.payload->>'target_id','')::uuid
                  AND target_acl.field_name IS NULL AND target_acl.access_level='OWNER'
              )
              AND EXISTS (
                SELECT 1 FROM business_acl blueprint_acl
                JOIN roles r ON r.id=blueprint_acl.role_id AND r.tenant_id=blueprint_acl.tenant_id
                JOIN user_roles ur ON ur.role_id=blueprint_acl.role_id
                JOIN tenant_memberships tm ON tm.id=ur.membership_id AND tm.user_id=${alias}.recipient_user_id
                  AND tm.tenant_id=${alias}.tenant_id AND tm.status='ACTIVE'
                JOIN users u ON u.id=tm.user_id AND u.status='ACTIVE'
                WHERE blueprint_acl.tenant_id=${alias}.tenant_id AND blueprint_acl.factory_id=${alias}.factory_id
                  AND blueprint_acl.target_type='BLUEPRINT'
                  AND blueprint_acl.target_id=NULLIF(${alias}.payload->>'blueprint_id','')::uuid
                  AND blueprint_acl.field_name IS NULL AND blueprint_acl.access_level='OWNER'
                  AND (ur.factory_id IS NULL OR ur.factory_id=${alias}.factory_id)
              )
            )
          )
      )
    )`;
  }

  async listInbox(c:NotificationContext,limitRaw?:number,status?:string){
    this.scope(c);
    const limit=limitRaw??50;
    if(!Number.isInteger(limit)||limit<1||limit>200)throw new BadRequestException('limit must be between 1 and 200');
    if(status&&!['UNREAD','ACKNOWLEDGED'].includes(status))throw new BadRequestException('Invalid notification status');
    const values:unknown[]=[c.tenantId,c.factoryId,c.userId];
    const where=['n.tenant_id=$1::uuid','n.factory_id=$2::uuid','n.recipient_user_id=$3::uuid',this.currentCbbNotificationFence('n')];
    if(status){values.push(status);where.push(`status=$${values.length}`);}
    values.push(limit);
    const result=await this.database.query<Row>(
      `SELECT n.id::text AS id,n.source_event_id::text AS source_event_id,n.source_event_type,n.aggregate_type,
        n.aggregate_id::text AS aggregate_id,n.category,n.severity,n.title,n.body,n.action_required,n.status,
        n.row_version::int AS row_version,n.payload,n.acknowledged_by_user_id::text AS acknowledged_by_user_id,
        n.acknowledged_at::text AS acknowledged_at,n.last_change_reason,n.created_at::text AS created_at,
        n.updated_at::text AS updated_at
       FROM operational_notifications n WHERE ${where.join(' AND ')}
       ORDER BY CASE n.status WHEN 'UNREAD' THEN 0 ELSE 1 END,n.created_at DESC,n.id LIMIT ${values.length}`,
      values,{tenantId:c.tenantId,userId:c.userId});
    return {items:result.rows};
  }

  async listHistory(c:NotificationContext,id:string,limitRaw?:number,offsetRaw?:number){
    this.scope(c);this.uuid(id,'notificationId');
    const limit=limitRaw??50;
    if(!Number.isInteger(limit)||limit<1||limit>100)
      throw new BadRequestException('limit must be between 1 and 100');
    const offset=offsetRaw??0;
    if(!Number.isInteger(offset)||offset<0||offset>10000)
      throw new BadRequestException('offset must be between 0 and 10000');
    const result=await this.database.query<Row>(
      `WITH authorized_notification AS (
         SELECT n.id FROM operational_notifications n
         WHERE n.id=$1::uuid AND n.tenant_id=$2::uuid AND n.factory_id=$3::uuid
           AND n.recipient_user_id=$4::uuid AND ${this.currentCbbNotificationFence('n')}
       ), history AS (
         SELECT a.id::text AS id,a.notification_version::int AS notification_version,
           a.action,a.from_status,a.to_status,a.actor_user_id::text AS actor_user_id,
           a.reason,a.correlation_id::text AS correlation_id,a.created_at
         FROM operational_notification_audit_events a
         JOIN authorized_notification n ON n.id=a.notification_id
         WHERE a.tenant_id=$2::uuid AND a.factory_id=$3::uuid AND a.notification_id=$1::uuid
       ), page AS (
         SELECT * FROM history ORDER BY created_at DESC,id DESC LIMIT $5 OFFSET $6
       ), totals AS (
         SELECT COUNT(*)::int AS total FROM history
       ), authorization AS (
         SELECT EXISTS(SELECT 1 FROM authorized_notification) AS authorized
       )
       SELECT authorization.authorized,totals.total,page.id,page.notification_version,page.action,
         page.from_status,page.to_status,page.actor_user_id,page.reason,page.correlation_id,
         page.created_at::text AS created_at
       FROM authorization CROSS JOIN totals LEFT JOIN page ON TRUE
       ORDER BY page.created_at DESC NULLS LAST,page.id DESC NULLS LAST`,
      [id,c.tenantId,c.factoryId,c.userId,limit,offset],{tenantId:c.tenantId,userId:c.userId});
    const first=result.rows[0];
    if(!first||first.authorized!==true)
      throw new NotFoundException('Operational notification was not found in this factory inbox');
    const items=result.rows.filter(row=>typeof row.id==='string').map(row=>({
      id:row.id,
      notification_version:Number(row.notification_version),
      action:row.action,
      from_status:row.from_status,
      to_status:row.to_status,
      actor_user_id:row.actor_user_id,
      reason:row.reason,
      correlation_id:row.correlation_id,
      created_at:row.created_at,
    }));
    const total=Math.max(0,Number(first.total)||0);
    return {items,pagination:{limit,offset,total,has_more:offset+items.length<total}};
  }

  async acknowledge(c:NotificationContext,id:string,dto:AcknowledgeOperationalNotificationDto){
    this.scope(c);this.uuid(id,'notificationId');
    const reason=this.requiredText(dto.reason,'reason',2000);
    return this.database.transaction(async client=>{
      const query=await client.query<Row>(
        `SELECT n.id::text AS id,n.status,n.row_version::int AS row_version
         FROM operational_notifications n WHERE n.id=$1::uuid AND n.tenant_id=$2::uuid AND n.factory_id=$3::uuid
           AND n.recipient_user_id=$4::uuid AND ${this.currentCbbNotificationFence('n')} FOR UPDATE OF n`,
        [id,c.tenantId,c.factoryId,c.userId]);
      const row=query.rows[0];
      if(!row)throw new NotFoundException('Operational notification was not found in this factory inbox');
      if(Number(row.row_version)!==dto.expected_version)throw new ConflictException('Notification version is stale');
      if(row.status!=='UNREAD')throw new ConflictException('Only an unread notification can be acknowledged');
      const updated=await client.query(
        `UPDATE operational_notifications AS n SET status='ACKNOWLEDGED',row_version=row_version+1,
          acknowledged_by_user_id=$5::uuid,acknowledged_at=clock_timestamp(),updated_by_user_id=$5::uuid,
          last_change_reason=$6,updated_at=clock_timestamp()
         WHERE n.id=$1::uuid AND n.tenant_id=$2::uuid AND n.factory_id=$3::uuid
           AND n.recipient_user_id=$4::uuid AND n.status='UNREAD' AND n.row_version=$7
           AND ${this.currentCbbNotificationFence('n')}`,
        [id,c.tenantId,c.factoryId,c.userId,c.userId,reason,dto.expected_version]);
      if((updated.rowCount??0)!==1)
        throw new ConflictException('Notification is no longer current or cannot be acknowledged');
      const final=await client.query<Row>(
        `SELECT id::text AS id,status,row_version::int AS row_version,acknowledged_by_user_id::text AS acknowledged_by_user_id,
          acknowledged_at::text AS acknowledged_at,last_change_reason,updated_at::text AS updated_at
         FROM operational_notifications WHERE id=$1::uuid AND tenant_id=$2::uuid AND factory_id=$3::uuid`,
        [id,c.tenantId,c.factoryId]);
      return final.rows[0];
    },{tenantId:c.tenantId,userId:c.userId,requestId:c.requestId,traceId:c.traceId});
  }

  private eventScope(event:OutboxEvent){
    if(!isUUID(event.tenantId)||!event.factoryId||!isUUID(event.factoryId)||!isUUID(event.id))
      throw new Error('Notification source event requires valid tenant, factory and source event identifiers');
    return {tenantId:event.tenantId,factoryId:event.factoryId,correlationId:event.correlationId&&isUUID(event.correlationId)?event.correlationId:null};
  }
  private scope(c:NotificationContext){
    for(const [field,value] of Object.entries({userId:c.userId,tenantId:c.tenantId,factoryId:c.factoryId}))this.uuid(value,field);
  }
  private uuid(v:string,field:string){if(!isUUID(v))throw new BadRequestException(field+' must be a UUID');return v;}
  private requiredUuid(v:unknown,field:string){if(typeof v!=='string'||!isUUID(v))throw new Error('Invalid notification event field '+field);return v;}
  private requiredText(v:unknown,field:string,max:number){if(typeof v!=='string'||!v.trim()||v.length>max)throw new Error('Invalid notification event field '+field);return v.trim();}
  private scalar(v:unknown,field:string){if((typeof v!=='string'&&typeof v!=='number')||!String(v).trim()||String(v).length>80)throw new Error('Invalid notification event field '+field);return String(v);}
  private positiveInt(v:unknown,field:string){const n=Number(v);if(!Number.isSafeInteger(n)||n<1)throw new Error('Invalid notification event field '+field);return n;}
  private severity(v:unknown):'LOW'|'MEDIUM'|'HIGH'|'CRITICAL'{
    if(v!=='LOW'&&v!=='MEDIUM'&&v!=='HIGH'&&v!=='CRITICAL')throw new Error('Invalid utility alert severity');
    return v;
  }
}
