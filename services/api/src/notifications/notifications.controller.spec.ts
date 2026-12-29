import { jest } from '@jest/globals';
import { NotificationsController } from './notifications.controller';
import type { NotificationContext } from './notification-inbox.service';

const USER='921382b8-e83f-43ab-a576-e3db6a06b70c';
const TENANT='faaab63d-c447-46ce-950d-deebdd7f5f30';
const FACTORY='24f17c4f-b34f-4d6b-8ebd-37fbf73e36e7';
const NOTIFICATION='70e1db4f-dc2e-4cab-a3ec-13cc4c744d27';
const context:NotificationContext={userId:USER,tenantId:TENANT,factoryId:FACTORY,requestId:'7ae1db4f-dc2e-4cab-a3ec-13cc4c744d28',traceId:'7ae1db4f-dc2e-4cab-a3ec-13cc4c744d29'};

describe('NotificationsController history route',()=>{
  it('propagates authenticated recipient, tenant/factory scope and bounded pagination to the service',async()=>{
    const service={listHistory:jest.fn().mockResolvedValue({items:[],pagination:{limit:25,offset:50,total:0,has_more:false}})};
    const controller=new NotificationsController(service as never);
    const req={factoryos:context} as never;
    await expect(controller.listHistory(req,NOTIFICATION,'25','50')).resolves.toEqual({
      items:[],pagination:{limit:25,offset:50,total:0,has_more:false},
    });
    expect(service.listHistory).toHaveBeenCalledWith(context,NOTIFICATION,25,50);
  });

  it('passes omitted pagination through so the service applies its bounded defaults',async()=>{
    const service={listHistory:jest.fn().mockResolvedValue({items:[],pagination:{limit:50,offset:0,total:0,has_more:false}})};
    const controller=new NotificationsController(service as never);
    await controller.listHistory({factoryos:context} as never,NOTIFICATION,undefined,undefined);
    expect(service.listHistory).toHaveBeenCalledWith(context,NOTIFICATION,undefined,undefined);
  });
});
