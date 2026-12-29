import { jest } from '@jest/globals';
import { DatabaseService } from '../database/database.service';
import { NotificationInboxService } from './notification-inbox.service';
import type { OutboxEvent } from '../outbox/outbox-event.contract';

const USER='921382b8-e83f-43ab-a576-e3db6a06b70c';
const TENANT='faaab63d-c447-46ce-950d-deebdd7f5f30';
const FACTORY='24f17c4f-b34f-4d6b-8ebd-37fbf73e36e7';
const EVENT='70e1db4f-dc2e-4cab-a3ec-13cc4c744d27';
const ALERT='7ae1db4f-dc2e-4cab-a3ec-13cc4c744d28';
const POLICY='7ae1db4f-dc2e-4cab-a3ec-13cc4c744d29';
const context={userId:USER,tenantId:TENANT,factoryId:FACTORY,requestId:null,traceId:null};

describe('NotificationInboxService outbox integration',()=>{
  let service:NotificationInboxService;
  const dbClient={query:jest.fn()};
  const database={transaction:jest.fn(),query:jest.fn()};

  beforeEach(()=>{
    jest.clearAllMocks();
    database.transaction.mockImplementation((async (callback:(client:typeof dbClient)=>Promise<unknown>)=>callback(dbClient)) as never);
    service=new NotificationInboxService(database as unknown as DatabaseService);
  });

  it('queues source-linked utility threshold notifications idempotently',async()=>{
    dbClient.query.mockResolvedValueOnce({rows:[{user_id:USER}]} as never)
      .mockResolvedValueOnce({rowCount:1} as never);
    const event:OutboxEvent={
      id:EVENT,tenantId:TENANT,factoryId:FACTORY,aggregateType:'UTILITY_THRESHOLD_ALERT',aggregateId:ALERT,
      eventType:'UTILITIES.THRESHOLD_ALERT_RAISED',eventVersion:1,correlationId:EVENT,
      payload:{alert_id:ALERT,policy_id:POLICY,metric:'CONSUMPTION',observed_value:20,threshold:10,unit_code:'kWh',severity:'HIGH'},
    };
    const result=await service.enqueueUtilityThreshold(event);
    expect(result).toEqual({recipients:1,created:1,replayed:false});
    expect(dbClient.query).toHaveBeenCalledTimes(2);
    expect(String(dbClient.query.mock.calls[1][0])).toContain('ON CONFLICT(tenant_id,factory_id,recipient_user_id,source_event_id) DO NOTHING');
    expect(dbClient.query.mock.calls[1][1]).toContain(EVENT);
  });

  it('does not create duplicate inbox rows when the same outbox event is replayed',async()=>{
    dbClient.query.mockResolvedValueOnce({rows:[{user_id:USER}]} as never)
      .mockResolvedValueOnce({rowCount:0} as never);
    const event:OutboxEvent={
      id:EVENT,tenantId:TENANT,factoryId:FACTORY,aggregateType:'UTILITY_THRESHOLD_ALERT',aggregateId:ALERT,
      eventType:'UTILITIES.THRESHOLD_ALERT_RAISED',eventVersion:1,
      payload:{alert_id:ALERT,policy_id:POLICY,metric:'COST',observed_value:200,threshold:100,unit_code:'BDT',severity:'CRITICAL'},
    };
    await expect(service.enqueueUtilityThreshold(event)).resolves.toEqual({recipients:1,created:0,replayed:true});
  });

  it('resolves EHS lifecycle events to active accountable owners and managers',async()=>{
    dbClient.query.mockResolvedValueOnce({rows:[{user_id:USER}]} as never)
      .mockResolvedValueOnce({rowCount:1} as never);
    const event:OutboxEvent={
      id:EVENT,tenantId:TENANT,factoryId:FACTORY,aggregateType:'EHS_EMERGENCY_DRILL',aggregateId:ALERT,
      eventType:'EHS.LIFECYCLE_CHANGED',eventVersion:1,
      payload:{entity_type:'EMERGENCY_DRILL',entity_id:ALERT,action:'COMPLETED',version:3,payload:{status:'COMPLETED'}},
    };
    await expect(service.enqueueEhsLifecycle(event)).resolves.toEqual({recipients:1,created:1,replayed:false});
    expect(String(dbClient.query.mock.calls[0][0])).toContain('owner_user_id');
    expect(String(dbClient.query.mock.calls[0][0])).toContain('r.code IN (\'ORG_ADMIN\',\'FACTORY_MANAGER\',\'EHS_MANAGER\')');
  });

  it('fails closed on tenantless or factory-less operational events',async()=>{
    const event:OutboxEvent={
      id:EVENT,tenantId:TENANT,factoryId:null,aggregateType:'EHS_EMERGENCY_DRILL',aggregateId:ALERT,
      eventType:'EHS.LIFECYCLE_CHANGED',eventVersion:1,payload:{entity_type:'EMERGENCY_DRILL',entity_id:ALERT,action:'CREATED',version:1},
    };
    await expect(service.enqueueEhsLifecycle(event)).rejects.toThrow('valid tenant, factory and source event identifiers');
    expect(database.transaction).not.toHaveBeenCalled();
  });

  it('queues CBB staleness notifications only for active target OWNER roles',async()=>{
    const review='7be1db4f-dc2e-4cab-a3ec-13cc4c744d30';
    const blueprint='7be1db4f-dc2e-4cab-a3ec-13cc4c744d31';
    const version='7be1db4f-dc2e-4cab-a3ec-13cc4c744d32';
    dbClient.query.mockResolvedValueOnce({rows:[{id:review}]} as never)
      .mockResolvedValueOnce({rows:[{user_id:USER,is_target_owner:true}]} as never)
      .mockResolvedValueOnce({rowCount:1} as never)
      .mockResolvedValueOnce({rows:[{id:review}]} as never);
    const event:OutboxEvent={
      id:EVENT,tenantId:TENANT,factoryId:FACTORY,aggregateType:'CBB_STALENESS_REVIEW',aggregateId:ALERT,
      eventType:'CBB.STALENESS_RECONFIRM_REQUESTED',eventVersion:1,correlationId:EVENT,
      payload:{staleness_review_id:review,blueprint_id:blueprint,blueprint_version_id:version,
        target_type:'ENTITY',target_id:ALERT,review_version:2,threshold_days:30},
    };
    await expect(service.enqueueCbbStaleness(event)).resolves.toEqual({
      recipients:1,created:1,replayed:false,staleRequest:false,
    });
    expect(String(dbClient.query.mock.calls[0][0])).toContain("review_status='OPEN'");
    expect(String(dbClient.query.mock.calls[0][0])).toContain('owner_notification_event_id=$9::uuid');
    expect(String(dbClient.query.mock.calls[0][0])).toContain("active_blueprint.status='ACTIVE'");
    expect(String(dbClient.query.mock.calls[0][0])).toContain('active_blueprint.current_version_id=$5::uuid');
    expect(String(dbClient.query.mock.calls[1][0])).toContain("access_level='OWNER'");
    expect(String(dbClient.query.mock.calls[1][0])).toContain('NOT EXISTS (SELECT 1 FROM target_owner_grants)');
    expect(String(dbClient.query.mock.calls[2][0])).toContain("'CBB_STALENESS'");
    expect(String(dbClient.query.mock.calls[2][1]?.[8])).toContain('reconfirm as the assigned target OWNER');
    expect(String(dbClient.query.mock.calls[3][0])).toContain("owner_notification_status='ENQUEUED'");
  });

  it('does not notify from a superseded CBB staleness event after the review version or binding changes',async()=>{
    dbClient.query.mockResolvedValueOnce({rows:[]} as never);
    const event:OutboxEvent={
      id:EVENT,tenantId:TENANT,factoryId:FACTORY,aggregateType:'CBB_STALENESS_REVIEW',aggregateId:ALERT,
      eventType:'CBB.STALENESS_RECONFIRM_REQUESTED',eventVersion:1,
      payload:{staleness_review_id:'7be1db4f-dc2e-4cab-a3ec-13cc4c744d30',
        blueprint_id:'7be1db4f-dc2e-4cab-a3ec-13cc4c744d31',
        blueprint_version_id:'7be1db4f-dc2e-4cab-a3ec-13cc4c744d32',
        target_type:'ENTITY',target_id:ALERT,review_version:2,threshold_days:30},
    };
    await expect(service.enqueueCbbStaleness(event)).resolves.toEqual({
      recipients:0,created:0,replayed:true,staleRequest:true,
    });
    expect(dbClient.query).toHaveBeenCalledTimes(1);
    expect(String(dbClient.query.mock.calls[0][0])).toContain("review_status='OPEN'");
    expect(String(dbClient.query.mock.calls[0][0])).toContain("active_blueprint.status='ACTIVE'");
    expect(String(dbClient.query.mock.calls[0][0])).toContain('active_blueprint.current_version_id=$5::uuid');
  });

  it('fails closed and leaves CBB owner notification retryable when no target or Blueprint OWNER recipient is active',async()=>{
    dbClient.query.mockResolvedValueOnce({rows:[{id:'7be1db4f-dc2e-4cab-a3ec-13cc4c744d30'}]} as never)
      .mockResolvedValueOnce({rows:[]} as never);
    const event:OutboxEvent={
      id:EVENT,tenantId:TENANT,factoryId:FACTORY,aggregateType:'CBB_STALENESS_REVIEW',aggregateId:ALERT,
      eventType:'CBB.STALENESS_RECONFIRM_REQUESTED',eventVersion:1,
      payload:{staleness_review_id:'7be1db4f-dc2e-4cab-a3ec-13cc4c744d30',
        blueprint_id:'7be1db4f-dc2e-4cab-a3ec-13cc4c744d31',
        blueprint_version_id:'7be1db4f-dc2e-4cab-a3ec-13cc4c744d32',
        target_type:'ENTITY',target_id:ALERT,review_version:2,threshold_days:30},
    };
    await expect(service.enqueueCbbStaleness(event)).rejects.toThrow('No active CBB OWNER recipient');
    expect(dbClient.query).toHaveBeenCalledTimes(2);
  });

  it('uses Blueprint OWNER fallback only as an assignment escalation, never as target-owner approval',async()=>{
    const review='7be1db4f-dc2e-4cab-a3ec-13cc4c744d30';
    dbClient.query.mockResolvedValueOnce({rows:[{id:review}]} as never)
      .mockResolvedValueOnce({rows:[{user_id:USER,is_target_owner:false}]} as never)
      .mockResolvedValueOnce({rowCount:1} as never)
      .mockResolvedValueOnce({rows:[{id:review}]} as never);
    const event:OutboxEvent={
      id:EVENT,tenantId:TENANT,factoryId:FACTORY,aggregateType:'CBB_STALENESS_REVIEW',aggregateId:ALERT,
      eventType:'CBB.STALENESS_RECONFIRM_REQUESTED',eventVersion:1,correlationId:EVENT,
      payload:{staleness_review_id:review,blueprint_id:'7be1db4f-dc2e-4cab-a3ec-13cc4c744d31',
        blueprint_version_id:'7be1db4f-dc2e-4cab-a3ec-13cc4c744d32',
        target_type:'ENTITY',target_id:ALERT,review_version:2,threshold_days:30},
    };
    await expect(service.enqueueCbbStaleness(event)).resolves.toMatchObject({recipients:1,created:1});
    const insertCall=dbClient.query.mock.calls[2];
    expect(String(insertCall[0])).toContain("'CBB_STALENESS'");
    expect(String(insertCall[1]?.[7])).toContain('CBB target has no active OWNER assignment');
    expect(String(insertCall[1]?.[8])).toContain('A Blueprint OWNER cannot perform the target-owner reconfirmation');
  });

  it('scopes inbox reads to the authenticated recipient and fences superseded CBB owner notifications',async()=>{
    database.query.mockResolvedValueOnce({rows:[]} as never);
    await expect(service.listInbox(context,50,'UNREAD')).resolves.toEqual({items:[]});
    expect(database.query.mock.calls[0][1]).toEqual([TENANT,FACTORY,USER,'UNREAD',50]);
    const sql=String(database.query.mock.calls[0][0]);
    expect(sql).toContain("n.category <> 'CBB_STALENESS'");
    expect(sql).toContain("sr.review_status='OPEN'");
    expect(sql).toContain('sr.owner_notification_event_id=n.source_event_id');
    expect(sql).toContain("sr.owner_notification_status='ENQUEUED'");
    expect(sql).toContain("active_blueprint.status='ACTIVE'");
    expect(sql).toContain('active_blueprint.current_version_id=sr.blueprint_version_id');
    expect(sql).toContain("target_acl.access_level='OWNER'");
    expect(sql).toContain("blueprint_acl.access_level='OWNER'");
    await expect(service.listInbox(context,201)).rejects.toThrow('limit must be between 1 and 200');
  });

  it('does not allow acknowledging a CBB notification after its review or owner assignment was superseded',async()=>{
    dbClient.query.mockResolvedValueOnce({rows:[]} as never);
    await expect(service.acknowledge(context,EVENT,{
      expected_version:1,reason:'Acknowledge the notification after reviewing its assignment status.',
    })).rejects.toThrow('Operational notification was not found in this factory inbox');
    expect(dbClient.query).toHaveBeenCalledTimes(1);
    const sql=String(dbClient.query.mock.calls[0][0]);
    expect(sql).toContain("sr.review_status='OPEN'");
    expect(sql).toContain('sr.owner_notification_event_id=n.source_event_id');
    expect(sql).toContain("sr.owner_notification_status='ENQUEUED'");
    expect(sql).toContain("active_blueprint.status='ACTIVE'");
    expect(sql).toContain('active_blueprint.current_version_id=sr.blueprint_version_id');
  });

  it('acknowledges a current CBB owner notification with recipient scope, optimistic version and reason',async()=>{
    dbClient.query.mockResolvedValueOnce({rows:[{id:EVENT,status:'UNREAD',row_version:1}]} as never)
      .mockResolvedValueOnce({rowCount:1} as never)
      .mockResolvedValueOnce({rows:[{id:EVENT,status:'ACKNOWLEDGED',row_version:2,
        acknowledged_by_user_id:USER,acknowledged_at:'2026-12-28T12:00:00.000Z',
        last_change_reason:'Reviewed CBB target ownership and escalated the evidence task.'}]} as never);
    const reason='Reviewed CBB target ownership and escalated the evidence task.';
    await expect(service.acknowledge(context,EVENT,{expected_version:1,reason})).resolves.toMatchObject({
      id:EVENT,status:'ACKNOWLEDGED',row_version:2,acknowledged_by_user_id:USER,last_change_reason:reason,
    });
    const readSql=String(dbClient.query.mock.calls[0][0]);
    expect(readSql).toContain("active_blueprint.status='ACTIVE'");
    expect(readSql).toContain('active_blueprint.current_version_id=sr.blueprint_version_id');
    const updateCall=dbClient.query.mock.calls[1];
    const updateSql=String(updateCall[0]);
    expect(updateSql).toContain("status='ACKNOWLEDGED'");
    expect(updateSql).toContain("n.status='UNREAD'");
    expect(updateSql).toContain("n.category <> 'CBB_STALENESS'");
    expect(updateSql).toContain("active_blueprint.current_version_id=sr.blueprint_version_id");
    expect(updateSql).toContain('n.row_version=$7');
    expect(updateCall[1]).toEqual([EVENT,TENANT,FACTORY,USER,USER,reason,1]);
  });
  it('rechecks the current CBB review and owner fence in the acknowledgement UPDATE to close a supersession race',async()=>{
    dbClient.query.mockResolvedValueOnce({rows:[{id:EVENT,status:'UNREAD',row_version:1}]} as never)
      .mockResolvedValueOnce({rowCount:0} as never);
    await expect(service.acknowledge(context,EVENT,{
      expected_version:1,reason:'Reviewed the CBB owner notification and its current assignment.',
    })).rejects.toThrow('Notification is no longer current or cannot be acknowledged');
    expect(dbClient.query).toHaveBeenCalledTimes(2);
    const updateSql=String(dbClient.query.mock.calls[1][0]);
    expect(updateSql).toContain("n.status='UNREAD'");
    expect(updateSql).toContain("n.category <> 'CBB_STALENESS'");
    expect(updateSql).toContain("active_blueprint.current_version_id=sr.blueprint_version_id");
    expect(updateSql).toContain('n.row_version=$7');
  });

  it('returns an allow-listed audit history only to the active notification recipient',async()=>{
    database.query.mockResolvedValueOnce({rows:[{
      authorized:true,total:2,id:'88888888-8888-4888-8888-888888888881',notification_version:2,
      action:'ACKNOWLEDGED',from_status:'UNREAD',to_status:'ACKNOWLEDGED',actor_user_id:USER,
      reason:'Reviewed the notification and assigned the follow-up.',correlation_id:EVENT,
      created_at:'2026-12-28T12:00:00.000Z',
    }]} as never);
    const result=await service.listHistory(context,EVENT,50,0);
    expect(result).toEqual({
      items:[{
        id:'88888888-8888-4888-8888-888888888881',notification_version:2,
        action:'ACKNOWLEDGED',from_status:'UNREAD',to_status:'ACKNOWLEDGED',
        actor_user_id:USER,reason:'Reviewed the notification and assigned the follow-up.',
        correlation_id:EVENT,created_at:'2026-12-28T12:00:00.000Z',
      }],
      pagination:{limit:50,offset:0,total:2,has_more:true},
    });
    const sql=String(database.query.mock.calls[0][0]);
    expect(sql).toContain('operational_notification_audit_events');
    expect(sql).toContain('n.recipient_user_id=$4::uuid');
    expect(sql).toContain("n.category <> 'CBB_STALENESS'");
    expect(sql).toContain("active_blueprint.status='ACTIVE'");
    expect(sql).toContain('active_blueprint.current_version_id=sr.blueprint_version_id');
    expect(sql).toContain('ORDER BY created_at DESC,id DESC LIMIT $5 OFFSET $6');
    expect(sql).not.toContain('a.payload');
    expect(sql).toContain('a.reason');
    expect(database.query.mock.calls[0][1]).toEqual([EVENT,TENANT,FACTORY,USER,50,0]);
    expect(database.query.mock.calls[0][2]).toEqual({tenantId:TENANT,userId:USER});
  });

  it('returns accurate totals when the requested history page is empty',async()=>{
    database.query.mockResolvedValueOnce({rows:[{
      authorized:true,total:2,id:null,notification_version:null,action:null,from_status:null,to_status:null,
      actor_user_id:null,reason:null,correlation_id:null,created_at:null,
    }]} as never);
    await expect(service.listHistory(context,EVENT,50,100)).resolves.toEqual({
      items:[],pagination:{limit:50,offset:100,total:2,has_more:false},
    });
  });

  it('hides notification history from other recipients and superseded CBB bindings',async()=>{
    database.query.mockResolvedValueOnce({rows:[{
      authorized:false,total:0,id:null,notification_version:null,action:null,from_status:null,to_status:null,
      actor_user_id:null,reason:null,correlation_id:null,created_at:null,
    }]} as never);
    await expect(service.listHistory(context,EVENT,50,0))
      .rejects.toThrow('Operational notification was not found in this factory inbox');
    const sql=String(database.query.mock.calls[0][0]);
    expect(sql).toContain('n.recipient_user_id=$4::uuid');
    expect(sql).toContain("active_blueprint.status='ACTIVE'");
    expect(sql).toContain('active_blueprint.current_version_id=sr.blueprint_version_id');
  });

  it('rejects unbounded or malformed notification history pagination',async()=>{
    await expect(service.listHistory(context,EVENT,101,0)).rejects.toThrow('limit must be between 1 and 100');
    await expect(service.listHistory(context,EVENT,50,-1)).rejects.toThrow('offset must be between 0 and 10000');
    await expect(service.listHistory(context,EVENT,50,10001)).rejects.toThrow('offset must be between 0 and 10000');
    expect(database.query).not.toHaveBeenCalled();
  });

});
