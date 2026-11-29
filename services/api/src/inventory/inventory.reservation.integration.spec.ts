import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';

import { AuditService } from '../audit/audit.service';
import { createIntegrationDatabase } from '../database/integration-database.adapter';
import { CreateInventoryReservationDto } from './dto/create-inventory-reservation.dto';
import { TransitionInventoryReservationDto } from './dto/transition-inventory-reservation.dto';
import { InventoryLocationService } from './inventory.location.service';
import { InventoryReservationService } from './inventory.reservation.service';
import { GoodsReceiptService } from '../procurement/goods-receipt.service';
import { ProcurementService } from '../procurement/procurement.service';
import { TraceabilityService } from './traceability.service';
import { QualityService } from '../quality/quality.service';

describe('Inventory reservation FEFO/partial issue PostgreSQL integration', () => {
  const TEST_USER_ID = '921382b8-e83f-43ab-a576-e3db6a06b70c';

  let adminPool!: Pool;
  let appPool!: Pool;
  let service!: InventoryReservationService;
  let locationService!: InventoryLocationService;
  let traceabilityService!: TraceabilityService;
  let qualityService!: QualityService;
  let procurementService!: ProcurementService;
  let goodsReceiptService!: GoodsReceiptService;
  let integrationDatabase!: ReturnType<typeof createIntegrationDatabase>;
  let tenantId!: string;
  let factoryId!: string;
  const itemIds: string[] = [];
  const locationIds: string[] = [];
  const factoryIds: string[] = [];
  const policyIds: string[] = [];
  const sectorCodes: string[] = [];
  const supplierIds: string[] = [];
  const purchaseOrderIds: string[] = [];
  const goodsReceiptIds: string[] = [];
  const approverIds: string[] = [];

  const createItem = async (quantityOnHand: string): Promise<string> => {
    const created = await adminPool.query<{ id: string }>(
      `
      INSERT INTO inventory_items (
        tenant_id, factory_id, sku, name, unit, created_by_user_id
      )
      VALUES ($1, $2, $3, $4, 'PCS', $5)
      RETURNING id::text AS id
      `,
      [tenantId, factoryId, 'WMS-ALLOC-' + randomUUID(), 'WMS allocation integration item', TEST_USER_ID],
    );
    const itemId = created.rows[0]?.id;
    if (!itemId) throw new Error('WMS allocation test item was not created');
    itemIds.push(itemId);

    await adminPool.query(
      `
      INSERT INTO inventory_stock_balances (
        tenant_id, factory_id, item_id, quantity_on_hand, quantity_reserved
      )
      VALUES ($1, $2, $3, $4::numeric, 0)
      `,
      [tenantId, factoryId, itemId, quantityOnHand],
    );
    return itemId;
  };

  beforeAll(async () => {
    const databaseUrl = process.env.DATABASE_URL;
    const adminDatabaseUrl = process.env.TEST_ADMIN_DATABASE_URL;
    if (!databaseUrl || !adminDatabaseUrl) {
      throw new Error('DATABASE_URL and TEST_ADMIN_DATABASE_URL are required');
    }

    adminPool = new Pool({ connectionString: adminDatabaseUrl });
    appPool = new Pool({ connectionString: databaseUrl });

    const context = await adminPool.query<{ tenant_id: string; factory_id: string }>(
      `
      SELECT t.id::text AS tenant_id, f.id::text AS factory_id
      FROM tenants t
      JOIN factories f ON f.tenant_id = t.id
      WHERE t.status = 'ACTIVE' AND f.status = 'ACTIVE'
      ORDER BY t.created_at, f.created_at
      LIMIT 1
      `,
    );
    if (!context.rows[0]) throw new Error('No active tenant/factory exists for WMS integration tests');
    tenantId = context.rows[0].tenant_id;
    factoryId = context.rows[0].factory_id;

    const actor = await adminPool.query('SELECT id FROM users WHERE id = $1 LIMIT 1', [TEST_USER_ID]);
    if (!actor.rows[0]) throw new Error('WMS integration test actor is missing');

    integrationDatabase = createIntegrationDatabase(appPool);
    const audit = { record: async () => undefined } as unknown as AuditService;
    service = new InventoryReservationService(integrationDatabase as never, audit);
    locationService = new InventoryLocationService(integrationDatabase as never, audit);
    traceabilityService = new TraceabilityService(integrationDatabase as never);
    qualityService = new QualityService(integrationDatabase as never);
    procurementService = new ProcurementService(integrationDatabase as never);
    goodsReceiptService = new GoodsReceiptService(integrationDatabase as never);
  });

  afterAll(async () => {
    try {
      if (adminPool && (itemIds.length > 0 || supplierIds.length > 0 || purchaseOrderIds.length > 0 || goodsReceiptIds.length > 0 || approverIds.length > 0 || factoryIds.length > 0 || policyIds.length > 0)) {
        // Test-only cleanup bypasses append-only/lifecycle triggers after all assertions.
        const triggerTables = [
          'inventory_reservation_consumption_traceability_allocations',
          'inventory_reservation_traceability_allocation_remaps',
          'inventory_reservation_consumptions',
          'inventory_reservation_traceability_allocations',
          'inventory_reservations',
          'inventory_location_transfers',
          'inventory_traceability_location_balances',
          'product_genealogy_events',
          'inventory_traceability_transformation_lines',
          'inventory_traceability_transformations',
          'traceability_unit_status_events',
          'traceability_units',
          'quality_audit_events',
          'quality_holds',
          'quality_ncrs',
          'quality_inspection_events',
          'quality_inspections',
          'inventory_material_allocation_policies',
          'inventory_movements',
          'inventory_location_balances',
          'inventory_stock_balances',
          'inventory_locations',
          'goods_receipt_lines',
          'goods_receipts',
          'purchase_order_status_history',
          'purchase_order_lines',
          'purchase_orders',
          'suppliers',
          'audit_events',
        ];
        for (const table of triggerTables) {
          await adminPool.query(`ALTER TABLE ${table} DISABLE TRIGGER USER`);
        }
        try {
          await adminPool.query(
            `
            DELETE FROM outbox_events
            WHERE aggregate_id = ANY($1::uuid[])
               OR aggregate_id = ANY($2::uuid[])
               OR aggregate_id = ANY($3::uuid[])
               OR aggregate_id = ANY($4::uuid[])
               OR aggregate_id IN (
                 SELECT id FROM inventory_reservations WHERE item_id = ANY($1::uuid[])
                 UNION SELECT id FROM inventory_reservation_consumptions WHERE item_id = ANY($1::uuid[])
                 UNION SELECT id FROM traceability_units WHERE inventory_item_id = ANY($1::uuid[])
                 UNION SELECT id FROM inventory_traceability_transformations WHERE inventory_item_id = ANY($1::uuid[])
                 UNION SELECT e.id FROM product_genealogy_events e
                   JOIN traceability_units u ON u.id = e.source_unit_id
                   WHERE u.inventory_item_id = ANY($1::uuid[])
                 UNION SELECT e.id FROM product_genealogy_events e
                   JOIN traceability_units u ON u.id = e.target_unit_id
                   WHERE u.inventory_item_id = ANY($1::uuid[])
               )
            `,
            [itemIds, [...supplierIds, ...purchaseOrderIds, ...goodsReceiptIds], locationIds, factoryIds],
          );
          await adminPool.query(
            `DELETE FROM outbox_events
             WHERE aggregate_id IN (
               SELECT id FROM quality_inspections WHERE inventory_item_id = ANY($1::uuid[])
               UNION
               SELECT n.id FROM quality_ncrs n
               JOIN quality_inspections qi ON qi.id = n.inspection_id
               WHERE qi.inventory_item_id = ANY($1::uuid[])
             )`,
            [itemIds],
          );
          await adminPool.query(
            'DELETE FROM inventory_reservation_consumption_traceability_allocations WHERE consumption_id IN (SELECT id FROM inventory_reservation_consumptions WHERE item_id = ANY($1::uuid[]))',
            [itemIds],
          );
          await adminPool.query(
            'DELETE FROM inventory_reservation_traceability_allocation_remaps WHERE transformation_id IN (SELECT id FROM inventory_traceability_transformations WHERE inventory_item_id = ANY($1::uuid[]))',
            [itemIds],
          );
          await adminPool.query('DELETE FROM inventory_reservation_consumptions WHERE item_id = ANY($1::uuid[])', [itemIds]);
          await adminPool.query('DELETE FROM inventory_reservation_traceability_allocations WHERE item_id = ANY($1::uuid[])', [itemIds]);
          await adminPool.query('DELETE FROM inventory_traceability_location_balances WHERE item_id = ANY($1::uuid[])', [itemIds]);
          await adminPool.query('DELETE FROM inventory_location_transfers WHERE item_id = ANY($1::uuid[])', [itemIds]);
          await adminPool.query('DELETE FROM inventory_reservations WHERE item_id = ANY($1::uuid[])', [itemIds]);
          await adminPool.query('DELETE FROM inventory_movements WHERE item_id = ANY($1::uuid[])', [itemIds]);
          await adminPool.query(
            `DELETE FROM audit_events
             WHERE resource_id IN (
               SELECT id FROM traceability_units WHERE inventory_item_id = ANY($1::uuid[])
               UNION
               SELECT id FROM inventory_traceability_transformations WHERE inventory_item_id = ANY($1::uuid[])
               UNION
               SELECT e.id FROM product_genealogy_events e
               JOIN traceability_units u ON u.id = e.source_unit_id
               WHERE u.inventory_item_id = ANY($1::uuid[])
             )`,
            [itemIds],
          );
          await adminPool.query(
            `DELETE FROM product_genealogy_events
             WHERE source_unit_id IN (SELECT id FROM traceability_units WHERE inventory_item_id = ANY($1::uuid[]))
                OR target_unit_id IN (SELECT id FROM traceability_units WHERE inventory_item_id = ANY($1::uuid[]))`,
            [itemIds],
          );
          await adminPool.query(
            `DELETE FROM inventory_traceability_transformation_lines
             WHERE transformation_id IN (
               SELECT id FROM inventory_traceability_transformations WHERE inventory_item_id = ANY($1::uuid[])
             )`,
            [itemIds],
          );
          await adminPool.query(
            'DELETE FROM inventory_traceability_transformations WHERE inventory_item_id = ANY($1::uuid[])',
            [itemIds],
          );
          await adminPool.query(
            'DELETE FROM traceability_unit_status_events WHERE unit_id IN (SELECT id FROM traceability_units WHERE inventory_item_id = ANY($1::uuid[]))',
            [itemIds],
          );
          await adminPool.query(
            `DELETE FROM quality_audit_events
             WHERE inspection_id IN (SELECT id FROM quality_inspections WHERE inventory_item_id = ANY($1::uuid[]))
                OR hold_id IN (SELECT id FROM quality_holds WHERE inventory_item_id = ANY($1::uuid[]))
                OR ncr_id IN (
                  SELECT n.id FROM quality_ncrs n
                  JOIN quality_inspections qi ON qi.id = n.inspection_id
                  WHERE qi.inventory_item_id = ANY($1::uuid[])
                )`,
            [itemIds],
          );
          await adminPool.query(
            'DELETE FROM quality_holds WHERE inventory_item_id = ANY($1::uuid[])',
            [itemIds],
          );
          await adminPool.query(
            'DELETE FROM quality_ncrs WHERE inspection_id IN (SELECT id FROM quality_inspections WHERE inventory_item_id = ANY($1::uuid[]))',
            [itemIds],
          );
          await adminPool.query(
            'DELETE FROM quality_inspection_events WHERE inspection_id IN (SELECT id FROM quality_inspections WHERE inventory_item_id = ANY($1::uuid[]))',
            [itemIds],
          );
          await adminPool.query(
            'DELETE FROM quality_inspections WHERE inventory_item_id = ANY($1::uuid[])',
            [itemIds],
          );
          await adminPool.query('DELETE FROM traceability_units WHERE inventory_item_id = ANY($1::uuid[])', [itemIds]);
          await adminPool.query('DELETE FROM goods_receipt_lines WHERE goods_receipt_id = ANY($1::uuid[])', [goodsReceiptIds]);
          await adminPool.query('DELETE FROM goods_receipts WHERE id = ANY($1::uuid[])', [goodsReceiptIds]);
          await adminPool.query('DELETE FROM purchase_order_status_history WHERE purchase_order_id = ANY($1::uuid[])', [purchaseOrderIds]);
          await adminPool.query('DELETE FROM purchase_order_lines WHERE purchase_order_id = ANY($1::uuid[])', [purchaseOrderIds]);
          await adminPool.query('DELETE FROM purchase_orders WHERE id = ANY($1::uuid[])', [purchaseOrderIds]);
          await adminPool.query('DELETE FROM suppliers WHERE id = ANY($1::uuid[])', [supplierIds]);
          await adminPool.query('DELETE FROM audit_events WHERE actor_user_id = ANY($1::uuid[]) OR resource_id = ANY($2::uuid[]) OR factory_id = ANY($3::uuid[]) OR resource_id = ANY($4::uuid[])', [approverIds, [...supplierIds, ...purchaseOrderIds, ...goodsReceiptIds], factoryIds, locationIds]);
          if (approverIds.length > 0) await adminPool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [approverIds]);
          await adminPool.query('DELETE FROM inventory_material_allocation_policies WHERE inventory_item_id = ANY($1::uuid[])', [itemIds]);
          if (sectorCodes.length > 0) {
            await adminPool.query(
              "DELETE FROM inventory_material_allocation_policies WHERE tenant_id=$1 AND factory_id=$2 AND policy_scope='SECTOR' AND lower(sector_code)=ANY($3::text[])",
              [tenantId, factoryId, sectorCodes.map((code) => code.toLowerCase())],
            );
          }
          if (policyIds.length > 0) {
            await adminPool.query('DELETE FROM inventory_material_allocation_policies WHERE id = ANY($1::uuid[])', [policyIds]);
          }
          await adminPool.query('DELETE FROM inventory_location_balances WHERE item_id = ANY($1::uuid[])', [itemIds]);
          await adminPool.query('DELETE FROM inventory_stock_balances WHERE item_id = ANY($1::uuid[])', [itemIds]);
          await adminPool.query('DELETE FROM inventory_items WHERE id = ANY($1::uuid[])', [itemIds]);
          if (locationIds.length > 0) {
            await adminPool.query("DELETE FROM inventory_locations WHERE id = ANY($1::uuid[]) AND location_type = 'BIN'", [locationIds]);
            await adminPool.query("DELETE FROM inventory_locations WHERE id = ANY($1::uuid[]) AND location_type IN ('WAREHOUSE','STAGING')", [locationIds]);
            await adminPool.query("DELETE FROM inventory_locations WHERE id = ANY($1::uuid[]) AND location_type = 'VIRTUAL'", [locationIds]);
          }
          if (factoryIds.length > 0) {
            await adminPool.query('DELETE FROM factories WHERE id = ANY($1::uuid[])', [factoryIds]);
          }
        } finally {
          for (const table of triggerTables.reverse()) {
            await adminPool.query(`ALTER TABLE ${table} ENABLE TRIGGER USER`);
          }
        }
      }
    } finally {
      if (appPool) await appPool.end();
      if (adminPool) await adminPool.end();
    }
  });

  it('serializes a LOT split against reservation creation without orphaning the active allocation', async () => {
    const itemId = await createItem('6.0000');
    const token = randomUUID().slice(0, 8);
    const defaultResult = await adminPool.query<{ id: string }>(
      `SELECT id::text AS id FROM inventory_locations
       WHERE tenant_id=$1 AND factory_id=$2 AND is_default=TRUE AND status='ACTIVE'`,
      [tenantId, factoryId],
    );
    const defaultLocationId = defaultResult.rows[0]?.id;
    if (!defaultLocationId) throw new Error('Factory UNASSIGNED location missing');

    const warehouse = await locationService.createLocation(
      TEST_USER_ID, tenantId, factoryId,
      { location_code: 'WMS-TRR-WH-' + token, name: 'Reservation race warehouse', location_type: 'WAREHOUSE' } as never,
      null, randomUUID(),
    );
    const bin = await locationService.createLocation(
      TEST_USER_ID, tenantId, factoryId,
      { location_code: 'WMS-TRR-BIN-' + token, name: 'Reservation race bin', location_type: 'BIN', parent_location_id: warehouse.id } as never,
      null, randomUUID(),
    );
    locationIds.push(warehouse.id, bin.id);

    const policy = await adminPool.query<{ id: string }>(
      `INSERT INTO inventory_material_allocation_policies (
         tenant_id, factory_id, policy_scope, inventory_item_id, allocation_policy,
         require_traceability, created_by_user_id, updated_by_user_id
       ) VALUES ($1,$2,'MATERIAL',$3,'FIFO',TRUE,$4,$4)
       RETURNING id::text AS id`,
      [tenantId, factoryId, itemId, TEST_USER_ID],
    );
    if (policy.rows[0]?.id) policyIds.push(policy.rows[0].id);

    const source = await traceabilityService.createUnit(
      TEST_USER_ID, tenantId, factoryId,
      {
        unit_type: 'LOT',
        product_role: 'MATERIAL',
        unit_code: 'WMS-TRR-SOURCE-' + token,
        inventory_item_id: itemId,
        quantity: 6,
        unit: 'PCS',
        external_reference: 'WMS-TRR-RACE-' + token,
      } as never,
      'wms-trr-source-' + token, randomUUID(), randomUUID(),
    );
    if (!source.id) throw new Error('Reservation race source LOT was not created');

    await locationService.transferStock(
      TEST_USER_ID, tenantId, factoryId, itemId,
      {
        movement_purpose: 'PUT_AWAY',
        source_location_id: defaultLocationId,
        destination_location_id: bin.id,
        traceability_unit_id: source.id,
        quantity: 6,
      } as never,
      'wms-trr-putaway-' + token, null, randomUUID(),
    );

    const transformation = traceabilityService.splitLot(
      TEST_USER_ID, tenantId, factoryId, source.id,
      {
        reason: 'Race a physical LOT split against a reservation on the same inventory item',
        outputs: [
          {
            unit_type: 'LOT',
            unit_code: 'WMS-TRR-' + token + '-A',
            quantity: 3,
            locations: [{ location_id: bin.id, quantity: 3 }],
          },
          {
            unit_type: 'LOT',
            unit_code: 'WMS-TRR-' + token + '-B',
            quantity: 3,
            locations: [{ location_id: bin.id, quantity: 3 }],
          },
        ],
      } as never,
      'wms-trr-split-' + token,
      randomUUID(),
      randomUUID(),
    );
    const reservation = service.createReservation(
      TEST_USER_ID, tenantId, factoryId, itemId,
      { quantity: 4, location_id: bin.id } as CreateInventoryReservationDto,
      'wms-trr-reserve-' + token,
      randomUUID(),
      randomUUID(),
    );

    const [transformationResult, reservationResult] = await Promise.allSettled([transformation, reservation]);
    if (reservationResult.status !== 'fulfilled') throw reservationResult.reason;
    if (transformationResult.status !== 'fulfilled') throw transformationResult.reason;

    const sourceState = await adminPool.query<{ status: string }>(
      'SELECT status FROM traceability_units WHERE id=$1 AND tenant_id=$2 AND factory_id=$3',
      [source.id, tenantId, factoryId],
    );
    expect(sourceState.rows[0]?.status).toBe('DISPOSED');

    const activeAllocations = await adminPool.query<{
      traceability_unit_id: string;
      remaining_quantity: string;
    }>(
      `SELECT a.traceability_unit_id::text AS traceability_unit_id,
              (a.allocated_quantity - a.consumed_quantity - a.released_quantity - a.remapped_quantity)::numeric(18,4)::text AS remaining_quantity
       FROM inventory_reservation_traceability_allocations a
       WHERE a.tenant_id=$1 AND a.factory_id=$2 AND a.item_id=$3
         AND a.allocated_quantity > a.consumed_quantity + a.released_quantity + a.remapped_quantity`,
      [tenantId, factoryId, itemId],
    );
    expect(activeAllocations.rows.reduce((sum, row) => sum + Number(row.remaining_quantity), 0)).toBe(4);
    const transformedTargetIds = transformationResult.value.targets.map((target) => target.id);
    expect(activeAllocations.rows.every((row) => transformedTargetIds.includes(row.traceability_unit_id))).toBe(true);

    const orphanedAllocations = await adminPool.query<{ count: string }>(
      `SELECT count(*)::text AS count
       FROM inventory_reservation_traceability_allocations a
       JOIN traceability_units u
         ON u.id=a.traceability_unit_id AND u.tenant_id=a.tenant_id AND u.factory_id=a.factory_id
       WHERE a.tenant_id=$1 AND a.factory_id=$2 AND a.item_id=$3
         AND a.allocated_quantity > a.consumed_quantity + a.released_quantity + a.remapped_quantity
         AND u.status <> 'ACTIVE'`,
      [tenantId, factoryId, itemId],
    );
    expect(orphanedAllocations.rows[0]?.count).toBe('0');

    const commandCount = await adminPool.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM inventory_traceability_transformations WHERE inventory_item_id=$1',
      [itemId],
    );
    expect(commandCount.rows[0]?.count).toBe('1');

    const balances = await adminPool.query<{
      aggregate_on_hand: string;
      location_on_hand: string;
      traceability_on_hand: string;
      aggregate_reserved: string;
      location_reserved: string;
      traceability_reserved: string;
    }>(
      `SELECT
         (SELECT quantity_on_hand::numeric(18,4)::text FROM inventory_stock_balances WHERE item_id=$1) AS aggregate_on_hand,
         (SELECT COALESCE(sum(quantity_on_hand),0)::numeric(18,4)::text FROM inventory_location_balances WHERE item_id=$1) AS location_on_hand,
         (SELECT COALESCE(sum(quantity_on_hand),0)::numeric(18,4)::text FROM inventory_traceability_location_balances WHERE item_id=$1) AS traceability_on_hand,
         (SELECT quantity_reserved::numeric(18,4)::text FROM inventory_stock_balances WHERE item_id=$1) AS aggregate_reserved,
         (SELECT COALESCE(sum(quantity_reserved),0)::numeric(18,4)::text FROM inventory_location_balances WHERE item_id=$1) AS location_reserved,
         (SELECT COALESCE(sum(quantity_reserved),0)::numeric(18,4)::text FROM inventory_traceability_location_balances WHERE item_id=$1) AS traceability_reserved`,
      [itemId],
    );
    expect(balances.rows[0]).toMatchObject({
      aggregate_on_hand: '6.0000',
      location_on_hand: '6.0000',
      traceability_on_hand: '6.0000',
      aggregate_reserved: '4.0000',
      location_reserved: '4.0000',
      traceability_reserved: '4.0000',
    });
  });

  it('preserves reservation allocation order when a reserved FIFO LOT is split into child LOTs', async () => {
    const itemId = await createItem('10.0000');
    const token = randomUUID().slice(0, 8);
    const defaultResult = await adminPool.query<{ id: string }>(
      `SELECT id::text AS id FROM inventory_locations
       WHERE tenant_id=$1 AND factory_id=$2 AND is_default=TRUE AND status='ACTIVE'`,
      [tenantId, factoryId],
    );
    const defaultLocationId = defaultResult.rows[0]?.id;
    if (!defaultLocationId) throw new Error('Factory UNASSIGNED location missing');

    const warehouse = await locationService.createLocation(
      TEST_USER_ID, tenantId, factoryId,
      { location_code: 'WMS-TRS-WH-' + token, name: 'Reservation sequence warehouse', location_type: 'WAREHOUSE' } as never,
      null, randomUUID(),
    );
    const bin = await locationService.createLocation(
      TEST_USER_ID, tenantId, factoryId,
      { location_code: 'WMS-TRS-BIN-' + token, name: 'Reservation sequence bin', location_type: 'BIN', parent_location_id: warehouse.id } as never,
      null, randomUUID(),
    );
    locationIds.push(warehouse.id, bin.id);

    const policy = await adminPool.query<{ id: string }>(
      `INSERT INTO inventory_material_allocation_policies (
         tenant_id, factory_id, policy_scope, inventory_item_id, allocation_policy,
         require_traceability, created_by_user_id, updated_by_user_id
       ) VALUES ($1,$2,'MATERIAL',$3,'FIFO',TRUE,$4,$4)
       RETURNING id::text AS id`,
      [tenantId, factoryId, itemId, TEST_USER_ID],
    );
    if (policy.rows[0]?.id) policyIds.push(policy.rows[0].id);

    const createLot = async (code: string, quantity: number, key: string) => {
      const unit = await traceabilityService.createUnit(
        TEST_USER_ID, tenantId, factoryId,
        {
          unit_type: 'LOT',
          product_role: 'MATERIAL',
          unit_code: code,
          inventory_item_id: itemId,
          quantity,
          unit: 'PCS',
          external_reference: 'WMS-TRS-' + code,
        } as never,
        key, randomUUID(), randomUUID(),
      );
      if (!unit.id) throw new Error('Reservation sequence LOT fixture was not created');
      return unit.id;
    };
    const firstLotId = await createLot('WMS-TRS-FIRST-' + token, 4, 'wms-trs-first-' + token);
    const laterLotId = await createLot('WMS-TRS-LATER-' + token, 6, 'wms-trs-later-' + token);

    await locationService.transferStock(
      TEST_USER_ID, tenantId, factoryId, itemId,
      { movement_purpose: 'PUT_AWAY', source_location_id: defaultLocationId,
        destination_location_id: bin.id, traceability_unit_id: firstLotId, quantity: 4 } as never,
      'wms-trs-putaway-first-' + token, null, randomUUID(),
    );
    await locationService.transferStock(
      TEST_USER_ID, tenantId, factoryId, itemId,
      { movement_purpose: 'PUT_AWAY', source_location_id: defaultLocationId,
        destination_location_id: bin.id, traceability_unit_id: laterLotId, quantity: 6 } as never,
      'wms-trs-putaway-later-' + token, null, randomUUID(),
    );

    const reservation = await service.createReservation(
      TEST_USER_ID, tenantId, factoryId, itemId,
      { quantity: 6, location_id: bin.id } as CreateInventoryReservationDto,
      'wms-trs-reservation-' + token,
      randomUUID(),
      randomUUID(),
    );

    const before = await adminPool.query<{
      traceability_unit_id: string;
      allocated_quantity: string;
      allocation_sequence: string;
    }>(
      `SELECT traceability_unit_id::text AS traceability_unit_id,
              allocated_quantity::numeric(18,4)::text AS allocated_quantity,
              allocation_sequence::text AS allocation_sequence
       FROM inventory_reservation_traceability_allocations
       WHERE tenant_id=$1 AND factory_id=$2 AND reservation_id=$3
       ORDER BY allocation_sequence`,
      [tenantId, factoryId, reservation.id],
    );
    expect(before.rows).toHaveLength(2);
    expect(before.rows[0]).toMatchObject({
      traceability_unit_id: firstLotId,
      allocated_quantity: '4.0000',
      allocation_sequence: '1',
    });
    expect(before.rows[1]).toMatchObject({
      traceability_unit_id: laterLotId,
      allocated_quantity: '2.0000',
      allocation_sequence: '2',
    });

    const split = await traceabilityService.splitLot(
      TEST_USER_ID, tenantId, factoryId, firstLotId,
      {
        reason: 'Preserve active FIFO reservation order while splitting its source LOT',
        outputs: [
          {
            unit_type: 'LOT',
            unit_code: 'WMS-TRS-CHILD-A-' + token,
            quantity: 2,
            locations: [{ location_id: bin.id, quantity: 2 }],
          },
          {
            unit_type: 'LOT',
            unit_code: 'WMS-TRS-CHILD-B-' + token,
            quantity: 2,
            locations: [{ location_id: bin.id, quantity: 2 }],
          },
        ],
      } as never,
      'wms-trs-split-' + token,
      randomUUID(),
      randomUUID(),
    );
    expect(split.targets).toHaveLength(2);
    const childIds = split.targets.map((target) => target.id);

    const active = await adminPool.query<{
      id: string;
      traceability_unit_id: string;
      unit_code: string;
      remaining_quantity: string;
      allocation_sequence: string;
    }>(
      `SELECT a.id::text AS id,
              a.traceability_unit_id::text AS traceability_unit_id,
              u.unit_code,
              (a.allocated_quantity-a.consumed_quantity-a.released_quantity-a.remapped_quantity)::numeric(18,4)::text AS remaining_quantity,
              a.allocation_sequence::text AS allocation_sequence
       FROM inventory_reservation_traceability_allocations a
       JOIN traceability_units u
         ON u.id=a.traceability_unit_id AND u.tenant_id=a.tenant_id AND u.factory_id=a.factory_id
       WHERE a.tenant_id=$1 AND a.factory_id=$2 AND a.reservation_id=$3
         AND a.allocated_quantity>a.consumed_quantity+a.released_quantity+a.remapped_quantity
       ORDER BY a.allocation_sequence`,
      [tenantId, factoryId, reservation.id],
    );
    expect(active.rows).toHaveLength(3);
    expect(active.rows.map((row) => row.traceability_unit_id)).toEqual([childIds[0], childIds[1], laterLotId]);
    expect(active.rows.map((row) => row.allocation_sequence)).toEqual(['1', '2', '3']);
    expect(active.rows.map((row) => row.remaining_quantity)).toEqual(['2.0000', '2.0000', '2.0000']);

    const remapEvidence = await adminPool.query<{
      target_allocation_id: string;
      source_allocation_sequence: string;
      target_allocation_sequence: string;
      quantity: string;
    }>(
      `SELECT target_allocation_id::text AS target_allocation_id,
              source_allocation_sequence::text AS source_allocation_sequence,
              target_allocation_sequence::text AS target_allocation_sequence,
              quantity::numeric(18,4)::text AS quantity
       FROM inventory_reservation_traceability_allocation_remaps
       WHERE transformation_id=$1
       ORDER BY target_allocation_sequence`,
      [split.transformation_id],
    );
    expect(remapEvidence.rows).toEqual([
      { target_allocation_id: active.rows[0]!.id, source_allocation_sequence: '1', target_allocation_sequence: '1', quantity: '2.0000' },
      { target_allocation_id: active.rows[1]!.id, source_allocation_sequence: '1', target_allocation_sequence: '2', quantity: '2.0000' },
    ]);

    await service.transitionReservation(
      TEST_USER_ID, tenantId, factoryId, itemId, reservation.id,
      { target_status: 'CONSUMED', quantity: 1 } as TransitionInventoryReservationDto,
      'wms-trs-issue-' + token,
      randomUUID(),
      randomUUID(),
    );
    const consumption = await adminPool.query<{ id: string }>(
      `SELECT id::text AS id FROM inventory_reservation_consumptions
       WHERE tenant_id=$1 AND factory_id=$2 AND reservation_id=$3
         AND idempotency_key=$4`,
      [tenantId, factoryId, reservation.id, 'wms-trs-issue-' + token],
    );
    expect(consumption.rows[0]?.id).toBeTruthy();

    const consumed = await adminPool.query<{
      reservation_allocation_id: string;
      allocation_sequence: string;
      traceability_unit_id: string;
      quantity: string;
    }>(
      `SELECT reservation_allocation_id::text AS reservation_allocation_id,
              allocation_sequence::text AS allocation_sequence,
              traceability_unit_id::text AS traceability_unit_id,
              quantity::numeric(18,4)::text AS quantity
       FROM inventory_reservation_consumption_traceability_allocations
       WHERE tenant_id=$1 AND factory_id=$2 AND consumption_id=$3
       ORDER BY allocation_sequence`,
      [tenantId, factoryId, consumption.rows[0]!.id],
    );
    expect(consumed.rows).toEqual([
      {
        reservation_allocation_id: active.rows[0]!.id,
        allocation_sequence: '1',
        traceability_unit_id: childIds[0],
        quantity: '1.0000',
      },
    ]);

    await expect(adminPool.query(
      `INSERT INTO inventory_reservation_consumption_traceability_allocations (
         tenant_id, factory_id, consumption_id, traceability_unit_id, location_id, quantity,
         reservation_allocation_id, allocation_sequence
       ) VALUES ($1,$2,$3,$4,$5,0.1000,$6,1)`,
      [
        tenantId, factoryId, consumption.rows[0]!.id, childIds[0], bin.id,
        active.rows[0]!.id,
      ],
    )).rejects.toMatchObject({ code: '23514' });

    await service.transitionReservation(
      TEST_USER_ID, tenantId, factoryId, itemId, reservation.id,
      { target_status: 'RELEASED' } as TransitionInventoryReservationDto,
      'wms-trs-release-' + token,
      randomUUID(),
      randomUUID(),
    );
    const final = await adminPool.query<{
      remaining_quantity: string;
      consumed_quantity: string;
      released_quantity: string;
      remapped_quantity: string;
    }>(
      `SELECT
         SUM(allocated_quantity - consumed_quantity - released_quantity - remapped_quantity)::numeric(18,4)::text AS remaining_quantity,
         SUM(consumed_quantity)::numeric(18,4)::text AS consumed_quantity,
         SUM(released_quantity)::numeric(18,4)::text AS released_quantity,
         SUM(remapped_quantity)::numeric(18,4)::text AS remapped_quantity
       FROM inventory_reservation_traceability_allocations
       WHERE tenant_id=$1 AND factory_id=$2 AND reservation_id=$3`,
      [tenantId, factoryId, reservation.id],
    );
    expect(final.rows[0]).toMatchObject({
      remaining_quantity: '0.0000',
      consumed_quantity: '1.0000',
      released_quantity: '5.0000',
      remapped_quantity: '4.0000',
    });
    const reservedBalances = await adminPool.query<{
      aggregate_reserved: string;
      traceability_reserved: string;
    }>(
      `SELECT
         (SELECT quantity_reserved::numeric(18,4)::text FROM inventory_stock_balances WHERE item_id=$1) AS aggregate_reserved,
         (SELECT COALESCE(SUM(quantity_reserved),0)::numeric(18,4)::text FROM inventory_traceability_location_balances WHERE item_id=$1) AS traceability_reserved`,
      [itemId],
    );
    expect(reservedBalances.rows[0]).toMatchObject({
      aggregate_reserved: '0.0000',
      traceability_reserved: '0.0000',
    });

    // The same two child LOTs are now independently reserved and merged. A single
    // reservation may produce two ordered target rows pointing to the same merged
    // identity/location; issue must consume them in their preserved source order.
    const mergeReservation = await service.createReservation(
      TEST_USER_ID, tenantId, factoryId, itemId,
      { quantity: 3, location_id: bin.id } as CreateInventoryReservationDto,
      'wms-trs-merge-reservation-' + token,
      randomUUID(),
      randomUUID(),
    );
    const mergeBefore = await adminPool.query<{
      traceability_unit_id: string;
      allocated_quantity: string;
      allocation_sequence: string;
    }>(
      `SELECT traceability_unit_id::text AS traceability_unit_id,
              allocated_quantity::numeric(18,4)::text AS allocated_quantity,
              allocation_sequence::text AS allocation_sequence
       FROM inventory_reservation_traceability_allocations
       WHERE tenant_id=$1 AND factory_id=$2 AND reservation_id=$3
       ORDER BY allocation_sequence`,
      [tenantId, factoryId, mergeReservation.id],
    );
    expect(mergeBefore.rows).toEqual([
      { traceability_unit_id: childIds[0], allocated_quantity: '1.0000', allocation_sequence: '1' },
      { traceability_unit_id: childIds[1], allocated_quantity: '2.0000', allocation_sequence: '2' },
    ]);

    const merge = await traceabilityService.mergeLots(
      TEST_USER_ID, tenantId, factoryId,
      {
        source_unit_ids: childIds,
        target_unit_code: 'WMS-TRS-MERGED-' + token,
        reason: 'Preserve active reservation allocation order when merging child LOT identities',
      } as never,
      'wms-trs-merge-' + token,
      randomUUID(),
      randomUUID(),
    );
    expect(merge.targets).toHaveLength(1);
    const mergedId = merge.targets[0]!.id;

    const mergedAllocations = await adminPool.query<{
      id: string;
      traceability_unit_id: string;
      allocated_quantity: string;
      remaining_quantity: string;
      allocation_sequence: string;
    }>(
      `SELECT a.id::text AS id,
              a.traceability_unit_id::text AS traceability_unit_id,
              a.allocated_quantity::numeric(18,4)::text AS allocated_quantity,
              (a.allocated_quantity-a.consumed_quantity-a.released_quantity-a.remapped_quantity)::numeric(18,4)::text AS remaining_quantity,
              a.allocation_sequence::text AS allocation_sequence
       FROM inventory_reservation_traceability_allocations a
       WHERE a.tenant_id=$1 AND a.factory_id=$2 AND a.reservation_id=$3
         AND a.allocated_quantity>a.consumed_quantity+a.released_quantity+a.remapped_quantity
       ORDER BY a.allocation_sequence`,
      [tenantId, factoryId, mergeReservation.id],
    );
    expect(mergedAllocations.rows.map(({ traceability_unit_id, allocated_quantity, remaining_quantity, allocation_sequence }) => ({
      traceability_unit_id, allocated_quantity, remaining_quantity, allocation_sequence,
    }))).toEqual([
      { traceability_unit_id: mergedId, allocated_quantity: '1.0000', remaining_quantity: '1.0000', allocation_sequence: '1' },
      { traceability_unit_id: mergedId, allocated_quantity: '2.0000', remaining_quantity: '2.0000', allocation_sequence: '2' },
    ]);

    const mergeRemap = await adminPool.query<{
      target_allocation_id: string;
      source_unit_id: string;
      target_unit_id: string;
      source_allocation_sequence: string;
      target_allocation_sequence: string;
      quantity: string;
    }>(
      `SELECT target_allocation_id::text AS target_allocation_id,
              source_unit_id::text AS source_unit_id, target_unit_id::text AS target_unit_id,
              source_allocation_sequence::text AS source_allocation_sequence,
              target_allocation_sequence::text AS target_allocation_sequence,
              quantity::numeric(18,4)::text AS quantity
       FROM inventory_reservation_traceability_allocation_remaps
       WHERE transformation_id=$1
       ORDER BY target_allocation_sequence`,
      [merge.transformation_id],
    );
    expect(mergeRemap.rows).toEqual([
      { target_allocation_id: mergedAllocations.rows[0]!.id, source_unit_id: childIds[0], target_unit_id: mergedId, source_allocation_sequence: '1', target_allocation_sequence: '1', quantity: '1.0000' },
      { target_allocation_id: mergedAllocations.rows[1]!.id, source_unit_id: childIds[1], target_unit_id: mergedId, source_allocation_sequence: '2', target_allocation_sequence: '2', quantity: '2.0000' },
    ]);

    const mergeIssueKey = 'wms-trs-merge-issue-' + token;
    await service.transitionReservation(
      TEST_USER_ID, tenantId, factoryId, itemId, mergeReservation.id,
      { target_status: 'CONSUMED', quantity: 3 } as TransitionInventoryReservationDto,
      mergeIssueKey,
      randomUUID(),
      randomUUID(),
    );
    const mergeConsumption = await adminPool.query<{ id: string }>(
      `SELECT id::text AS id FROM inventory_reservation_consumptions
       WHERE tenant_id=$1 AND factory_id=$2 AND reservation_id=$3 AND idempotency_key=$4`,
      [tenantId, factoryId, mergeReservation.id, mergeIssueKey],
    );
    expect(mergeConsumption.rows[0]?.id).toBeTruthy();
    const mergedConsumed = await adminPool.query<{
      reservation_allocation_id: string;
      allocation_sequence: string;
      traceability_unit_id: string;
      quantity: string;
    }>(
      `SELECT reservation_allocation_id::text AS reservation_allocation_id,
              allocation_sequence::text AS allocation_sequence,
              traceability_unit_id::text AS traceability_unit_id,
              quantity::numeric(18,4)::text AS quantity
       FROM inventory_reservation_consumption_traceability_allocations
       WHERE tenant_id=$1 AND factory_id=$2 AND consumption_id=$3
       ORDER BY allocation_sequence`,
      [tenantId, factoryId, mergeConsumption.rows[0]!.id],
    );
    expect(mergedConsumed.rows).toEqual([
      {
        reservation_allocation_id: mergedAllocations.rows[0]!.id,
        allocation_sequence: '1',
        traceability_unit_id: mergedId,
        quantity: '1.0000',
      },
      {
        reservation_allocation_id: mergedAllocations.rows[1]!.id,
        allocation_sequence: '2',
        traceability_unit_id: mergedId,
        quantity: '2.0000',
      },
    ]);

    const mergeBalance = await adminPool.query<{
      aggregate_on_hand: string;
      aggregate_reserved: string;
      traceability_on_hand: string;
      traceability_reserved: string;
    }>(
      `SELECT
         (SELECT quantity_on_hand::numeric(18,4)::text FROM inventory_stock_balances WHERE item_id=$1) AS aggregate_on_hand,
         (SELECT quantity_reserved::numeric(18,4)::text FROM inventory_stock_balances WHERE item_id=$1) AS aggregate_reserved,
         (SELECT COALESCE(SUM(quantity_on_hand),0)::numeric(18,4)::text FROM inventory_traceability_location_balances WHERE item_id=$1) AS traceability_on_hand,
         (SELECT COALESCE(SUM(quantity_reserved),0)::numeric(18,4)::text FROM inventory_traceability_location_balances WHERE item_id=$1) AS traceability_reserved`,
      [itemId],
    );
    expect(mergeBalance.rows[0]).toMatchObject({
      aggregate_on_hand: '6.0000',
      aggregate_reserved: '0.0000',
      traceability_on_hand: '6.0000',
      traceability_reserved: '0.0000',
    });
  });

  it('serializes competing stock-conserving split commands against one source LOT', async () => {
    const itemId = await createItem('6.0000');
    const token = randomUUID().slice(0, 8);
    const defaultResult = await adminPool.query<{ id: string }>(
      `SELECT id::text AS id FROM inventory_locations
       WHERE tenant_id=$1 AND factory_id=$2 AND is_default=TRUE AND status='ACTIVE'`,
      [tenantId, factoryId],
    );
    const defaultLocationId = defaultResult.rows[0]?.id;
    if (!defaultLocationId) throw new Error('Factory UNASSIGNED location missing');

    const warehouse = await locationService.createLocation(
      TEST_USER_ID, tenantId, factoryId,
      { location_code: 'WMS-TR-WH-' + token, name: 'Transformation race warehouse', location_type: 'WAREHOUSE' } as never,
      null, randomUUID(),
    );
    const bin = await locationService.createLocation(
      TEST_USER_ID, tenantId, factoryId,
      { location_code: 'WMS-TR-BIN-' + token, name: 'Transformation race bin', location_type: 'BIN', parent_location_id: warehouse.id } as never,
      null, randomUUID(),
    );
    locationIds.push(warehouse.id, bin.id);

    const policy = await adminPool.query<{ id: string }>(
      `INSERT INTO inventory_material_allocation_policies (
         tenant_id, factory_id, policy_scope, inventory_item_id, allocation_policy,
         require_traceability, created_by_user_id, updated_by_user_id
       ) VALUES ($1,$2,'MATERIAL',$3,'FIFO',TRUE,$4,$4)
       RETURNING id::text AS id`,
      [tenantId, factoryId, itemId, TEST_USER_ID],
    );
    if (policy.rows[0]?.id) policyIds.push(policy.rows[0].id);

    const source = await traceabilityService.createUnit(
      TEST_USER_ID, tenantId, factoryId,
      {
        unit_type: 'LOT',
        product_role: 'MATERIAL',
        unit_code: 'WMS-TR-SOURCE-' + token,
        inventory_item_id: itemId,
        quantity: 6,
        unit: 'PCS',
        external_reference: 'WMS-TR-RACE-' + token,
      } as never,
      'wms-tr-source-' + token, randomUUID(), randomUUID(),
    );
    if (!source.id) throw new Error('Transformation race source LOT was not created');

    await locationService.transferStock(
      TEST_USER_ID, tenantId, factoryId, itemId,
      {
        movement_purpose: 'PUT_AWAY',
        source_location_id: defaultLocationId,
        destination_location_id: bin.id,
        traceability_unit_id: source.id,
        quantity: 6,
      } as never,
      'wms-tr-putaway-' + token, null, randomUUID(),
    );

    const split = (suffix: string) => traceabilityService.splitLot(
      TEST_USER_ID, tenantId, factoryId, source.id,
      {
        reason: 'Competing split command must be serialized by the inventory item lock',
        outputs: [
          {
            unit_type: 'LOT',
            unit_code: 'WMS-TR-' + token + '-' + suffix + '-A',
            quantity: 3,
            locations: [{ location_id: bin.id, quantity: 3 }],
          },
          {
            unit_type: 'LOT',
            unit_code: 'WMS-TR-' + token + '-' + suffix + '-B',
            quantity: 3,
            locations: [{ location_id: bin.id, quantity: 3 }],
          },
        ],
      } as never,
      'wms-tr-split-' + token + '-' + suffix,
      randomUUID(),
      randomUUID(),
    );

    const results = await Promise.allSettled([split('ONE'), split('TWO')]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1);
    const rejectedSplit = results.find((result) => result.status === 'rejected');
    if (rejectedSplit?.status === 'rejected') {
      expect(String(rejectedSplit.reason?.message ?? rejectedSplit.reason))
        .toContain('only ACTIVE material LOT identities');
    }

    const sourceState = await adminPool.query<{ status: string }>(
      'SELECT status FROM traceability_units WHERE id=$1 AND tenant_id=$2 AND factory_id=$3',
      [source.id, tenantId, factoryId],
    );
    expect(sourceState.rows[0]?.status).toBe('DISPOSED');

    const outputs = await adminPool.query<{ unit_type: string; status: string; quantity: string }>(
      `SELECT unit_type, status, quantity::text
       FROM traceability_units
       WHERE inventory_item_id=$1 AND external_reference LIKE 'LOT_SERIAL_TRANSFORMATION:%'
       ORDER BY unit_code`,
      [itemId],
    );
    expect(outputs.rows).toHaveLength(2);
    expect(outputs.rows.every((row) => row.unit_type === 'LOT' && row.status === 'ACTIVE')).toBe(true);
    expect(outputs.rows.reduce((sum, row) => sum + Number(row.quantity), 0)).toBe(6);

    const evidence = await adminPool.query<{
      transformations: string;
      genealogy_edges: string;
      transformation_lines: string;
    }>(
      `SELECT
         (SELECT count(*)::text FROM inventory_traceability_transformations WHERE inventory_item_id=$1) AS transformations,
         (SELECT count(*)::text FROM product_genealogy_events WHERE source_unit_id=$2 AND relationship_type='SPLIT_INTO') AS genealogy_edges,
         (SELECT count(*)::text FROM inventory_traceability_transformation_lines l
          JOIN inventory_traceability_transformations h ON h.id=l.transformation_id
          WHERE h.inventory_item_id=$1) AS transformation_lines`,
      [itemId, source.id],
    );
    expect(evidence.rows[0]).toMatchObject({
      transformations: '1',
      genealogy_edges: '2',
      transformation_lines: '2',
    });

    const balances = await adminPool.query<{
      aggregate_on_hand: string;
      location_on_hand: string;
      traceability_on_hand: string;
      aggregate_reserved: string;
      location_reserved: string;
      traceability_reserved: string;
    }>(
      `SELECT
         (SELECT quantity_on_hand::numeric(18,4)::text FROM inventory_stock_balances WHERE item_id=$1) AS aggregate_on_hand,
         (SELECT COALESCE(sum(quantity_on_hand),0)::numeric(18,4)::text FROM inventory_location_balances WHERE item_id=$1) AS location_on_hand,
         (SELECT COALESCE(sum(quantity_on_hand),0)::numeric(18,4)::text FROM inventory_traceability_location_balances WHERE item_id=$1) AS traceability_on_hand,
         (SELECT quantity_reserved::numeric(18,4)::text FROM inventory_stock_balances WHERE item_id=$1) AS aggregate_reserved,
         (SELECT COALESCE(sum(quantity_reserved),0)::numeric(18,4)::text FROM inventory_location_balances WHERE item_id=$1) AS location_reserved,
         (SELECT COALESCE(sum(quantity_reserved),0)::numeric(18,4)::text FROM inventory_traceability_location_balances WHERE item_id=$1) AS traceability_reserved`,
      [itemId],
    );
    expect(balances.rows[0]).toMatchObject({
      aggregate_on_hand: '6.0000',
      location_on_hand: '6.0000',
      traceability_on_hand: '6.0000',
      aggregate_reserved: '0.0000',
      location_reserved: '0.0000',
      traceability_reserved: '0.0000',
    });
  });

  it('serializes concurrent reservations and never over-reserves aggregate stock', async () => {
    const itemId = await createItem('10.0000');
    const request = (key: string) => service.createReservation(
      TEST_USER_ID, tenantId, factoryId, itemId,
      { quantity: 7 } as CreateInventoryReservationDto,
      key, null, null,
    );

    const results = await Promise.allSettled([
      request('wms-concurrent-' + randomUUID()),
      request('wms-concurrent-' + randomUUID()),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1);

    const balances = await adminPool.query<{ quantity_on_hand: string; quantity_reserved: string }>(
      'SELECT quantity_on_hand::text, quantity_reserved::text FROM inventory_stock_balances WHERE tenant_id=$1 AND factory_id=$2 AND item_id=$3',
      [tenantId, factoryId, itemId],
    );
    expect(balances.rows[0]).toMatchObject({ quantity_on_hand: '10.0000', quantity_reserved: '7.0000' });

    const reservationTotals = await adminPool.query<{ remaining: string; count: string }>(
      `SELECT COALESCE(SUM(remaining_quantity),0)::text AS remaining, count(*)::text AS count
       FROM inventory_reservations WHERE tenant_id=$1 AND factory_id=$2 AND item_id=$3 AND status='RESERVED'`,
      [tenantId, factoryId, itemId],
    );
    expect(reservationTotals.rows[0]).toMatchObject({ remaining: '7.0000', count: '1' });
  });

  it('allocates the first released production BOM requirement FEFO across bins, then issues the earliest lot idempotently', async () => {
    const itemId = await createItem('10.0000');
    const defaultResult = await adminPool.query<{ id: string }>(
      `SELECT id::text AS id FROM inventory_locations
       WHERE tenant_id=$1 AND factory_id=$2 AND is_default=TRUE AND status='ACTIVE'`,
      [tenantId, factoryId],
    );
    const defaultLocationId = defaultResult.rows[0]?.id;
    if (!defaultLocationId) throw new Error('Factory UNASSIGNED location missing');

    const warehouse = await locationService.createLocation(
      TEST_USER_ID, tenantId, factoryId,
      { location_code: 'WMS-WH-' + randomUUID().slice(0, 8), name: 'FEFO integration warehouse', location_type: 'WAREHOUSE' } as never,
      null, randomUUID(),
    );
    const binA = await locationService.createLocation(
      TEST_USER_ID, tenantId, factoryId,
      { location_code: 'WMS-BIN-A-' + randomUUID().slice(0, 8), name: 'Earliest-expiry bin', location_type: 'BIN', parent_location_id: warehouse.id } as never,
      null, randomUUID(),
    );
    const binB = await locationService.createLocation(
      TEST_USER_ID, tenantId, factoryId,
      { location_code: 'WMS-BIN-B-' + randomUUID().slice(0, 8), name: 'Later-expiry bin', location_type: 'BIN', parent_location_id: warehouse.id } as never,
      null, randomUUID(),
    );
    locationIds.push(warehouse.id, binA.id, binB.id);

    const createLot = async (
      code: string,
      quantity: string,
      expiry: string,
      key: string,
      options: { attributes?: Record<string, unknown> } = {},
    ) => {
      const unit = await traceabilityService.createUnit(
        TEST_USER_ID, tenantId, factoryId,
        {
          unit_type: 'LOT',
          product_role: 'MATERIAL',
          unit_code: code,
          barcode_value: 'BAR-' + code,
          inventory_item_id: itemId,
          quantity: Number(quantity),
          unit: 'PCS',
          external_reference: 'SUPPLIER-' + code,
          expires_at: expiry,
          attributes: options.attributes ?? {},
        } as never,
        key, randomUUID(), randomUUID(),
      );
      if (!unit.id) throw new Error('FEFO traceability lot fixture was not created');
      return unit.id;
    };

    const databaseDateResult = await adminPool.query<{ current_date: string }>(
      'SELECT CURRENT_DATE::text AS current_date',
    );
    const databaseCurrentDate = databaseDateResult.rows[0]?.current_date;
    if (!databaseCurrentDate || !/^\d{4}-\d{2}-\d{2}$/.test(databaseCurrentDate)) {
      throw new Error('PostgreSQL CURRENT_DATE is unavailable for FEFO expiry fixtures');
    }
    const expiryFromDatabaseDate = (offsetDays: number): string => {
      const date = new Date(databaseCurrentDate + 'T00:00:00.000Z');
      date.setUTCDate(date.getUTCDate() + offsetDays);
      return date.toISOString().slice(0, 10);
    };
    const earlyLotId = await createLot('LOT-EARLIEST-' + randomUUID().slice(0, 6), '3.0000', expiryFromDatabaseDate(30), 'wms-fefo-early-' + randomUUID());
    const lateLotId = await createLot('LOT-LATER-' + randomUUID().slice(0, 6), '4.0000', expiryFromDatabaseDate(90), 'wms-fefo-late-' + randomUUID());
    const expiredLotId = await createLot('LOT-EXPIRED-' + randomUUID().slice(0, 6), '0.5000', expiryFromDatabaseDate(-1), 'wms-fefo-expired-' + randomUUID());
    const damagedLotId = await createLot('LOT-DAMAGED-' + randomUUID().slice(0, 6), '0.5000', expiryFromDatabaseDate(90), 'wms-fefo-damaged-' + randomUUID(), {
      attributes: { damaged: true, condition: 'DAMAGED' },
    });
    const heldLotId = await createLot('LOT-HELD-' + randomUUID().slice(0, 6), '0.5000', expiryFromDatabaseDate(90), 'wms-fefo-held-' + randomUUID(), {
      attributes: { held: true, condition: 'HELD' },
    });
    const quarantinedLotId = await createLot('LOT-QUARANTINED-' + randomUUID().slice(0, 6), '0.5000', expiryFromDatabaseDate(90), 'wms-fefo-quarantine-' + randomUUID());
    await adminPool.query(
      `
      INSERT INTO inventory_material_allocation_policies (
        tenant_id, factory_id, policy_scope, inventory_item_id, allocation_policy,
        require_traceability, created_by_user_id, updated_by_user_id
      )
      VALUES ($1,$2,'MATERIAL',$3,'FEFO',TRUE,$4,$4)
      `,
      [tenantId, factoryId, itemId, TEST_USER_ID],
    );

    await locationService.transferStock(
      TEST_USER_ID, tenantId, factoryId, itemId,
      { movement_purpose: 'PUT_AWAY', source_location_id: defaultLocationId,
        destination_location_id: binA.id, traceability_unit_id: earlyLotId, quantity: 3 } as never,
      'wms-putaway-early-' + randomUUID(), null, randomUUID(),
    );
    await locationService.transferStock(
      TEST_USER_ID, tenantId, factoryId, itemId,
      { movement_purpose: 'PUT_AWAY', source_location_id: defaultLocationId,
        destination_location_id: binB.id, traceability_unit_id: lateLotId, quantity: 4 } as never,
      'wms-putaway-late-' + randomUUID(), null, randomUUID(),
    );

    // Put the candidate away while ACTIVE, then quarantine it in place. This
    // proves FEFO excludes a quarantined identity even when its physical BIN is otherwise
    // eligible; a non-pickable/unassigned location cannot explain the exclusion.
    await locationService.transferStock(
      TEST_USER_ID, tenantId, factoryId, itemId,
      { movement_purpose: 'PUT_AWAY', source_location_id: defaultLocationId,
        destination_location_id: binA.id, traceability_unit_id: quarantinedLotId, quantity: 0.5 } as never,
      'wms-putaway-quarantine-candidate-' + randomUUID(), null, randomUUID(),
    );
    await traceabilityService.changeUnitStatus(
      TEST_USER_ID, tenantId, factoryId, quarantinedLotId,
      { target_status: 'QUARANTINED', reason: 'WMS FEFO in-bin quarantine exclusion integration fixture' } as never,
      'wms-fefo-quarantine-status-' + randomUUID(), randomUUID(), randomUUID(),
    );

    const workOrderId = randomUUID();
    const bomLineId = randomUUID();
    const requirementId = randomUUID();
    const correlationId = randomUUID();
    const allocations = await integrationDatabase.transaction(
      { tenantId, userId: TEST_USER_ID },
      async (client) => service.reserveWorkOrderMaterialRequirement(client, {
        userId: TEST_USER_ID, tenantId, factoryId, workOrderId,
        workOrderNumber: 'WO-FIRST-FEFO-' + workOrderId.slice(0, 6),
        requirementId, bomLineId, itemId, itemUnit: 'PCS',
        lineNumber: 1, quantity: '4.0000', correlationId,
      }),
    );
    expect(allocations).toHaveLength(2);
    expect(allocations).toEqual([
      { reservationId: allocations[0]!.reservationId, locationId: binA.id, quantity: '3.0000' },
      { reservationId: allocations[1]!.reservationId, locationId: binB.id, quantity: '1.0000' },
    ]);

    const actualLotReservations = await adminPool.query<{
      traceability_unit_id: string; unit_code: string; allocated_quantity: string; allocation_sequence: number;
    }>(
      `
      SELECT a.traceability_unit_id::text AS traceability_unit_id,
             tu.unit_code, a.allocated_quantity::text, a.allocation_sequence
      FROM inventory_reservation_traceability_allocations a
      JOIN traceability_units tu ON tu.id=a.traceability_unit_id
      WHERE a.tenant_id=$1 AND a.factory_id=$2 AND a.item_id=$3
        AND a.reservation_id = ANY($4::uuid[])
      ORDER BY a.allocation_sequence
      `,
      [tenantId, factoryId, itemId, allocations.map((allocation) => allocation.reservationId)],
    );
    expect(actualLotReservations.rows.map((row) => row.allocated_quantity)).toEqual(['3.0000', '1.0000']);
    expect(actualLotReservations.rows[0]?.unit_code).toContain('LOT-EARLIEST');
    expect(actualLotReservations.rows[1]?.unit_code).toContain('LOT-LATER');
    expect(actualLotReservations.rows.some((row) =>
      [expiredLotId, damagedLotId, heldLotId, quarantinedLotId].includes(row.traceability_unit_id),
    )).toBe(false);
    const excludedAllocations = await adminPool.query<{ count: string }>(
      `SELECT count(*)::text AS count
       FROM inventory_reservation_traceability_allocations
       WHERE tenant_id=$1 AND factory_id=$2 AND item_id=$3
         AND traceability_unit_id = ANY($4::uuid[])`,
      [tenantId, factoryId, itemId, [expiredLotId, damagedLotId, heldLotId, quarantinedLotId]],
    );
    expect(excludedAllocations.rows[0]?.count).toBe('0');

    const quarantinedLotState = await adminPool.query<{
      status: string; location_id: string; quantity_on_hand: string; quantity_reserved: string;
    }>(
      `SELECT tu.status, tlb.location_id::text AS location_id,
              tlb.quantity_on_hand::text, tlb.quantity_reserved::text
       FROM inventory_traceability_location_balances tlb
       JOIN traceability_units tu ON tu.id=tlb.traceability_unit_id
       WHERE tlb.tenant_id=$1 AND tlb.factory_id=$2 AND tlb.item_id=$3
         AND tlb.traceability_unit_id=$4 AND tlb.location_id=$5`,
      [tenantId, factoryId, itemId, quarantinedLotId, binA.id],
    );
    expect(quarantinedLotState.rows[0]).toMatchObject({
      status: 'QUARANTINED', location_id: binA.id,
      quantity_on_hand: '0.5000', quantity_reserved: '0.0000',
    });
    const quarantineEvents = await adminPool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM traceability_unit_status_events
       WHERE tenant_id=$1 AND factory_id=$2 AND unit_id=$3 AND to_status='QUARANTINED'`,
      [tenantId, factoryId, quarantinedLotId],
    );
    expect(quarantineEvents.rows[0]?.count).toBe('1');

    const firstReservationId = allocations[0]!.reservationId;
    const issueKey = 'wms-first-order-partial-issue-' + randomUUID();
    const issueDto = { target_status: 'CONSUMED', quantity: 1 } as TransitionInventoryReservationDto;
    const partial = await service.transitionReservation(
      TEST_USER_ID, tenantId, factoryId, itemId, firstReservationId, issueDto, issueKey, null, randomUUID(),
    );
    const replay = await service.transitionReservation(
      TEST_USER_ID, tenantId, factoryId, itemId, firstReservationId, issueDto, issueKey, null, randomUUID(),
    );
    expect(partial).toMatchObject({
      status: 'RESERVED', quantity: '3.0000', remaining_quantity: '2.0000',
      consumed_quantity: '1.0000', released_quantity: '0.0000', replayed: false,
    });
    expect(replay).toMatchObject({
      status: 'RESERVED', remaining_quantity: '2.0000', consumed_quantity: '1.0000',
      replayed: true, consumed_quantity_this_request: '1.0000',
    });

    // Exercise the same inventory path invoked when the first production work order
    // issues its released BOM material. The partial issue above must not be charged
    // a second time: only the two remaining units in BIN A and one in BIN B are issued.
    const workOrderIssue = await integrationDatabase.transaction(
      { tenantId, userId: TEST_USER_ID },
      async (client) => service.transitionWorkOrderMaterialReservations(
        client,
        {
          userId: TEST_USER_ID, tenantId, factoryId, workOrderId,
          workOrderNumber: 'WO-FIRST-FEFO-' + workOrderId.slice(0, 6),
          correlationId: randomUUID(),
        },
        'CONSUMED',
      ),
    );
    expect(workOrderIssue).toMatchObject({
      reservationCount: 2,
      quantityByItem: [{ item_id: itemId, quantity: '4.0000' }],
    });

    const stock = await adminPool.query<{
      quantity_on_hand: string; quantity_reserved: string;
    }>(
      `SELECT quantity_on_hand::text, quantity_reserved::text FROM inventory_stock_balances
       WHERE tenant_id=$1 AND factory_id=$2 AND item_id=$3`,
      [tenantId, factoryId, itemId],
    );
    expect(stock.rows[0]).toMatchObject({ quantity_on_hand: '6.0000', quantity_reserved: '0.0000' });
    const locationA = await adminPool.query<{ quantity_on_hand: string; quantity_reserved: string }>(
      `SELECT quantity_on_hand::text, quantity_reserved::text FROM inventory_location_balances
       WHERE tenant_id=$1 AND factory_id=$2 AND item_id=$3 AND location_id=$4`,
      [tenantId, factoryId, itemId, binA.id],
    );
    expect(locationA.rows[0]).toMatchObject({ quantity_on_hand: '0.5000', quantity_reserved: '0.0000' });
    const lotBalance = await adminPool.query<{ quantity_on_hand: string; quantity_reserved: string }>(
      `SELECT quantity_on_hand::text, quantity_reserved::text FROM inventory_traceability_location_balances
       WHERE tenant_id=$1 AND factory_id=$2 AND item_id=$3 AND traceability_unit_id=$4 AND location_id=$5`,
      [tenantId, factoryId, itemId, earlyLotId, binA.id],
    );
    expect(lotBalance.rows[0]).toMatchObject({ quantity_on_hand: '0.0000', quantity_reserved: '0.0000' });

    const consumptionEvidence = await adminPool.query<{ issue_count: string; issued_quantity: string }>(
      `SELECT count(*)::text AS issue_count, COALESCE(sum(quantity),0)::text AS issued_quantity
       FROM inventory_reservation_consumptions
       WHERE tenant_id=$1 AND factory_id=$2 AND item_id=$3 AND reservation_id = ANY($4::uuid[])`,
      [tenantId, factoryId, itemId, allocations.map((allocation) => allocation.reservationId)],
    );
    expect(consumptionEvidence.rows[0]).toMatchObject({ issue_count: '3', issued_quantity: '4.0000' });
  });

  it('applies material FIFO ahead of sector FEFO and serializes competing lot reservations', async () => {
    const itemId = await createItem('6.0000');
    const defaultResult = await adminPool.query<{ id: string }>(
      `SELECT id::text AS id FROM inventory_locations
       WHERE tenant_id=$1 AND factory_id=$2 AND is_default=TRUE AND status='ACTIVE'`,
      [tenantId, factoryId],
    );
    const defaultLocationId = defaultResult.rows[0]?.id;
    if (!defaultLocationId) throw new Error('Factory UNASSIGNED location missing');

    const warehouse = await locationService.createLocation(
      TEST_USER_ID, tenantId, factoryId,
      { location_code: 'WMS-FIFO-WH-' + randomUUID().slice(0, 8), name: 'FIFO integration warehouse', location_type: 'WAREHOUSE' } as never,
      null, randomUUID(),
    );
    const bin = await locationService.createLocation(
      TEST_USER_ID, tenantId, factoryId,
      { location_code: 'WMS-FIFO-BIN-' + randomUUID().slice(0, 8), name: 'FIFO competing-demand bin', location_type: 'BIN', parent_location_id: warehouse.id } as never,
      null, randomUUID(),
    );
    locationIds.push(warehouse.id, bin.id);

    const testSectorCode = 'FIFO-' + randomUUID().slice(0, 12).toUpperCase();
    sectorCodes.push(testSectorCode);
    await adminPool.query(
      'UPDATE inventory_items SET sector_code=$4 WHERE tenant_id=$1 AND factory_id=$2 AND id=$3',
      [tenantId, factoryId, itemId, testSectorCode],
    );
    // The more-specific material policy must win over the sector-level FEFO policy.
    await adminPool.query(
      `INSERT INTO inventory_material_allocation_policies (
         tenant_id, factory_id, policy_scope, sector_code, inventory_item_id,
         allocation_policy, require_traceability, created_by_user_id, updated_by_user_id
       )
       VALUES
         ($1,$2,'SECTOR',$3,NULL,'FEFO',TRUE,$5,$5),
         ($1,$2,'MATERIAL',NULL,$4,'FIFO',TRUE,$5,$5)`,
      [tenantId, factoryId, testSectorCode, itemId, TEST_USER_ID],
    );

    const databaseDateResult = await adminPool.query<{ current_date: string }>(
      "SELECT to_char(CURRENT_DATE, 'YYYY-MM-DD') AS current_date",
    );
    const databaseCurrentDate = databaseDateResult.rows[0]?.current_date;
    if (!databaseCurrentDate) {
      throw new Error('PostgreSQL CURRENT_DATE is unavailable for FIFO expiry fixtures');
    }
    const expiryFromDatabaseDate = (offsetDays: number): string => {
      const date = new Date(databaseCurrentDate + 'T00:00:00.000Z');
      date.setUTCDate(date.getUTCDate() + offsetDays);
      return date.toISOString().slice(0, 10);
    };
    const createLot = async (code: string, expiry: string, key: string): Promise<string> => {
      const unit = await traceabilityService.createUnit(
        TEST_USER_ID, tenantId, factoryId,
        {
          unit_type: 'LOT',
          product_role: 'MATERIAL',
          unit_code: code,
          barcode_value: 'BAR-' + code,
          inventory_item_id: itemId,
          quantity: 3,
          unit: 'PCS',
          external_reference: 'SUPPLIER-' + code,
          expires_at: expiry,
          attributes: {},
        } as never,
        key, randomUUID(), randomUUID(),
      );
      if (!unit.id) throw new Error('FIFO traceability lot fixture was not created');
      return unit.id;
    };

    // The first-received lot deliberately expires later. FIFO must not silently
    // become FEFO merely because the second lot has the earlier expiry date.
    const firstReceivedLotId = await createLot(
      'LOT-FIFO-RECEIVED-FIRST-' + randomUUID().slice(0, 6),
      expiryFromDatabaseDate(90),
      'wms-fifo-first-' + randomUUID(),
    );
    await adminPool.query('SELECT pg_sleep(0.02)');
    const secondReceivedLotId = await createLot(
      'LOT-FIFO-RECEIVED-SECOND-' + randomUUID().slice(0, 6),
      expiryFromDatabaseDate(30),
      'wms-fifo-second-' + randomUUID(),
    );
    const receiptOrder = await adminPool.query<{
      id: string; unit_code: string; received_at: string; expires_at: string;
    }>(
      `SELECT tu.id::text AS id, tu.unit_code,
              COALESCE(gr.posted_at, gr.received_at, tu.created_at)::text AS received_at,
              tu.expires_at::text AS expires_at
       FROM traceability_units tu
       LEFT JOIN goods_receipts gr
         ON gr.id=tu.goods_receipt_id AND gr.tenant_id=tu.tenant_id AND gr.factory_id=tu.factory_id
       WHERE tu.tenant_id=$1 AND tu.factory_id=$2
         AND tu.id = ANY($3::uuid[])
       ORDER BY COALESCE(gr.posted_at, gr.received_at, tu.created_at), tu.id`,
      [tenantId, factoryId, [firstReceivedLotId, secondReceivedLotId]],
    );
    expect(receiptOrder.rows.map((row) => row.id)).toEqual([firstReceivedLotId, secondReceivedLotId]);
    expect(new Date(receiptOrder.rows[0]!.received_at).getTime())
      .toBeLessThan(new Date(receiptOrder.rows[1]!.received_at).getTime());
    expect(new Date(receiptOrder.rows[0]!.expires_at).getTime())
      .toBeGreaterThan(new Date(receiptOrder.rows[1]!.expires_at).getTime());

    await locationService.transferStock(
      TEST_USER_ID, tenantId, factoryId, itemId,
      { movement_purpose: 'PUT_AWAY', source_location_id: defaultLocationId,
        destination_location_id: bin.id, traceability_unit_id: firstReceivedLotId, quantity: 3 } as never,
      'wms-fifo-putaway-first-' + randomUUID(), null, randomUUID(),
    );
    await locationService.transferStock(
      TEST_USER_ID, tenantId, factoryId, itemId,
      { movement_purpose: 'PUT_AWAY', source_location_id: defaultLocationId,
        destination_location_id: bin.id, traceability_unit_id: secondReceivedLotId, quantity: 3 } as never,
      'wms-fifo-putaway-second-' + randomUUID(), null, randomUUID(),
    );

    const reserve = (key: string) => service.createReservation(
      TEST_USER_ID, tenantId, factoryId, itemId,
      { quantity: 4, location_id: bin.id } as CreateInventoryReservationDto,
      key, null, randomUUID(),
    );
    const competing = await Promise.allSettled([
      reserve('wms-fifo-competitor-a-' + randomUUID()),
      reserve('wms-fifo-competitor-b-' + randomUUID()),
    ]);
    expect(competing.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(competing.filter((result) => result.status === 'rejected')).toHaveLength(1);
    const rejected = competing.find((result): result is PromiseRejectedResult => result.status === 'rejected');
    expect(String(rejected?.reason?.message ?? rejected?.reason))
      .toContain('Insufficient eligible FIFO lot/serial stock');

    const reservations = await adminPool.query<{
      id: string; quantity: string; status: string;
    }>(
      `SELECT id::text AS id, quantity::text AS quantity, status
       FROM inventory_reservations
       WHERE tenant_id=$1 AND factory_id=$2 AND item_id=$3
       ORDER BY created_at, id`,
      [tenantId, factoryId, itemId],
    );
    expect(reservations.rows).toHaveLength(1);
    expect(reservations.rows[0]).toMatchObject({ quantity: '4.0000', status: 'RESERVED' });

    const allocations = await adminPool.query<{
      traceability_unit_id: string; unit_code: string;
      allocation_sequence: number; allocated_quantity: string;
    }>(
      `SELECT a.traceability_unit_id::text AS traceability_unit_id, tu.unit_code,
              a.allocation_sequence::int AS allocation_sequence, a.allocated_quantity::text AS allocated_quantity
       FROM inventory_reservation_traceability_allocations a
       JOIN traceability_units tu ON tu.id=a.traceability_unit_id
       WHERE a.tenant_id=$1 AND a.factory_id=$2 AND a.item_id=$3
         AND a.reservation_id=$4
       ORDER BY a.allocation_sequence`,
      [tenantId, factoryId, itemId, reservations.rows[0]!.id],
    );
    expect(allocations.rows).toEqual([
      expect.objectContaining({
        traceability_unit_id: firstReceivedLotId,
        allocation_sequence: 1,
        allocated_quantity: '3.0000',
      }),
      expect.objectContaining({
        traceability_unit_id: secondReceivedLotId,
        allocation_sequence: 2,
        allocated_quantity: '1.0000',
      }),
    ]);

    const persistedBalances = await adminPool.query<{
      unit_id: string; quantity_on_hand: string; quantity_reserved: string;
    }>(
      `SELECT traceability_unit_id::text AS unit_id,
              quantity_on_hand::text AS quantity_on_hand,
              quantity_reserved::text AS quantity_reserved
       FROM inventory_traceability_location_balances
       WHERE tenant_id=$1 AND factory_id=$2 AND item_id=$3 AND location_id=$4
       ORDER BY traceability_unit_id`,
      [tenantId, factoryId, itemId, bin.id],
    );
    expect(persistedBalances.rows).toHaveLength(2);
    expect(persistedBalances.rows).toEqual(expect.arrayContaining([
      { unit_id: firstReceivedLotId, quantity_on_hand: '3.0000', quantity_reserved: '3.0000' },
      { unit_id: secondReceivedLotId, quantity_on_hand: '3.0000', quantity_reserved: '1.0000' },
    ]));

    const aggregate = await adminPool.query<{
      stock_on_hand: string; stock_reserved: string;
      bin_on_hand: string; bin_reserved: string;
    }>(
      `SELECT s.quantity_on_hand::text AS stock_on_hand,
              s.quantity_reserved::text AS stock_reserved,
              b.quantity_on_hand::text AS bin_on_hand,
              b.quantity_reserved::text AS bin_reserved
       FROM inventory_stock_balances s
       JOIN inventory_location_balances b
         ON b.tenant_id=s.tenant_id AND b.factory_id=s.factory_id AND b.item_id=s.item_id
       WHERE s.tenant_id=$1 AND s.factory_id=$2 AND s.item_id=$3 AND b.location_id=$4`,
      [tenantId, factoryId, itemId, bin.id],
    );
    expect(aggregate.rows[0]).toEqual({
      stock_on_hand: '6.0000', stock_reserved: '4.0000',
      bin_on_hand: '6.0000', bin_reserved: '4.0000',
    });
  });

  it('uses the effective receipt timestamp as the FEFO tie-break for equal-expiry lots under competing reservations', async () => {
    const itemId = await createItem('6.0000');
    const defaultResult = await adminPool.query<{ id: string }>(
      `SELECT id::text AS id FROM inventory_locations
       WHERE tenant_id=$1 AND factory_id=$2 AND is_default=TRUE AND status='ACTIVE'`,
      [tenantId, factoryId],
    );
    const defaultLocationId = defaultResult.rows[0]?.id;
    if (!defaultLocationId) throw new Error('Factory UNASSIGNED location missing');

    const warehouse = await locationService.createLocation(
      TEST_USER_ID, tenantId, factoryId,
      { location_code: 'WMS-FEFO-TIE-WH-' + randomUUID().slice(0, 8), name: 'FEFO tie-break warehouse', location_type: 'WAREHOUSE' } as never,
      null, randomUUID(),
    );
    const bin = await locationService.createLocation(
      TEST_USER_ID, tenantId, factoryId,
      { location_code: 'WMS-FEFO-TIE-BIN-' + randomUUID().slice(0, 8), name: 'FEFO tie-break competing-demand bin', location_type: 'BIN', parent_location_id: warehouse.id } as never,
      null, randomUUID(),
    );
    locationIds.push(warehouse.id, bin.id);

    await adminPool.query(
      `INSERT INTO inventory_material_allocation_policies (
         tenant_id, factory_id, policy_scope, inventory_item_id, allocation_policy,
         require_traceability, created_by_user_id, updated_by_user_id
       )
       VALUES ($1,$2,'MATERIAL',$3,'FEFO',TRUE,$4,$4)`,
      [tenantId, factoryId, itemId, TEST_USER_ID],
    );

    const databaseDateResult = await adminPool.query<{ current_date: string }>(
      "SELECT to_char(CURRENT_DATE, 'YYYY-MM-DD') AS current_date",
    );
    const databaseCurrentDate = databaseDateResult.rows[0]?.current_date;
    if (!databaseCurrentDate) throw new Error('PostgreSQL CURRENT_DATE is unavailable for FEFO tie-break fixtures');
    const date = new Date(databaseCurrentDate + 'T00:00:00.000Z');
    date.setUTCDate(date.getUTCDate() + 60);
    const sharedExpiry = date.toISOString().slice(0, 10);

    const createLot = async (label: string): Promise<string> => {
      const unitCode = 'LOT-FEFO-EQUAL-EXPIRY-' + label + '-' + randomUUID().slice(0, 6);
      const unit = await traceabilityService.createUnit(
        TEST_USER_ID, tenantId, factoryId,
        {
          unit_type: 'LOT',
          product_role: 'MATERIAL',
          unit_code: unitCode,
          barcode_value: 'BAR-' + unitCode,
          inventory_item_id: itemId,
          quantity: 3,
          unit: 'PCS',
          external_reference: 'SUPPLIER-' + unitCode,
          expires_at: sharedExpiry,
          attributes: {},
        } as never,
        'wms-fefo-equal-expiry-' + label + '-' + randomUUID(), randomUUID(), randomUUID(),
      );
      if (!unit.id) throw new Error('FEFO equal-expiry traceability lot fixture was not created');
      return unit.id;
    };

    // With no GRN-line association, the allocator's documented receipt-time
    // fallback is traceability_units.created_at. Separate commits establish an
    // unambiguous order while both identities retain the exact same expiry.
    const firstReceivedLotId = await createLot('FIRST-RECEIVED');
    await adminPool.query('SELECT pg_sleep(0.04)');
    const secondReceivedLotId = await createLot('SECOND-RECEIVED');
    const receivedOrder = await adminPool.query<{
      id: string; unit_code: string; expires_at: string; received_at: string;
    }>(
      `SELECT tu.id::text AS id, tu.unit_code, tu.expires_at::text AS expires_at,
              COALESCE(gr.posted_at, gr.received_at, tu.created_at)::text AS received_at
       FROM traceability_units tu
       LEFT JOIN goods_receipts gr
         ON gr.id=tu.goods_receipt_id AND gr.tenant_id=tu.tenant_id AND gr.factory_id=tu.factory_id
       WHERE tu.tenant_id=$1 AND tu.factory_id=$2 AND tu.id=ANY($3::uuid[])
       ORDER BY COALESCE(gr.posted_at, gr.received_at, tu.created_at), lower(tu.unit_code), tu.id`,
      [tenantId, factoryId, [firstReceivedLotId, secondReceivedLotId]],
    );
    expect(receivedOrder.rows.map((row) => row.id)).toEqual([firstReceivedLotId, secondReceivedLotId]);
    expect(receivedOrder.rows[0]?.expires_at).toBe(receivedOrder.rows[1]?.expires_at);
    expect(new Date(receivedOrder.rows[0]!.received_at).getTime())
      .toBeLessThan(new Date(receivedOrder.rows[1]!.received_at).getTime());

    await locationService.transferStock(
      TEST_USER_ID, tenantId, factoryId, itemId,
      { movement_purpose: 'PUT_AWAY', source_location_id: defaultLocationId,
        destination_location_id: bin.id, traceability_unit_id: firstReceivedLotId, quantity: 3 } as never,
      'wms-fefo-tie-putaway-first-' + randomUUID(), null, randomUUID(),
    );
    await locationService.transferStock(
      TEST_USER_ID, tenantId, factoryId, itemId,
      { movement_purpose: 'PUT_AWAY', source_location_id: defaultLocationId,
        destination_location_id: bin.id, traceability_unit_id: secondReceivedLotId, quantity: 3 } as never,
      'wms-fefo-tie-putaway-second-' + randomUUID(), null, randomUUID(),
    );

    const reserve = (key: string) => service.createReservation(
      TEST_USER_ID, tenantId, factoryId, itemId,
      { quantity: 4, location_id: bin.id } as CreateInventoryReservationDto,
      key, null, randomUUID(),
    );
    const competing = await Promise.allSettled([
      reserve('wms-fefo-tie-competitor-a-' + randomUUID()),
      reserve('wms-fefo-tie-competitor-b-' + randomUUID()),
    ]);
    expect(competing.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(competing.filter((result) => result.status === 'rejected')).toHaveLength(1);
    const rejected = competing.find((result): result is PromiseRejectedResult => result.status === 'rejected');
    expect(String(rejected?.reason?.message ?? rejected?.reason))
      .toContain('Insufficient eligible FEFO lot/serial stock');

    const reservations = await adminPool.query<{ id: string; quantity: string; status: string }>(
      `SELECT id::text AS id, quantity::text AS quantity, status
       FROM inventory_reservations
       WHERE tenant_id=$1 AND factory_id=$2 AND item_id=$3
       ORDER BY created_at, id`,
      [tenantId, factoryId, itemId],
    );
    expect(reservations.rows).toHaveLength(1);
    expect(reservations.rows[0]).toMatchObject({ quantity: '4.0000', status: 'RESERVED' });

    const allocations = await adminPool.query<{
      traceability_unit_id: string; allocation_sequence: number; allocated_quantity: string;
    }>(
      `SELECT a.traceability_unit_id::text AS traceability_unit_id,
              a.allocation_sequence::int AS allocation_sequence, a.allocated_quantity::text AS allocated_quantity
       FROM inventory_reservation_traceability_allocations a
       WHERE a.tenant_id=$1 AND a.factory_id=$2 AND a.item_id=$3
         AND a.reservation_id=$4
       ORDER BY a.allocation_sequence`,
      [tenantId, factoryId, itemId, reservations.rows[0]!.id],
    );
    expect(allocations.rows).toEqual([
      { traceability_unit_id: firstReceivedLotId, allocation_sequence: 1, allocated_quantity: '3.0000' },
      { traceability_unit_id: secondReceivedLotId, allocation_sequence: 2, allocated_quantity: '1.0000' },
    ]);

    const lotBalances = await adminPool.query<{
      unit_id: string; quantity_on_hand: string; quantity_reserved: string;
    }>(
      `SELECT traceability_unit_id::text AS unit_id,
              quantity_on_hand::text AS quantity_on_hand,
              quantity_reserved::text AS quantity_reserved
       FROM inventory_traceability_location_balances
       WHERE tenant_id=$1 AND factory_id=$2 AND item_id=$3 AND location_id=$4
       ORDER BY traceability_unit_id`,
      [tenantId, factoryId, itemId, bin.id],
    );
    expect(lotBalances.rows).toHaveLength(2);
    expect(lotBalances.rows).toEqual(expect.arrayContaining([
      { unit_id: firstReceivedLotId, quantity_on_hand: '3.0000', quantity_reserved: '3.0000' },
      { unit_id: secondReceivedLotId, quantity_on_hand: '3.0000', quantity_reserved: '1.0000' },
    ]));

    const reconciled = await adminPool.query<{
      stock_on_hand: string; stock_reserved: string; bin_on_hand: string; bin_reserved: string;
    }>(
      `SELECT s.quantity_on_hand::text AS stock_on_hand,
              s.quantity_reserved::text AS stock_reserved,
              b.quantity_on_hand::text AS bin_on_hand,
              b.quantity_reserved::text AS bin_reserved
       FROM inventory_stock_balances s
       JOIN inventory_location_balances b
         ON b.tenant_id=s.tenant_id AND b.factory_id=s.factory_id AND b.item_id=s.item_id
       WHERE s.tenant_id=$1 AND s.factory_id=$2 AND s.item_id=$3 AND b.location_id=$4`,
      [tenantId, factoryId, itemId, bin.id],
    );
    expect(reconciled.rows[0]).toEqual({
      stock_on_hand: '6.0000', stock_reserved: '4.0000',
      bin_on_hand: '6.0000', bin_reserved: '4.0000',
    });
  });

  it('uses actual posted-GRN time ahead of received_at and identity creation order for equal-expiry FEFO lots under contention', async () => {
    const itemId = await createItem('0.0000');
    const approverId = randomUUID();
    await adminPool.query('INSERT INTO users (id, display_name) VALUES ($1, $2)', [
      approverId, 'FEFO posted-GRN integration approver',
    ]);
    approverIds.push(approverId);

    const supplier = await procurementService.createSupplier(
      TEST_USER_ID, tenantId,
      { code: 'WMS-FEFO-GRN-SUP-' + randomUUID().slice(0, 8), name: 'FEFO posted-GRN supplier', country_code: 'BD', currency: 'BDT' } as never,
      null, null,
    );
    supplierIds.push(supplier.id);
    const po = await procurementService.createPurchaseOrder(
      TEST_USER_ID, tenantId, factoryId,
      {
        supplier_id: supplier.id,
        po_number: 'WMS-FEFO-GRN-PO-' + randomUUID().slice(0, 8),
        currency: 'BDT',
        lines: [{
          line_number: 1, inventory_item_id: itemId,
          description: 'FEFO posted-GRN timestamp material',
          quantity: 6, unit: 'PCS', unit_price: 1,
        }],
      } as never,
      'wms-fefo-grn-po-' + randomUUID(), null, null,
    );
    purchaseOrderIds.push(po.id);
    await procurementService.transitionPurchaseOrder(
      TEST_USER_ID, tenantId, factoryId, po.id,
      'SUBMITTED', 1, 'Submit FEFO GRN fixture PO', null, null,
    );
    const approved = await procurementService.transitionPurchaseOrder(
      approverId, tenantId, factoryId, po.id,
      'APPROVED', 2, 'Approve FEFO GRN fixture PO', null, null,
    );
    expect(approved.status).toBe('APPROVED');

    const poLine = await adminPool.query<{ id: string }>(
      'SELECT id::text AS id FROM purchase_order_lines WHERE tenant_id=$1 AND factory_id=$2 AND purchase_order_id=$3 AND line_number=1',
      [tenantId, factoryId, po.id],
    );
    const poLineId = poLine.rows[0]?.id;
    if (!poLineId) throw new Error('FEFO GRN fixture PO line missing');

    // First posted GRN has later received_at. posted_at alone should still
    // rank its LOT ahead of the second receipt.
    const clock = await adminPool.query<{ now: string }>('SELECT clock_timestamp()::text AS now');
    const now = clock.rows[0]?.now;
    if (!now) throw new Error('PostgreSQL clock_timestamp unavailable');
    const firstReceivedAt = new Date(new Date(now).getTime() - 60 * 60 * 1000).toISOString();
    const secondReceivedAt = new Date(new Date(now).getTime() - 2 * 60 * 60 * 1000).toISOString();
    const postGrn = (receivedAt: string, label: string) => goodsReceiptService.postGoodsReceipt(
      TEST_USER_ID, tenantId, factoryId, po.id,
      {
        received_at: receivedAt,
        supplier_delivery_reference: 'FEFO-GRN-' + label + '-' + randomUUID().slice(0, 6),
        notes: 'Real GRN-backed FEFO receipt-time precedence integration fixture',
        lines: [{ purchase_order_line_id: poLineId, received_quantity: 3, rejected_quantity: 0 }],
      } as never,
      'wms-fefo-grn-' + label + '-' + randomUUID(), null, randomUUID(),
    );

    const firstReceipt = await postGrn(firstReceivedAt, 'FIRST-POSTED');
    goodsReceiptIds.push(firstReceipt.id);
    await adminPool.query('SELECT pg_sleep(0.05)');
    const secondReceipt = await postGrn(secondReceivedAt, 'SECOND-POSTED');
    goodsReceiptIds.push(secondReceipt.id);
    expect(firstReceipt.status).toBe('POSTED');
    expect(secondReceipt.status).toBe('POSTED');
    const firstLineId = firstReceipt.lines[0]?.id;
    const secondLineId = secondReceipt.lines[0]?.id;
    if (!firstLineId || !secondLineId) throw new Error('Posted GRN line identity missing');
    expect(firstReceipt.lines[0]?.accepted_quantity).toBe('3.0000');
    expect(secondReceipt.lines[0]?.accepted_quantity).toBe('3.0000');

    const receipts = await adminPool.query<{
      id: string; status: string; line_id: string; accepted_quantity: string;
      received_at: string; posted_at: string; location_id: string; location_type: string;
    }>(
      `SELECT gr.id::text AS id, gr.status, gl.id::text AS line_id,
              gl.accepted_quantity::text AS accepted_quantity,
              gr.received_at::text AS received_at, gr.posted_at::text AS posted_at,
              gr.location_id::text AS location_id, l.location_type
       FROM goods_receipts gr
       JOIN goods_receipt_lines gl ON gl.goods_receipt_id=gr.id
         AND gl.tenant_id=gr.tenant_id AND gl.factory_id=gr.factory_id
       JOIN inventory_locations l ON l.id=gr.location_id
         AND l.tenant_id=gr.tenant_id AND l.factory_id=gr.factory_id
       WHERE gr.tenant_id=$1 AND gr.factory_id=$2 AND gr.id=ANY($3::uuid[])
       ORDER BY gr.posted_at, gr.id`,
      [tenantId, factoryId, [firstReceipt.id, secondReceipt.id]],
    );
    expect(receipts.rows).toHaveLength(2);
    expect(receipts.rows.map(row => row.id)).toEqual([firstReceipt.id, secondReceipt.id]);
    expect(receipts.rows.map(row => row.status)).toEqual(['POSTED', 'POSTED']);
    expect(receipts.rows.map(row => row.line_id)).toEqual([firstLineId, secondLineId]);
    expect(receipts.rows.every(row => row.accepted_quantity === '3.0000')).toBe(true);
    expect(receipts.rows[0]?.location_type).toBe('VIRTUAL');
    expect(new Date(receipts.rows[0]!.posted_at).getTime()).toBeLessThan(new Date(receipts.rows[1]!.posted_at).getTime());
    expect(new Date(receipts.rows[0]!.received_at).getTime()).toBeGreaterThan(new Date(receipts.rows[1]!.received_at).getTime());
    const unassignedLocationId = receipts.rows[0]?.location_id;
    if (!unassignedLocationId || receipts.rows[1]?.location_id !== unassignedLocationId) {
      throw new Error('Both GRNs must post into the same factory UNASSIGNED bucket');
    }

    const dateResult = await adminPool.query<{ current_date: string }>("SELECT to_char(CURRENT_DATE, 'YYYY-MM-DD') AS current_date");
    const currentDate = dateResult.rows[0]?.current_date;
    if (!currentDate) throw new Error('PostgreSQL CURRENT_DATE unavailable');
    const expiry = new Date(currentDate + 'T00:00:00.000Z');
    expiry.setUTCDate(expiry.getUTCDate() + 60);
    const sharedExpiry = expiry.toISOString().slice(0, 10);

    const createLot = async (label: string, lineId: string): Promise<string> => {
      const code = 'LOT-FEFO-POSTED-GRN-' + label + '-' + randomUUID().slice(0, 6);
      const unit = await traceabilityService.createUnit(
        TEST_USER_ID, tenantId, factoryId,
        {
          unit_type: 'LOT', product_role: 'MATERIAL',
          unit_code: code, barcode_value: 'BAR-' + code,
          inventory_item_id: itemId, goods_receipt_line_id: lineId,
          quantity: 3, unit: 'PCS', expires_at: sharedExpiry, attributes: {},
        } as never,
        'wms-fefo-posted-grn-' + label + '-' + randomUUID(), randomUUID(), randomUUID(),
      );
      if (!unit.id) throw new Error('GRN-linked FEFO lot was not created');
      return unit.id;
    };

    // Create the second GRN identity first. A sort on received_at or created_at
    // would incorrectly select this LOT before the first-posted GRN LOT.
    const secondPostedLotId = await createLot('SECOND-POSTED', secondLineId);
    await adminPool.query('SELECT pg_sleep(0.05)');
    const firstPostedLotId = await createLot('FIRST-POSTED', firstLineId);
    const provenance = await adminPool.query<{
      id: string; expiry: string; identity_created_at: string; receipt_status: string;
      received_at: string; posted_at: string; accepted_quantity: string; effective_receipt_at: string;
    }>(
      `SELECT tu.id::text AS id, tu.expires_at::text AS expiry,
              tu.created_at::text AS identity_created_at, gr.status AS receipt_status,
              gr.received_at::text AS received_at, gr.posted_at::text AS posted_at,
              gl.accepted_quantity::text AS accepted_quantity,
              COALESCE(gr.posted_at, gr.received_at, tu.created_at)::text AS effective_receipt_at
       FROM traceability_units tu
       JOIN goods_receipt_lines gl ON gl.id=tu.goods_receipt_line_id
         AND gl.tenant_id=tu.tenant_id AND gl.factory_id=tu.factory_id
       JOIN goods_receipts gr ON gr.id=gl.goods_receipt_id
         AND gr.tenant_id=gl.tenant_id AND gr.factory_id=gl.factory_id
       WHERE tu.tenant_id=$1 AND tu.factory_id=$2 AND tu.id=ANY($3::uuid[])
       ORDER BY COALESCE(gr.posted_at, gr.received_at, tu.created_at), lower(tu.unit_code), tu.id`,
      [tenantId, factoryId, [firstPostedLotId, secondPostedLotId]],
    );
    expect(provenance.rows).toHaveLength(2);
    expect(provenance.rows.map(row => row.id)).toEqual([firstPostedLotId, secondPostedLotId]);
    expect(provenance.rows.every(row => row.receipt_status === 'POSTED' && row.accepted_quantity === '3.0000')).toBe(true);
    expect(provenance.rows[0]?.expiry).toBe(provenance.rows[1]?.expiry);
    expect(new Date(provenance.rows[0]!.posted_at).getTime()).toBeLessThan(new Date(provenance.rows[1]!.posted_at).getTime());
    expect(new Date(provenance.rows[0]!.received_at).getTime()).toBeGreaterThan(new Date(provenance.rows[1]!.received_at).getTime());
    expect(new Date(provenance.rows[0]!.identity_created_at).getTime()).toBeGreaterThan(new Date(provenance.rows[1]!.identity_created_at).getTime());
    expect(new Date(provenance.rows[0]!.effective_receipt_at).getTime()).toBeLessThan(new Date(provenance.rows[1]!.effective_receipt_at).getTime());

    const warehouse = await locationService.createLocation(
      TEST_USER_ID, tenantId, factoryId,
      { location_code: 'WMS-FEFO-GRN-WH-' + randomUUID().slice(0, 8), name: 'FEFO posted-GRN warehouse', location_type: 'WAREHOUSE' } as never,
      null, randomUUID(),
    );
    const bin = await locationService.createLocation(
      TEST_USER_ID, tenantId, factoryId,
      { location_code: 'WMS-FEFO-GRN-BIN-' + randomUUID().slice(0, 8), name: 'FEFO posted-GRN competing-demand bin', location_type: 'BIN', parent_location_id: warehouse.id } as never,
      null, randomUUID(),
    );
    locationIds.push(warehouse.id, bin.id);
    await adminPool.query(
      `INSERT INTO inventory_material_allocation_policies (
         tenant_id, factory_id, policy_scope, inventory_item_id, allocation_policy,
         require_traceability, created_by_user_id, updated_by_user_id
       ) VALUES ($1,$2,'MATERIAL',$3,'FEFO',TRUE,$4,$4)`,
      [tenantId, factoryId, itemId, TEST_USER_ID],
    );

    await locationService.transferStock(
      TEST_USER_ID, tenantId, factoryId, itemId,
      { movement_purpose: 'PUT_AWAY', source_location_id: unassignedLocationId, destination_location_id: bin.id,
        traceability_unit_id: firstPostedLotId, quantity: 3 } as never,
      'wms-fefo-grn-putaway-first-' + randomUUID(), null, randomUUID(),
    );
    await locationService.transferStock(
      TEST_USER_ID, tenantId, factoryId, itemId,
      { movement_purpose: 'PUT_AWAY', source_location_id: unassignedLocationId, destination_location_id: bin.id,
        traceability_unit_id: secondPostedLotId, quantity: 3 } as never,
      'wms-fefo-grn-putaway-second-' + randomUUID(), null, randomUUID(),
    );

    const reserve = (key: string) => service.createReservation(
      TEST_USER_ID, tenantId, factoryId, itemId,
      { quantity: 4, location_id: bin.id } as CreateInventoryReservationDto,
      key, null, randomUUID(),
    );
    const competing = await Promise.allSettled([
      reserve('wms-fefo-grn-competitor-a-' + randomUUID()),
      reserve('wms-fefo-grn-competitor-b-' + randomUUID()),
    ]);
    expect(competing.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(competing.filter(result => result.status === 'rejected')).toHaveLength(1);
    const rejected = competing.find((result): result is PromiseRejectedResult => result.status === 'rejected');
    expect(String(rejected?.reason?.message ?? rejected?.reason)).toContain('Insufficient eligible FEFO lot/serial stock');

    const reservations = await adminPool.query<{ id: string; quantity: string; status: string }>(
      `SELECT id::text AS id, quantity::text AS quantity, status
       FROM inventory_reservations WHERE tenant_id=$1 AND factory_id=$2 AND item_id=$3
       ORDER BY created_at, id`,
      [tenantId, factoryId, itemId],
    );
    expect(reservations.rows).toHaveLength(1);
    expect(reservations.rows[0]).toMatchObject({ quantity: '4.0000', status: 'RESERVED' });
    const allocations = await adminPool.query<{
      traceability_unit_id: string; allocation_sequence: number; allocated_quantity: string;
    }>(
      `SELECT traceability_unit_id::text AS traceability_unit_id, allocation_sequence::int AS allocation_sequence,
              allocated_quantity::text AS allocated_quantity
       FROM inventory_reservation_traceability_allocations
       WHERE tenant_id=$1 AND factory_id=$2 AND item_id=$3 AND reservation_id=$4
       ORDER BY allocation_sequence`,
      [tenantId, factoryId, itemId, reservations.rows[0]!.id],
    );
    expect(allocations.rows).toEqual([
      { traceability_unit_id: firstPostedLotId, allocation_sequence: 1, allocated_quantity: '3.0000' },
      { traceability_unit_id: secondPostedLotId, allocation_sequence: 2, allocated_quantity: '1.0000' },
    ]);

    const lotBalances = await adminPool.query<{
      unit_id: string; quantity_on_hand: string; quantity_reserved: string;
    }>(
      `SELECT traceability_unit_id::text AS unit_id,
              quantity_on_hand::text AS quantity_on_hand,
              quantity_reserved::text AS quantity_reserved
       FROM inventory_traceability_location_balances
       WHERE tenant_id=$1 AND factory_id=$2 AND item_id=$3 AND location_id=$4`,
      [tenantId, factoryId, itemId, bin.id],
    );
    expect(lotBalances.rows).toHaveLength(2);
    expect(lotBalances.rows).toEqual(expect.arrayContaining([
      { unit_id: firstPostedLotId, quantity_on_hand: '3.0000', quantity_reserved: '3.0000' },
      { unit_id: secondPostedLotId, quantity_on_hand: '3.0000', quantity_reserved: '1.0000' },
    ]));
    const reconciled = await adminPool.query<{
      stock_on_hand: string; stock_reserved: string; bin_on_hand: string; bin_reserved: string;
    }>(
      `SELECT s.quantity_on_hand::text AS stock_on_hand, s.quantity_reserved::text AS stock_reserved,
              b.quantity_on_hand::text AS bin_on_hand, b.quantity_reserved::text AS bin_reserved
       FROM inventory_stock_balances s
       JOIN inventory_location_balances b ON b.tenant_id=s.tenant_id
         AND b.factory_id=s.factory_id AND b.item_id=s.item_id
       WHERE s.tenant_id=$1 AND s.factory_id=$2 AND s.item_id=$3 AND b.location_id=$4`,
      [tenantId, factoryId, itemId, bin.id],
    );
    expect(reconciled.rows[0]).toEqual({
      stock_on_hand: '6.0000', stock_reserved: '4.0000',
      bin_on_hand: '6.0000', bin_reserved: '4.0000',
    });
  });

  it('replays duplicate create and partial-issue keys without duplicating reservations or movements', async () => {
    const itemId = await createItem('6.0000');
    const reservationKey = 'wms-duplicate-reserve-' + randomUUID();
    const createRequest = () => service.createReservation(
      TEST_USER_ID, tenantId, factoryId, itemId,
      { quantity: 5 } as CreateInventoryReservationDto,
      reservationKey, null, null,
    );
    const concurrentCreates = await Promise.all([createRequest(), createRequest()]);
    expect(concurrentCreates.map((result) => result.replayed).sort()).toEqual([false, true]);
    expect(new Set(concurrentCreates.map((result) => result.id)).size).toBe(1);

    const reservationId = concurrentCreates[0]!.id;
    const transition = (key: string, quantity: number) => service.transitionReservation(
      TEST_USER_ID, tenantId, factoryId, itemId, reservationId,
      { target_status: 'CONSUMED', quantity } as TransitionInventoryReservationDto,
      key, null, null,
    );

    const issueKey = 'wms-partial-issue-' + randomUUID();
    const partial = await transition(issueKey, 2);
    const replay = await transition(issueKey, 2);
    expect(partial).toMatchObject({
      status: 'RESERVED', quantity: '5.0000',
      remaining_quantity: '3.0000', consumed_quantity: '2.0000',
      released_quantity: '0.0000', replayed: false,
    });
    expect(replay).toMatchObject({
      id: reservationId, replayed: true,
      consumed_quantity_this_request: '2.0000',
      remaining_quantity: '3.0000', consumed_quantity: '2.0000',
    });

    const completed = await transition('wms-final-issue-' + randomUUID(), 3);
    expect(completed).toMatchObject({
      status: 'CONSUMED', remaining_quantity: '0.0000',
      consumed_quantity: '5.0000', released_quantity: '0.0000',
    });

    const evidence = await adminPool.query<{
      consumption_count: string; movement_count: string; consumed_quantity: string;
    }>(
      `
      SELECT count(c.id)::text AS consumption_count,
             count(DISTINCT m.id)::text AS movement_count,
             COALESCE(sum(c.quantity),0)::text AS consumed_quantity
      FROM inventory_reservation_consumptions c
      JOIN inventory_movements m
        ON m.id = c.movement_id AND m.tenant_id = c.tenant_id AND m.factory_id = c.factory_id
      WHERE c.tenant_id=$1 AND c.factory_id=$2 AND c.item_id=$3 AND c.reservation_id=$4
      `,
      [tenantId, factoryId, itemId, reservationId],
    );
    expect(evidence.rows[0]).toMatchObject({
      consumption_count: '2', movement_count: '2', consumed_quantity: '5.0000',
    });

    const finalState = await adminPool.query<{
      quantity_on_hand: string; quantity_reserved: string;
      status: string; remaining_quantity: string; consumed_quantity: string;
    }>(
      `
      SELECT b.quantity_on_hand::text, b.quantity_reserved::text,
             r.status, r.remaining_quantity::text, r.consumed_quantity::text
      FROM inventory_stock_balances b
      JOIN inventory_reservations r
        ON r.item_id=b.item_id AND r.tenant_id=b.tenant_id AND r.factory_id=b.factory_id
      WHERE b.tenant_id=$1 AND b.factory_id=$2 AND b.item_id=$3 AND r.id=$4
      `,
      [tenantId, factoryId, itemId, reservationId],
    );
    expect(finalState.rows[0]).toMatchObject({
      quantity_on_hand: '1.0000', quantity_reserved: '0.0000',
      status: 'CONSUMED', remaining_quantity: '0.0000', consumed_quantity: '5.0000',
    });
  });

  it('allocates concurrent FIFO reservations to successive oldest-received lots without double-claiming a lot', async () => {
    const itemId = await createItem('6.0000');
    const defaultResult = await adminPool.query<{ id: string }>(
      `SELECT id::text AS id FROM inventory_locations
       WHERE tenant_id=$1 AND factory_id=$2 AND is_default=TRUE AND status='ACTIVE'`,
      [tenantId, factoryId],
    );
    const defaultLocationId = defaultResult.rows[0]?.id;
    if (!defaultLocationId) throw new Error('Factory UNASSIGNED location missing');

    const warehouse = await locationService.createLocation(
      TEST_USER_ID, tenantId, factoryId,
      { location_code: 'WMS-FIFO-WH-' + randomUUID().slice(0, 8), name: 'FIFO concurrency warehouse', location_type: 'WAREHOUSE' } as never,
      null, randomUUID(),
    );
    const bin = await locationService.createLocation(
      TEST_USER_ID, tenantId, factoryId,
      { location_code: 'WMS-FIFO-BIN-' + randomUUID().slice(0, 8), name: 'FIFO concurrency bin', location_type: 'BIN', parent_location_id: warehouse.id } as never,
      null, randomUUID(),
    );
    locationIds.push(warehouse.id, bin.id);

    const dateResult = await adminPool.query<{ current_date: string }>(
      "SELECT to_char(CURRENT_DATE, 'YYYY-MM-DD') AS current_date",
    );
    const currentDate = dateResult.rows[0]?.current_date;
    if (!currentDate || !/^\d{4}-\d{2}-\d{2}$/.test(currentDate)) {
      throw new Error('PostgreSQL CURRENT_DATE is unavailable for FIFO lot fixtures');
    }
    const futureExpiry = new Date(currentDate + 'T00:00:00.000Z');
    futureExpiry.setUTCDate(futureExpiry.getUTCDate() + 90);
    const expiry = futureExpiry.toISOString().slice(0, 10);

    const createLot = async (label: string, key: string): Promise<string> => {
      const unitCode = 'LOT-FIFO-' + label + '-' + randomUUID().slice(0, 6);
      const unit = await traceabilityService.createUnit(
        TEST_USER_ID, tenantId, factoryId,
        {
          unit_type: 'LOT',
          product_role: 'MATERIAL',
          unit_code: unitCode,
          barcode_value: 'BAR-' + unitCode,
          inventory_item_id: itemId,
          quantity: 3,
          unit: 'PCS',
          external_reference: 'SUPPLIER-' + unitCode,
          expires_at: expiry,
          attributes: {},
        } as never,
        key, randomUUID(), randomUUID(),
      );
      if (!unit.id) throw new Error('FIFO traceability lot fixture was not created');
      return unit.id;
    };

    const olderLotId = await createLot('OLDER', 'wms-fifo-older-' + randomUUID());
    // Keep receipt timestamps distinct so the test proves receipt ordering, not the
    // final unit-code/location/id tie-breakers.
    await adminPool.query('SELECT pg_sleep(0.02)');
    const newerLotId = await createLot('NEWER', 'wms-fifo-newer-' + randomUUID());

    await adminPool.query(
      `INSERT INTO inventory_material_allocation_policies (
         tenant_id, factory_id, policy_scope, inventory_item_id, allocation_policy,
         require_traceability, created_by_user_id, updated_by_user_id
       ) VALUES ($1,$2,'MATERIAL',$3,'FIFO',TRUE,$4,$4)`,
      [tenantId, factoryId, itemId, TEST_USER_ID],
    );

    await locationService.transferStock(
      TEST_USER_ID, tenantId, factoryId, itemId,
      { movement_purpose: 'PUT_AWAY', source_location_id: defaultLocationId,
        destination_location_id: bin.id, traceability_unit_id: olderLotId, quantity: 3 } as never,
      'wms-fifo-putaway-older-' + randomUUID(), null, randomUUID(),
    );
    await locationService.transferStock(
      TEST_USER_ID, tenantId, factoryId, itemId,
      { movement_purpose: 'PUT_AWAY', source_location_id: defaultLocationId,
        destination_location_id: bin.id, traceability_unit_id: newerLotId, quantity: 3 } as never,
      'wms-fifo-putaway-newer-' + randomUUID(), null, randomUUID(),
    );

    const createCompetingReservation = (key: string) => service.createReservation(
      TEST_USER_ID, tenantId, factoryId, itemId,
      { quantity: 3, location_id: bin.id } as CreateInventoryReservationDto,
      key, null, randomUUID(),
    );
    const concurrent = await Promise.all([
      createCompetingReservation('wms-fifo-demand-a-' + randomUUID()),
      createCompetingReservation('wms-fifo-demand-b-' + randomUUID()),
    ]);
    expect(concurrent).toHaveLength(2);
    expect(concurrent.every((reservation) => reservation.status === 'RESERVED')).toBe(true);

    const persisted = await adminPool.query<{
      reservation_id: string; quantity: string; unit_code: string;
      allocated_quantity: string; received_at: string; created_at: string;
    }>(
      `
      SELECT r.id::text AS reservation_id, r.quantity::text AS quantity,
             tu.unit_code, a.allocated_quantity::text AS allocated_quantity,
             COALESCE(gr.posted_at, gr.received_at, tu.created_at)::text AS received_at,
             r.created_at::text AS created_at
      FROM inventory_reservations r
      JOIN inventory_reservation_traceability_allocations a
        ON a.reservation_id=r.id AND a.tenant_id=r.tenant_id AND a.factory_id=r.factory_id
      JOIN traceability_units tu
        ON tu.id=a.traceability_unit_id AND tu.tenant_id=a.tenant_id AND tu.factory_id=a.factory_id
      LEFT JOIN goods_receipts gr
        ON gr.id=tu.goods_receipt_id AND gr.tenant_id=tu.tenant_id AND gr.factory_id=tu.factory_id
      WHERE r.tenant_id=$1 AND r.factory_id=$2 AND r.item_id=$3
        AND r.id = ANY($4::uuid[])
      ORDER BY r.created_at, r.id, a.allocation_sequence
      `,
      [tenantId, factoryId, itemId, concurrent.map((reservation) => reservation.id)],
    );
    expect(persisted.rows).toHaveLength(2);
    expect(persisted.rows.map((row) => row.quantity)).toEqual(['3.0000', '3.0000']);
    expect(persisted.rows.map((row) => row.allocated_quantity)).toEqual(['3.0000', '3.0000']);
    expect(persisted.rows[0]?.unit_code).toContain('LOT-FIFO-OLDER');
    expect(persisted.rows[1]?.unit_code).toContain('LOT-FIFO-NEWER');
    expect(new Date(persisted.rows[0]!.received_at).getTime())
      .toBeLessThan(new Date(persisted.rows[1]!.received_at).getTime());

    const aggregate = await adminPool.query<{ quantity_on_hand: string; quantity_reserved: string }>(
      `SELECT quantity_on_hand::text, quantity_reserved::text
       FROM inventory_stock_balances WHERE tenant_id=$1 AND factory_id=$2 AND item_id=$3`,
      [tenantId, factoryId, itemId],
    );
    expect(aggregate.rows[0]).toMatchObject({ quantity_on_hand: '6.0000', quantity_reserved: '6.0000' });

    const binBalance = await adminPool.query<{ quantity_on_hand: string; quantity_reserved: string }>(
      `SELECT quantity_on_hand::text, quantity_reserved::text
       FROM inventory_location_balances
       WHERE tenant_id=$1 AND factory_id=$2 AND item_id=$3 AND location_id=$4`,
      [tenantId, factoryId, itemId, bin.id],
    );
    expect(binBalance.rows[0]).toMatchObject({ quantity_on_hand: '6.0000', quantity_reserved: '6.0000' });

    const lotBalances = await adminPool.query<{
      unit_code: string; quantity_on_hand: string; quantity_reserved: string;
    }>(
      `SELECT tu.unit_code, tlb.quantity_on_hand::text, tlb.quantity_reserved::text
       FROM inventory_traceability_location_balances tlb
       JOIN traceability_units tu ON tu.id=tlb.traceability_unit_id
       WHERE tlb.tenant_id=$1 AND tlb.factory_id=$2 AND tlb.item_id=$3
         AND tlb.traceability_unit_id = ANY($4::uuid[])
         AND tlb.location_id=$5
       ORDER BY tu.unit_code`,
      [tenantId, factoryId, itemId, [olderLotId, newerLotId], bin.id],
    );
    expect(lotBalances.rows).toHaveLength(2);
    expect(lotBalances.rows.every((row) =>
      row.quantity_on_hand === '3.0000' && row.quantity_reserved === '3.0000',
    )).toBe(true);
  });


  it('enforces FEFO/FIFO policy per factory and sector across supplier-backed posted GRNs under competing demand', async () => {
    const approverId = randomUUID();
    await adminPool.query('INSERT INTO users (id, display_name) VALUES ($1, $2)', [
      approverId, 'WP02 provider-site acceptance approver',
    ]);
    approverIds.push(approverId);

    const createSite = async (label: string): Promise<{ id: string; unassignedLocationId: string }> => {
      const created = await adminPool.query<{ id: string }>(
        `INSERT INTO factories (tenant_id, code, name, status)
         VALUES ($1,$2,$3,'ACTIVE') RETURNING id::text AS id`,
        [tenantId, 'WP02-SITE-' + label + '-' + randomUUID().slice(0, 8), 'WP02 representative site ' + label],
      );
      const id = created.rows[0]?.id;
      if (!id) throw new Error('WP02 representative factory was not created');
      factoryIds.push(id);
      const location = await adminPool.query<{ id: string }>(
        `SELECT id::text AS id FROM inventory_locations
         WHERE tenant_id=$1 AND factory_id=$2 AND is_default=TRUE AND status='ACTIVE'`,
        [tenantId, id],
      );
      const unassignedLocationId = location.rows[0]?.id;
      if (!unassignedLocationId) throw new Error('WP02 site default UNASSIGNED location was not seeded');
      locationIds.push(unassignedLocationId);
      return { id, unassignedLocationId };
    };

    const siteA = await createSite('A');
    const siteB = await createSite('B');

    const createPolicy = async (
      targetFactoryId: string,
      scope: 'FACTORY' | 'SECTOR',
      allocationPolicy: 'FIFO' | 'FEFO',
      sectorCode: string | null = null,
    ) => {
      const result = await adminPool.query<{ id: string }>(
        `INSERT INTO inventory_material_allocation_policies (
           tenant_id, factory_id, policy_scope, sector_code, inventory_item_id,
           allocation_policy, require_traceability, created_by_user_id, updated_by_user_id
         ) VALUES ($1,$2,$3,$4,NULL,$5,TRUE,$6,$6)
         RETURNING id::text AS id`,
        [tenantId, targetFactoryId, scope, sectorCode, allocationPolicy, TEST_USER_ID],
      );
      const id = result.rows[0]?.id;
      if (!id) throw new Error('WP02 site allocation policy was not created');
      policyIds.push(id);
    };

    // Site A defaults to FEFO; its APPAREL sector overrides that policy with FIFO.
    // Site B uses FIFO for the same FOOD sector code used at Site A.
    await createPolicy(siteA.id, 'FACTORY', 'FEFO');
    await createPolicy(siteA.id, 'SECTOR', 'FIFO', 'APPAREL');
    await createPolicy(siteB.id, 'FACTORY', 'FIFO');

    const supplierA = await procurementService.createSupplier(
      TEST_USER_ID, tenantId,
      {
        code: 'WP02-SOURCE-A-' + randomUUID().slice(0, 8),
        name: 'WP02 Supplier Source A ' + randomUUID().slice(0, 6),
        country_code: 'BD', currency: 'BDT',
      } as never,
      null, null,
    );
    supplierIds.push(supplierA.id);
    const supplierB = await procurementService.createSupplier(
      TEST_USER_ID, tenantId,
      {
        code: 'WP02-SOURCE-B-' + randomUUID().slice(0, 8),
        name: 'WP02 Supplier Source B ' + randomUUID().slice(0, 6),
        country_code: 'BD', currency: 'BDT',
      } as never,
      null, null,
    );
    supplierIds.push(supplierB.id);

    const createItemAtSite = async (targetFactoryId: string, sectorCode: string): Promise<string> => {
      const result = await adminPool.query<{ id: string }>(
        `INSERT INTO inventory_items (
           tenant_id, factory_id, sku, name, unit, sector_code, created_by_user_id
         ) VALUES ($1,$2,$3,$4,'PCS',$5,$6)
         RETURNING id::text AS id`,
        [
          tenantId, targetFactoryId, 'WP02-PROVIDER-SITE-' + randomUUID().slice(0, 10),
          'WP02 provider/site FEFO acceptance material', sectorCode, TEST_USER_ID,
        ],
      );
      const itemId = result.rows[0]?.id;
      if (!itemId) throw new Error('WP02 site allocation item was not created');
      itemIds.push(itemId);
      await adminPool.query(
        `INSERT INTO inventory_stock_balances (
           tenant_id, factory_id, item_id, quantity_on_hand, quantity_reserved
         ) VALUES ($1,$2,$3,0,0)`,
        [tenantId, targetFactoryId, itemId],
      );
      return itemId;
    };

    const createBin = async (targetFactoryId: string, label: string): Promise<string> => {
      const warehouse = await locationService.createLocation(
        TEST_USER_ID, tenantId, targetFactoryId,
        {
          location_code: 'WP02-' + label + '-WH-' + randomUUID().slice(0, 8),
          name: 'WP02 representative warehouse ' + label,
          location_type: 'WAREHOUSE',
        } as never,
        null, randomUUID(),
      );
      const bin = await locationService.createLocation(
        TEST_USER_ID, tenantId, targetFactoryId,
        {
          location_code: 'WP02-' + label + '-BIN-' + randomUUID().slice(0, 8),
          name: 'WP02 representative picking bin ' + label,
          location_type: 'BIN',
          parent_location_id: warehouse.id,
        } as never,
        null, randomUUID(),
      );
      locationIds.push(warehouse.id, bin.id);
      return bin.id;
    };
    const siteABinId = await createBin(siteA.id, 'SITE-A');
    const siteBBinId = await createBin(siteB.id, 'SITE-B');

    const dateResult = await adminPool.query<{ current_date: string }>(
      `SELECT to_char(CURRENT_DATE, 'YYYY-MM-DD') AS current_date`,
    );
    const databaseDate = dateResult.rows[0]?.current_date;
    if (!databaseDate) throw new Error('PostgreSQL CURRENT_DATE unavailable for WP02 fixture');
    const expiryAt = (offsetDays: number): string => {
      const date = new Date(databaseDate + 'T00:00:00.000Z');
      date.setUTCDate(date.getUTCDate() + offsetDays);
      return date.toISOString().slice(0, 10);
    };
    const laterExpiry = expiryAt(60);
    const earlierExpiry = expiryAt(30);

    const createSupplierBackedLot = async (
      label: string,
      targetFactoryId: string,
      itemId: string,
      supplierId: string,
      expiresAt: string,
    ): Promise<{ lotId: string; receiptId: string; supplierId: string; expiry: string }> => {
      const po = await procurementService.createPurchaseOrder(
        TEST_USER_ID, tenantId, targetFactoryId,
        {
          supplier_id: supplierId,
          po_number: 'WP02-PROVIDER-SITE-PO-' + randomUUID().slice(0, 8),
          currency: 'BDT',
          lines: [{
            line_number: 1,
            inventory_item_id: itemId,
            description: 'Supplier-originated representative FEFO/FIFO material',
            quantity: 3,
            unit: 'PCS',
            unit_price: 1,
          }],
        } as never,
        'wp02-provider-site-po-' + randomUUID(), null, randomUUID(),
      );
      purchaseOrderIds.push(po.id);
      await procurementService.transitionPurchaseOrder(
        TEST_USER_ID, tenantId, targetFactoryId, po.id,
        'SUBMITTED', 1, 'Submit representative provider/site FEFO/FIFO PO', null, randomUUID(),
      );
      const approved = await procurementService.transitionPurchaseOrder(
        approverId, tenantId, targetFactoryId, po.id,
        'APPROVED', 2, 'Independent approval for representative provider/site FEFO/FIFO PO', null, randomUUID(),
      );
      expect(approved.status).toBe('APPROVED');

      const poLine = await adminPool.query<{ id: string }>(
        `SELECT id::text AS id FROM purchase_order_lines
         WHERE tenant_id=$1 AND factory_id=$2 AND purchase_order_id=$3 AND line_number=1`,
        [tenantId, targetFactoryId, po.id],
      );
      const poLineId = poLine.rows[0]?.id;
      if (!poLineId) throw new Error('WP02 representative supplier PO line missing');

      const receipt = await goodsReceiptService.postGoodsReceipt(
        TEST_USER_ID, tenantId, targetFactoryId, po.id,
        {
          supplier_delivery_reference: 'WP02-SITE-DELIVERY-' + label + '-' + randomUUID().slice(0, 6),
          notes: 'Supplier-backed representative multi-site allocation evidence',
          lines: [{ purchase_order_line_id: poLineId, received_quantity: 3, rejected_quantity: 0 }],
        } as never,
        'wp02-provider-site-grn-' + randomUUID(), null, randomUUID(),
      );
      goodsReceiptIds.push(receipt.id);
      expect(receipt.status).toBe('POSTED');
      expect(receipt.lines[0]?.accepted_quantity).toBe('3.0000');
      const lineId = receipt.lines[0]?.id;
      if (!lineId) throw new Error('WP02 supplier-backed GRN line missing');

      const unitCode = 'LOT-WP02-' + label + '-' + randomUUID().slice(0, 8);
      const unit = await traceabilityService.createUnit(
        TEST_USER_ID, tenantId, targetFactoryId,
        {
          unit_type: 'LOT',
          product_role: 'MATERIAL',
          unit_code: unitCode,
          barcode_value: 'BAR-' + unitCode,
          inventory_item_id: itemId,
          goods_receipt_line_id: lineId,
          quantity: 3,
          unit: 'PCS',
          expires_at: expiresAt,
          attributes: {},
        } as never,
        'wp02-provider-site-lot-' + randomUUID(), randomUUID(), randomUUID(),
      );
      if (!unit.id) throw new Error('WP02 supplier-backed material LOT was not created');
      return { lotId: unit.id, receiptId: receipt.id, supplierId, expiry: expiresAt };
    };

    const scenarios = [
      {
        label: 'SITE-A-FOOD-FACTORY-FEFO',
        factoryId: siteA.id,
        unassignedLocationId: siteA.unassignedLocationId,
        binId: siteABinId,
        sectorCode: 'FOOD',
        expectedPolicy: 'FEFO' as const,
      },
      {
        label: 'SITE-A-APPAREL-SECTOR-FIFO',
        factoryId: siteA.id,
        unassignedLocationId: siteA.unassignedLocationId,
        binId: siteABinId,
        sectorCode: 'APPAREL',
        expectedPolicy: 'FIFO' as const,
      },
      {
        label: 'SITE-B-FOOD-FACTORY-FIFO',
        factoryId: siteB.id,
        unassignedLocationId: siteB.unassignedLocationId,
        binId: siteBBinId,
        sectorCode: 'FOOD',
        expectedPolicy: 'FIFO' as const,
      },
    ];

    for (const scenario of scenarios) {
      const itemId = await createItemAtSite(scenario.factoryId, scenario.sectorCode);
      // The first source posts first but expires later. The second source posts
      // later but expires sooner: FEFO and FIFO must therefore choose opposite lots.
      const firstPostedLot = await createSupplierBackedLot(
        scenario.label + '-FIRST-POSTED', scenario.factoryId, itemId, supplierA.id, laterExpiry,
      );
      await adminPool.query('SELECT pg_sleep(0.05)');
      const secondPostedLot = await createSupplierBackedLot(
        scenario.label + '-SECOND-POSTED', scenario.factoryId, itemId, supplierB.id, earlierExpiry,
      );

      const receiptProvenance = await adminPool.query<{
        id: string;
        status: string;
        factory_id: string;
        supplier_id: string;
        supplier_name: string;
        posted_at: string;
        received_at: string;
        accepted_quantity: string;
      }>(
        `SELECT gr.id::text AS id, gr.status, gr.factory_id::text AS factory_id,
                po.supplier_id::text AS supplier_id, s.name AS supplier_name,
                gr.posted_at::text AS posted_at, gr.received_at::text AS received_at,
                gl.accepted_quantity::text AS accepted_quantity
         FROM goods_receipts gr
         JOIN purchase_orders po ON po.id=gr.purchase_order_id
           AND po.tenant_id=gr.tenant_id AND po.factory_id=gr.factory_id
         JOIN suppliers s ON s.id=po.supplier_id AND s.tenant_id=po.tenant_id
         JOIN goods_receipt_lines gl ON gl.goods_receipt_id=gr.id
           AND gl.tenant_id=gr.tenant_id AND gl.factory_id=gr.factory_id
         WHERE gr.tenant_id=$1 AND gr.factory_id=$2
           AND gr.id=ANY($3::uuid[])
         ORDER BY gr.posted_at, gr.id`,
        [tenantId, scenario.factoryId, [firstPostedLot.receiptId, secondPostedLot.receiptId]],
      );
      expect(receiptProvenance.rows).toHaveLength(2);
      expect(receiptProvenance.rows.map((row) => row.id)).toEqual([
        firstPostedLot.receiptId, secondPostedLot.receiptId,
      ]);
      expect(receiptProvenance.rows.every((row) =>
        row.status === 'POSTED' && row.factory_id === scenario.factoryId && row.accepted_quantity === '3.0000',
      )).toBe(true);
      expect(receiptProvenance.rows.map((row) => row.supplier_id)).toEqual([supplierA.id, supplierB.id]);
      expect(new Date(receiptProvenance.rows[0]!.posted_at).getTime())
        .toBeLessThan(new Date(receiptProvenance.rows[1]!.posted_at).getTime());

      for (const lot of [firstPostedLot, secondPostedLot]) {
        await locationService.transferStock(
          TEST_USER_ID, tenantId, scenario.factoryId, itemId,
          {
            movement_purpose: 'PUT_AWAY',
            source_location_id: scenario.unassignedLocationId,
            destination_location_id: scenario.binId,
            traceability_unit_id: lot.lotId,
            quantity: 3,
          } as never,
          'wp02-provider-site-putaway-' + randomUUID(), null, randomUUID(),
        );
      }

      const expectedLotOrder = scenario.expectedPolicy === 'FEFO'
        ? [secondPostedLot, firstPostedLot]
        : [firstPostedLot, secondPostedLot];
      const reserve = (key: string) => service.createReservation(
        TEST_USER_ID, tenantId, scenario.factoryId, itemId,
        { quantity: 4, location_id: scenario.binId } as CreateInventoryReservationDto,
        key, null, randomUUID(),
      );
      const competing = await Promise.allSettled([
        reserve('wp02-provider-site-contender-a-' + randomUUID()),
        reserve('wp02-provider-site-contender-b-' + randomUUID()),
      ]);
      expect(competing.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      expect(competing.filter((result) => result.status === 'rejected')).toHaveLength(1);
      const rejected = competing.find(
        (result): result is PromiseRejectedResult => result.status === 'rejected',
      );
      expect(String(rejected?.reason?.message ?? rejected?.reason))
        .toContain('Insufficient eligible ' + scenario.expectedPolicy + ' lot/serial stock');

      const reservations = await adminPool.query<{ id: string; quantity: string; status: string }>(
        `SELECT id::text AS id, quantity::text AS quantity, status
         FROM inventory_reservations
         WHERE tenant_id=$1 AND factory_id=$2 AND item_id=$3
         ORDER BY created_at, id`,
        [tenantId, scenario.factoryId, itemId],
      );
      expect(reservations.rows).toHaveLength(1);
      expect(reservations.rows[0]).toMatchObject({ quantity: '4.0000', status: 'RESERVED' });

      const allocations = await adminPool.query<{
        traceability_unit_id: string;
        allocation_sequence: number;
        allocated_quantity: string;
        supplier_id: string;
        supplier_name: string;
        receipt_status: string;
        posted_at: string;
        expires_at: string;
        accepted_quantity: string;
      }>(
        `SELECT a.traceability_unit_id::text AS traceability_unit_id,
                a.allocation_sequence::int AS allocation_sequence, a.allocated_quantity::text AS allocated_quantity,
                s.id::text AS supplier_id, s.name AS supplier_name,
                gr.status AS receipt_status, gr.posted_at::text AS posted_at,
                tu.expires_at::text AS expires_at,
                gl.accepted_quantity::text AS accepted_quantity
         FROM inventory_reservation_traceability_allocations a
         JOIN traceability_units tu ON tu.id=a.traceability_unit_id
           AND tu.tenant_id=a.tenant_id AND tu.factory_id=a.factory_id
         JOIN goods_receipt_lines gl ON gl.id=tu.goods_receipt_line_id
           AND gl.tenant_id=tu.tenant_id AND gl.factory_id=tu.factory_id
         JOIN goods_receipts gr ON gr.id=gl.goods_receipt_id
           AND gr.tenant_id=gl.tenant_id AND gr.factory_id=gl.factory_id
         JOIN purchase_orders po ON po.id=gr.purchase_order_id
           AND po.tenant_id=gr.tenant_id AND po.factory_id=gr.factory_id
         JOIN suppliers s ON s.id=po.supplier_id AND s.tenant_id=po.tenant_id
         WHERE a.tenant_id=$1 AND a.factory_id=$2 AND a.item_id=$3
           AND a.reservation_id=$4
         ORDER BY a.allocation_sequence`,
        [tenantId, scenario.factoryId, itemId, reservations.rows[0]!.id],
      );
      expect(allocations.rows).toHaveLength(2);
      expect(allocations.rows.map((row) => row.traceability_unit_id))
        .toEqual(expectedLotOrder.map((lot) => lot.lotId));
      expect(allocations.rows.map((row) => row.allocated_quantity)).toEqual(['3.0000', '1.0000']);
      expect(allocations.rows.map((row) => row.supplier_id)).toEqual(
        expectedLotOrder.map((lot) => lot.supplierId),
      );
      expect(allocations.rows.every((row) =>
        row.receipt_status === 'POSTED' && row.accepted_quantity === '3.0000',
      )).toBe(true);
      expect(allocations.rows.map((row) => row.expires_at)).toEqual(
        expectedLotOrder.map((lot) => lot.expiry),
      );

      const effectivePolicy = await adminPool.query<{ allocation_policy: string }>(
        `SELECT COALESCE(
           (SELECT p.allocation_policy FROM inventory_material_allocation_policies p
            WHERE p.tenant_id=i.tenant_id AND p.factory_id=i.factory_id
              AND p.policy_scope='MATERIAL' AND p.inventory_item_id=i.id),
           (SELECT p.allocation_policy FROM inventory_material_allocation_policies p
            WHERE p.tenant_id=i.tenant_id AND p.factory_id=i.factory_id
              AND p.policy_scope='SECTOR' AND lower(p.sector_code)=lower(i.sector_code)),
           (SELECT p.allocation_policy FROM inventory_material_allocation_policies p
            WHERE p.tenant_id=i.tenant_id AND p.factory_id=i.factory_id
              AND p.policy_scope='FACTORY'),
           'FIFO'
         ) AS allocation_policy
         FROM inventory_items i
         WHERE i.tenant_id=$1 AND i.factory_id=$2 AND i.id=$3`,
        [tenantId, scenario.factoryId, itemId],
      );
      expect(effectivePolicy.rows[0]?.allocation_policy).toBe(scenario.expectedPolicy);

      const lotBalances = await adminPool.query<{
        unit_id: string;
        quantity_on_hand: string;
        quantity_reserved: string;
      }>(
        `SELECT traceability_unit_id::text AS unit_id,
                quantity_on_hand::text AS quantity_on_hand,
                quantity_reserved::text AS quantity_reserved
         FROM inventory_traceability_location_balances
         WHERE tenant_id=$1 AND factory_id=$2 AND item_id=$3 AND location_id=$4`,
        [tenantId, scenario.factoryId, itemId, scenario.binId],
      );
      expect(lotBalances.rows).toHaveLength(2);
      const balancesByLot = new Map(lotBalances.rows.map((row) => [row.unit_id, row]));
      expect(balancesByLot.get(expectedLotOrder[0]!.lotId)).toMatchObject({
        quantity_on_hand: '3.0000', quantity_reserved: '3.0000',
      });
      expect(balancesByLot.get(expectedLotOrder[1]!.lotId)).toMatchObject({
        quantity_on_hand: '3.0000', quantity_reserved: '1.0000',
      });

      const reconciled = await adminPool.query<{
        stock_on_hand: string;
        stock_reserved: string;
        bin_on_hand: string;
        bin_reserved: string;
      }>(
        `SELECT s.quantity_on_hand::text AS stock_on_hand,
                s.quantity_reserved::text AS stock_reserved,
                b.quantity_on_hand::text AS bin_on_hand,
                b.quantity_reserved::text AS bin_reserved
         FROM inventory_stock_balances s
         JOIN inventory_location_balances b ON b.tenant_id=s.tenant_id
           AND b.factory_id=s.factory_id AND b.item_id=s.item_id
         WHERE s.tenant_id=$1 AND s.factory_id=$2 AND s.item_id=$3
           AND b.location_id=$4`,
        [tenantId, scenario.factoryId, itemId, scenario.binId],
      );
      expect(reconciled.rows).toEqual([{
        stock_on_hand: '6.0000',
        stock_reserved: '4.0000',
        bin_on_hand: '6.0000',
        bin_reserved: '4.0000',
      }]);
    }
  }, 30000);


  it('honors MATERIAL FIFO over conflicting SECTOR and FACTORY FEFO under competing demand', async () => {
    const approverId = randomUUID();
    await adminPool.query('INSERT INTO users (id, display_name) VALUES ($1, $2)', [
      approverId, 'WP02 material policy precedence approver',
    ]);
    approverIds.push(approverId);

    const factoryResult = await adminPool.query<{ id: string }>(
      `INSERT INTO factories (tenant_id, code, name, status)
       VALUES ($1,$2,$3,'ACTIVE') RETURNING id::text AS id`,
      [tenantId, 'WP02-MATERIAL-POLICY-' + randomUUID().slice(0, 8), 'WP02 material policy precedence site'],
    );
    const scopedFactoryId = factoryResult.rows[0]?.id;
    if (!scopedFactoryId) throw new Error('WP02 material policy precedence factory was not created');
    factoryIds.push(scopedFactoryId);
    const defaultLocationResult = await adminPool.query<{ id: string }>(
      `SELECT id::text AS id FROM inventory_locations
       WHERE tenant_id=$1 AND factory_id=$2 AND is_default=TRUE AND status='ACTIVE'`,
      [tenantId, scopedFactoryId],
    );
    const unassignedLocationId = defaultLocationResult.rows[0]?.id;
    if (!unassignedLocationId) throw new Error('WP02 material policy precedence UNASSIGNED location missing');
    locationIds.push(unassignedLocationId);

    const sectorCode = 'WP02-MATERIAL-' + randomUUID().slice(0, 8).toUpperCase();
    const itemResult = await adminPool.query<{ id: string }>(
      `INSERT INTO inventory_items (
         tenant_id, factory_id, sku, name, unit, sector_code, created_by_user_id
       ) VALUES ($1,$2,$3,$4,'PCS',$5,$6)
       RETURNING id::text AS id`,
      [tenantId, scopedFactoryId, 'WP02-MATERIAL-PRECEDENCE-' + randomUUID().slice(0, 8),
        'WP02 material-scope FIFO precedence material', sectorCode, TEST_USER_ID],
    );
    const itemId = itemResult.rows[0]?.id;
    if (!itemId) throw new Error('WP02 material policy precedence item was not created');
    itemIds.push(itemId);
    await adminPool.query(
      `INSERT INTO inventory_stock_balances (tenant_id, factory_id, item_id, quantity_on_hand, quantity_reserved)
       VALUES ($1,$2,$3,0,0)`,
      [tenantId, scopedFactoryId, itemId],
    );

    const createPolicy = async (
      scope: 'FACTORY' | 'SECTOR' | 'MATERIAL',
      allocationPolicy: 'FIFO' | 'FEFO',
      targetSectorCode: string | null,
      targetItemId: string | null,
    ): Promise<void> => {
      const inserted = await adminPool.query<{ id: string }>(
        `INSERT INTO inventory_material_allocation_policies (
           tenant_id, factory_id, policy_scope, sector_code, inventory_item_id,
           allocation_policy, require_traceability, created_by_user_id, updated_by_user_id
         ) VALUES ($1,$2,$3,$4,$5,$6,TRUE,$7,$7)
         RETURNING id::text AS id`,
        [tenantId, scopedFactoryId, scope, targetSectorCode, targetItemId, allocationPolicy, TEST_USER_ID],
      );
      const id = inserted.rows[0]?.id;
      if (!id) throw new Error('WP02 material policy precedence rule was not created');
      policyIds.push(id);
    };
    await createPolicy('FACTORY', 'FEFO', null, null);
    await createPolicy('SECTOR', 'FEFO', sectorCode, null);
    await createPolicy('MATERIAL', 'FIFO', null, itemId);

    const supplierA = await procurementService.createSupplier(
      TEST_USER_ID, tenantId,
      { code: 'WP02-MATERIAL-SUP-A-' + randomUUID().slice(0, 8),
        name: 'WP02 Material FIFO Supplier A ' + randomUUID().slice(0, 6),
        country_code: 'BD', currency: 'BDT' } as never,
      null, null,
    );
    const supplierB = await procurementService.createSupplier(
      TEST_USER_ID, tenantId,
      { code: 'WP02-MATERIAL-SUP-B-' + randomUUID().slice(0, 8),
        name: 'WP02 Material FIFO Supplier B ' + randomUUID().slice(0, 6),
        country_code: 'BD', currency: 'BDT' } as never,
      null, null,
    );
    supplierIds.push(supplierA.id, supplierB.id);

    const warehouse = await locationService.createLocation(
      TEST_USER_ID, tenantId, scopedFactoryId,
      { location_code: 'WP02-MAT-FIFO-WH-' + randomUUID().slice(0, 8),
        name: 'WP02 material FIFO precedence warehouse', location_type: 'WAREHOUSE' } as never,
      null, randomUUID(),
    );
    const bin = await locationService.createLocation(
      TEST_USER_ID, tenantId, scopedFactoryId,
      { location_code: 'WP02-MAT-FIFO-BIN-' + randomUUID().slice(0, 8),
        name: 'WP02 material FIFO precedence picking BIN', location_type: 'BIN',
        parent_location_id: warehouse.id } as never,
      null, randomUUID(),
    );
    locationIds.push(warehouse.id, bin.id);

    const dateResult = await adminPool.query<{ current_date: string }>(
      `SELECT to_char(CURRENT_DATE, 'YYYY-MM-DD') AS current_date`,
    );
    const currentDate = dateResult.rows[0]?.current_date;
    if (!currentDate) throw new Error('PostgreSQL CURRENT_DATE is unavailable for material policy fixture');
    const expiryAt = (days: number): string => {
      const date = new Date(currentDate + 'T00:00:00.000Z');
      date.setUTCDate(date.getUTCDate() + days);
      return date.toISOString().slice(0, 10);
    };
    const laterExpiry = expiryAt(60);
    const earlierExpiry = expiryAt(30);

    const createSupplierBackedLot = async (
      label: string, supplierId: string, expiresAt: string,
    ): Promise<{ lotId: string; receiptId: string; supplierId: string; expiresAt: string }> => {
      const po = await procurementService.createPurchaseOrder(
        TEST_USER_ID, tenantId, scopedFactoryId,
        { supplier_id: supplierId, po_number: 'WP02-MAT-FIFO-PO-' + randomUUID().slice(0, 8),
          currency: 'BDT', lines: [{ line_number: 1, inventory_item_id: itemId,
            description: 'Supplier-backed material-policy precedence lot',
            quantity: 3, unit: 'PCS', unit_price: 1 }] } as never,
        'wp02-mat-fifo-po-' + randomUUID(), null, randomUUID(),
      );
      purchaseOrderIds.push(po.id);
      await procurementService.transitionPurchaseOrder(
        TEST_USER_ID, tenantId, scopedFactoryId, po.id,
        'SUBMITTED', 1, 'Submit material policy precedence purchase order', null, randomUUID(),
      );
      const approved = await procurementService.transitionPurchaseOrder(
        approverId, tenantId, scopedFactoryId, po.id,
        'APPROVED', 2, 'Approve material policy precedence purchase order', null, randomUUID(),
      );
      expect(approved.status).toBe('APPROVED');
      const poLineResult = await adminPool.query<{ id: string }>(
        `SELECT id::text AS id FROM purchase_order_lines
         WHERE tenant_id=$1 AND factory_id=$2 AND purchase_order_id=$3 AND line_number=1`,
        [tenantId, scopedFactoryId, po.id],
      );
      const poLineId = poLineResult.rows[0]?.id;
      if (!poLineId) throw new Error('WP02 material policy precedence PO line missing');
      const receipt = await goodsReceiptService.postGoodsReceipt(
        TEST_USER_ID, tenantId, scopedFactoryId, po.id,
        { supplier_delivery_reference: 'WP02-MAT-FIFO-DELIVERY-' + label + '-' + randomUUID().slice(0, 6),
          notes: 'Supplier-backed material-scope FIFO precedence evidence',
          lines: [{ purchase_order_line_id: poLineId, received_quantity: 3, rejected_quantity: 0 }] } as never,
        'wp02-mat-fifo-grn-' + randomUUID(), null, randomUUID(),
      );
      goodsReceiptIds.push(receipt.id);
      expect(receipt.status).toBe('POSTED');
      expect(receipt.lines[0]?.accepted_quantity).toBe('3.0000');
      const receiptLineId = receipt.lines[0]?.id;
      if (!receiptLineId) throw new Error('WP02 material policy precedence GRN line missing');
      const unitCode = 'LOT-WP02-MATERIAL-FIFO-' + label + '-' + randomUUID().slice(0, 8);
      const unit = await traceabilityService.createUnit(
        TEST_USER_ID, tenantId, scopedFactoryId,
        { unit_type: 'LOT', product_role: 'MATERIAL', unit_code: unitCode,
          barcode_value: 'BAR-' + unitCode, inventory_item_id: itemId,
          goods_receipt_line_id: receiptLineId, quantity: 3, unit: 'PCS',
          expires_at: expiresAt, attributes: {} } as never,
        'wp02-mat-fifo-lot-' + randomUUID(), randomUUID(), randomUUID(),
      );
      if (!unit.id) throw new Error('WP02 material policy precedence LOT was not created');
      return { lotId: unit.id, receiptId: receipt.id, supplierId, expiresAt };
    };

    const oldestReceived = await createSupplierBackedLot('OLDEST-RECEIVED', supplierA.id, laterExpiry);
    await adminPool.query('SELECT pg_sleep(0.05)');
    const newerReceived = await createSupplierBackedLot('NEWER-RECEIVED', supplierB.id, earlierExpiry);

    const provenance = await adminPool.query<{
      receipt_id: string; status: string; supplier_id: string; posted_at: string;
      received_at: string; expires_at: string; accepted_quantity: string;
    }>(
      `SELECT gr.id::text AS receipt_id, gr.status, po.supplier_id::text AS supplier_id,
              gr.posted_at::text AS posted_at, gr.received_at::text AS received_at,
              tu.expires_at::text AS expires_at, gl.accepted_quantity::text AS accepted_quantity
       FROM goods_receipts gr
       JOIN purchase_orders po ON po.id=gr.purchase_order_id
         AND po.tenant_id=gr.tenant_id AND po.factory_id=gr.factory_id
       JOIN goods_receipt_lines gl ON gl.goods_receipt_id=gr.id
         AND gl.tenant_id=gr.tenant_id AND gl.factory_id=gr.factory_id
       JOIN traceability_units tu ON tu.goods_receipt_line_id=gl.id
         AND tu.tenant_id=gl.tenant_id AND tu.factory_id=gl.factory_id
       WHERE gr.tenant_id=$1 AND gr.factory_id=$2 AND gr.id=ANY($3::uuid[])
       ORDER BY gr.posted_at, gr.id`,
      [tenantId, scopedFactoryId, [oldestReceived.receiptId, newerReceived.receiptId]],
    );
    expect(provenance.rows).toHaveLength(2);
    expect(provenance.rows.map((row) => row.receipt_id)).toEqual([oldestReceived.receiptId, newerReceived.receiptId]);
    expect(provenance.rows.every((row) => row.status === 'POSTED' && row.accepted_quantity === '3.0000')).toBe(true);
    expect(provenance.rows[0]?.supplier_id).toBe(supplierA.id);
    expect(provenance.rows[1]?.supplier_id).toBe(supplierB.id);
    expect(new Date(provenance.rows[0]!.posted_at).getTime())
      .toBeLessThan(new Date(provenance.rows[1]!.posted_at).getTime());
    expect(provenance.rows.map((row) => row.expires_at)).toEqual([laterExpiry, earlierExpiry]);

    await locationService.transferStock(
      TEST_USER_ID, tenantId, scopedFactoryId, itemId,
      { movement_purpose: 'PUT_AWAY', source_location_id: unassignedLocationId,
        destination_location_id: bin.id, traceability_unit_id: oldestReceived.lotId, quantity: 3 } as never,
      'wp02-mat-fifo-putaway-oldest-' + randomUUID(), null, randomUUID(),
    );
    await locationService.transferStock(
      TEST_USER_ID, tenantId, scopedFactoryId, itemId,
      { movement_purpose: 'PUT_AWAY', source_location_id: unassignedLocationId,
        destination_location_id: bin.id, traceability_unit_id: newerReceived.lotId, quantity: 3 } as never,
      'wp02-mat-fifo-putaway-newer-' + randomUUID(), null, randomUUID(),
    );

    const effectivePolicy = await adminPool.query<{ allocation_policy: string }>(
      `SELECT COALESCE(
         (SELECT p.allocation_policy FROM inventory_material_allocation_policies p
          WHERE p.tenant_id=i.tenant_id AND p.factory_id=i.factory_id
            AND p.policy_scope='MATERIAL' AND p.inventory_item_id=i.id),
         (SELECT p.allocation_policy FROM inventory_material_allocation_policies p
          WHERE p.tenant_id=i.tenant_id AND p.factory_id=i.factory_id
            AND p.policy_scope='SECTOR' AND lower(p.sector_code)=lower(i.sector_code)),
         (SELECT p.allocation_policy FROM inventory_material_allocation_policies p
          WHERE p.tenant_id=i.tenant_id AND p.factory_id=i.factory_id AND p.policy_scope='FACTORY'),
         'FIFO') AS allocation_policy
       FROM inventory_items i WHERE i.tenant_id=$1 AND i.factory_id=$2 AND i.id=$3`,
      [tenantId, scopedFactoryId, itemId],
    );
    expect(effectivePolicy.rows[0]?.allocation_policy).toBe('FIFO');

    const reserve = (key: string) => service.createReservation(
      TEST_USER_ID, tenantId, scopedFactoryId, itemId,
      { quantity: 4, location_id: bin.id } as CreateInventoryReservationDto,
      key, null, randomUUID(),
    );
    const competing = await Promise.allSettled([
      reserve('wp02-mat-fifo-competitor-a-' + randomUUID()),
      reserve('wp02-mat-fifo-competitor-b-' + randomUUID()),
    ]);
    expect(competing.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(competing.filter((result) => result.status === 'rejected')).toHaveLength(1);
    const rejected = competing.find((result): result is PromiseRejectedResult => result.status === 'rejected');
    expect(String(rejected?.reason?.message ?? rejected?.reason))
      .toContain('Insufficient eligible FIFO lot/serial stock');

    const reservations = await adminPool.query<{ id: string; quantity: string; status: string; location_id: string }>(
      `SELECT id::text AS id, quantity::text AS quantity, status, location_id::text AS location_id
       FROM inventory_reservations
       WHERE tenant_id=$1 AND factory_id=$2 AND item_id=$3
       ORDER BY created_at, id`,
      [tenantId, scopedFactoryId, itemId],
    );
    expect(reservations.rows).toHaveLength(1);
    expect(reservations.rows[0]).toMatchObject({ quantity: '4.0000', status: 'RESERVED', location_id: bin.id });

    const allocations = await adminPool.query<{
      traceability_unit_id: string; allocation_sequence: number; allocated_quantity: string;
      unit_code: string; expires_at: string; posted_at: string;
    }>(
      `SELECT a.traceability_unit_id::text AS traceability_unit_id, a.allocation_sequence,
              a.allocated_quantity::text AS allocated_quantity, tu.unit_code,
              tu.expires_at::text AS expires_at, gr.posted_at::text AS posted_at
       FROM inventory_reservation_traceability_allocations a
       JOIN traceability_units tu ON tu.id=a.traceability_unit_id
         AND tu.tenant_id=a.tenant_id AND tu.factory_id=a.factory_id
       JOIN goods_receipt_lines gl ON gl.id=tu.goods_receipt_line_id
         AND gl.tenant_id=tu.tenant_id AND gl.factory_id=tu.factory_id
       JOIN goods_receipts gr ON gr.id=gl.goods_receipt_id
         AND gr.tenant_id=gl.tenant_id AND gr.factory_id=gl.factory_id
       WHERE a.tenant_id=$1 AND a.factory_id=$2 AND a.item_id=$3 AND a.reservation_id=$4
       ORDER BY a.allocation_sequence`,
      [tenantId, scopedFactoryId, itemId, reservations.rows[0]!.id],
    );
    expect(allocations.rows).toHaveLength(2);
    expect(allocations.rows.map((row) => row.traceability_unit_id))
      .toEqual([oldestReceived.lotId, newerReceived.lotId]);
    expect(allocations.rows.map((row) => row.allocated_quantity)).toEqual(['3.0000', '1.0000']);
    expect(allocations.rows.map((row) => row.expires_at)).toEqual([laterExpiry, earlierExpiry]);

    const lotBalances = await adminPool.query<{
      traceability_unit_id: string; quantity_on_hand: string; quantity_reserved: string;
    }>(
      `SELECT traceability_unit_id::text AS traceability_unit_id,
              quantity_on_hand::text AS quantity_on_hand, quantity_reserved::text AS quantity_reserved
       FROM inventory_traceability_location_balances
       WHERE tenant_id=$1 AND factory_id=$2 AND item_id=$3 AND location_id=$4
         AND traceability_unit_id=ANY($5::uuid[])
       ORDER BY traceability_unit_id`,
      [tenantId, scopedFactoryId, itemId, bin.id, [oldestReceived.lotId, newerReceived.lotId]],
    );
    expect(lotBalances.rows).toHaveLength(2);
    expect(lotBalances.rows).toEqual(expect.arrayContaining([
      { traceability_unit_id: oldestReceived.lotId, quantity_on_hand: '3.0000', quantity_reserved: '3.0000' },
      { traceability_unit_id: newerReceived.lotId, quantity_on_hand: '3.0000', quantity_reserved: '1.0000' },
    ]));

    const balances = await adminPool.query<{
      stock_on_hand: string; stock_reserved: string; bin_on_hand: string; bin_reserved: string;
    }>(
      `SELECT s.quantity_on_hand::text AS stock_on_hand, s.quantity_reserved::text AS stock_reserved,
              b.quantity_on_hand::text AS bin_on_hand, b.quantity_reserved::text AS bin_reserved
       FROM inventory_stock_balances s
       JOIN inventory_location_balances b ON b.tenant_id=s.tenant_id
         AND b.factory_id=s.factory_id AND b.item_id=s.item_id
       WHERE s.tenant_id=$1 AND s.factory_id=$2 AND s.item_id=$3 AND b.location_id=$4`,
      [tenantId, scopedFactoryId, itemId, bin.id],
    );
    expect(balances.rows[0]).toEqual({
      stock_on_hand: '6.0000', stock_reserved: '4.0000',
      bin_on_hand: '6.0000', bin_reserved: '4.0000',
    });
  }, 30000);


  it.each(['RESERVATION_FIRST', 'MERGE_FIRST', 'CONCURRENT'])(
    'keeps FEFO expiry priority across LOT merge and competing post-merge reservations in %s order',
    async (executionOrder) => {
    const itemId = await createItem('6.0000');
    const token = randomUUID().slice(0, 8).toUpperCase();
    const defaultResult = await adminPool.query<{ id: string }>(
      "SELECT id::text AS id FROM inventory_locations " +
      "WHERE tenant_id=$1 AND factory_id=$2 AND is_default=TRUE AND status='ACTIVE'",
      [tenantId, factoryId],
    );
    const defaultLocationId = defaultResult.rows[0]?.id;
    if (!defaultLocationId) throw new Error('Factory UNASSIGNED location missing');

    const warehouse = await locationService.createLocation(
      TEST_USER_ID, tenantId, factoryId,
      { location_code: 'WMS-FEFO-MERGE-RACE-WH-' + token, name: 'FEFO merge reservation race warehouse', location_type: 'WAREHOUSE' } as never,
      null, randomUUID(),
    );
    const bin = await locationService.createLocation(
      TEST_USER_ID, tenantId, factoryId,
      { location_code: 'WMS-FEFO-MERGE-RACE-BIN-' + token, name: 'FEFO merge reservation race picking BIN', location_type: 'BIN', parent_location_id: warehouse.id } as never,
      null, randomUUID(),
    );
    locationIds.push(warehouse.id, bin.id);

    const policy = await adminPool.query<{ id: string }>(
      "INSERT INTO inventory_material_allocation_policies (" +
      "tenant_id, factory_id, policy_scope, inventory_item_id, allocation_policy, " +
      "require_traceability, created_by_user_id, updated_by_user_id" +
      ") VALUES ($1,$2,'MATERIAL',$3,'FEFO',TRUE,$4,$4) RETURNING id::text AS id",
      [tenantId, factoryId, itemId, TEST_USER_ID],
    );
    if (policy.rows[0]?.id) policyIds.push(policy.rows[0].id);

    const dateResult = await adminPool.query<{ current_date: string }>(
      "SELECT to_char(CURRENT_DATE, 'YYYY-MM-DD') AS current_date",
    );
    const currentDate = dateResult.rows[0]?.current_date;
    if (!currentDate || !/^\d{4}-\d{2}-\d{2}$/.test(currentDate)) {
      throw new Error('PostgreSQL CURRENT_DATE is unavailable for FEFO merge race fixtures');
    }
    const expiryBase = new Date(currentDate + 'T00:00:00.000Z');
    const earliestDate = new Date(expiryBase);
    earliestDate.setUTCDate(earliestDate.getUTCDate() + 30);
    const laterDate = new Date(expiryBase);
    laterDate.setUTCDate(laterDate.getUTCDate() + 90);
    const earliestExpiry = earliestDate.toISOString().slice(0, 10);
    const laterExpiry = laterDate.toISOString().slice(0, 10);

    const createLot = async (label: string, expiresAt: string): Promise<string> => {
      const code = 'LOT-FEFO-MERGE-RACE-' + label + '-' + token;
      const unit = await traceabilityService.createUnit(
        TEST_USER_ID, tenantId, factoryId,
        {
          unit_type: 'LOT',
          product_role: 'MATERIAL',
          unit_code: code,
          barcode_value: 'BAR-' + code,
          inventory_item_id: itemId,
          quantity: 3,
          unit: 'PCS',
          expires_at: expiresAt,
          attributes: {},
        } as never,
        'wms-fefo-merge-race-lot-' + label + '-' + token,
        randomUUID(),
        randomUUID(),
      );
      if (!unit.id) throw new Error('FEFO merge race LOT fixture was not created');
      return unit.id;
    };

    const earliestSourceId = await createLot('EARLIEST-SOURCE', earliestExpiry);
    await adminPool.query('SELECT pg_sleep(0.05)');
    const laterLotId = await createLot('LATER-COMPETITOR', laterExpiry);

    await locationService.transferStock(
      TEST_USER_ID, tenantId, factoryId, itemId,
      {
        movement_purpose: 'PUT_AWAY',
        source_location_id: defaultLocationId,
        destination_location_id: bin.id,
        traceability_unit_id: earliestSourceId,
        quantity: 3,
      } as never,
      'wms-fefo-merge-race-putaway-earliest-' + token, null, randomUUID(),
    );
    await locationService.transferStock(
      TEST_USER_ID, tenantId, factoryId, itemId,
      {
        movement_purpose: 'PUT_AWAY',
        source_location_id: defaultLocationId,
        destination_location_id: bin.id,
        traceability_unit_id: laterLotId,
        quantity: 3,
      } as never,
      'wms-fefo-merge-race-putaway-later-' + token, null, randomUUID(),
    );

    // Split the earliest-expiry source first. Both children inherit identical
    // expiry, condition and effective receipt metadata, making them valid MERGE inputs.
    const split = await traceabilityService.splitLot(
      TEST_USER_ID, tenantId, factoryId, earliestSourceId,
      {
        reason: 'Prepare equal-expiry earliest-received LOT children for concurrent FEFO merge and reservation',
        outputs: [
          {
            unit_type: 'LOT',
            unit_code: 'LOT-FEFO-MERGE-RACE-CHILD-A-' + token,
            quantity: 1.5,
            locations: [{ location_id: bin.id, quantity: 1.5 }],
          },
          {
            unit_type: 'LOT',
            unit_code: 'LOT-FEFO-MERGE-RACE-CHILD-B-' + token,
            quantity: 1.5,
            locations: [{ location_id: bin.id, quantity: 1.5 }],
          },
        ],
      } as never,
      'wms-fefo-merge-race-split-' + token,
      randomUUID(),
      randomUUID(),
    );
    expect(split.targets).toHaveLength(2);
    const childIds = split.targets.map((target) => target.id);

    const childMetadata = await adminPool.query<{
      id: string;
      expires_at: string;
      effective_received_at: string;
    }>(
      "SELECT tu.id::text AS id, tu.expires_at::text AS expires_at, " +
      "COALESCE(gr.posted_at, gr.received_at, tu.allocation_received_at_override, tu.created_at)::text AS effective_received_at " +
      "FROM traceability_units tu " +
      "LEFT JOIN goods_receipts gr ON gr.id=tu.goods_receipt_id " +
      "AND gr.tenant_id=tu.tenant_id AND gr.factory_id=tu.factory_id " +
      "WHERE tu.tenant_id=$1 AND tu.factory_id=$2 AND tu.id=ANY($3::uuid[]) " +
      "ORDER BY lower(tu.unit_code), tu.id",
      [tenantId, factoryId, childIds],
    );
    expect(childMetadata.rows).toHaveLength(2);
    expect(childMetadata.rows.map((row) => row.expires_at)).toEqual([earliestExpiry, earliestExpiry]);
    expect(childMetadata.rows[0]?.effective_received_at).toBe(childMetadata.rows[1]?.effective_received_at);

    // MERGE and reservation use the same inventory-item lock. Exercise both
    // deterministic lock orders as well as the true concurrent race.
    const runMerge = () => traceabilityService.mergeLots(
      TEST_USER_ID, tenantId, factoryId,
      {
        source_unit_ids: childIds,
        target_unit_code: 'LOT-FEFO-MERGE-RACE-MERGED-' + token,
        reason: 'Race FEFO reservation creation against merge of the earliest-expiry eligible LOT identities',
      } as never,
      'wms-fefo-merge-race-merge-' + token,
      randomUUID(),
      randomUUID(),
    );
    const runReservation = () => service.createReservation(
      TEST_USER_ID, tenantId, factoryId, itemId,
      { quantity: 4, location_id: bin.id } as CreateInventoryReservationDto,
      'wms-fefo-merge-race-reserve-' + token,
      randomUUID(),
      randomUUID(),
    );

    const outcome = executionOrder === 'RESERVATION_FIRST'
      ? await (async () => {
          const reservationResult = await runReservation();
          const mergeResult = await runMerge();
          return { mergeResult, reservationResult };
        })()
      : executionOrder === 'MERGE_FIRST'
        ? await (async () => {
            const mergeResult = await runMerge();
            const reservationResult = await runReservation();
            return { mergeResult, reservationResult };
          })()
        : await (async () => {
            const [mergeSettled, reservationSettled] = await Promise.allSettled([
              runMerge(),
              runReservation(),
            ]);
            if (mergeSettled.status !== 'fulfilled') throw mergeSettled.reason;
            if (reservationSettled.status !== 'fulfilled') throw reservationSettled.reason;
            return { mergeResult: mergeSettled.value, reservationResult: reservationSettled.value };
          })();

    const { mergeResult, reservationResult } = outcome;
    expect(reservationResult.status).toBe('RESERVED');
    expect(mergeResult.targets).toHaveLength(1);
    const mergedId = mergeResult.targets[0]!.id;

    const activeAllocations = await adminPool.query<{
      traceability_unit_id: string;
      unit_code: string;
      expires_at: string;
      allocation_sequence: number;
      allocated_quantity: string;
      remaining_quantity: string;
    }>(
      "SELECT a.traceability_unit_id::text AS traceability_unit_id, tu.unit_code, " +
      "tu.expires_at::text AS expires_at, a.allocation_sequence::int AS allocation_sequence, " +
      "a.allocated_quantity::numeric(18,4)::text AS allocated_quantity, " +
      "(a.allocated_quantity-a.consumed_quantity-a.released_quantity-a.remapped_quantity)::numeric(18,4)::text AS remaining_quantity " +
      "FROM inventory_reservation_traceability_allocations a " +
      "JOIN traceability_units tu ON tu.id=a.traceability_unit_id " +
      "AND tu.tenant_id=a.tenant_id AND tu.factory_id=a.factory_id " +
      "WHERE a.tenant_id=$1 AND a.factory_id=$2 AND a.item_id=$3 AND a.reservation_id=$4 " +
      "AND a.allocated_quantity>a.consumed_quantity+a.released_quantity+a.remapped_quantity " +
      "ORDER BY a.allocation_sequence",
      [tenantId, factoryId, itemId, reservationResult.id],
    );
    expect(activeAllocations.rows.length).toBeGreaterThanOrEqual(2);
    expect(activeAllocations.rows[activeAllocations.rows.length - 1]?.traceability_unit_id).toBe(laterLotId);
    expect(activeAllocations.rows.slice(0, -1).every((row) => row.traceability_unit_id === mergedId)).toBe(true);
    expect(activeAllocations.rows.map((row) => row.allocation_sequence))
      .toEqual(activeAllocations.rows.map((_row, index) => index + 1));
    expect(activeAllocations.rows.slice(0, -1).reduce((sum, row) => sum + Number(row.allocated_quantity), 0))
      .toBe(3);
    expect(activeAllocations.rows.slice(0, -1).every((row) => row.expires_at === earliestExpiry)).toBe(true);
    expect(activeAllocations.rows[activeAllocations.rows.length - 1]).toMatchObject({
      allocated_quantity: '1.0000',
      remaining_quantity: '1.0000',
      expires_at: laterExpiry,
    });

    const remapEvidence = await adminPool.query<{
      source_unit_id: string;
      target_unit_id: string;
      source_allocation_sequence: number;
      target_allocation_sequence: number;
      quantity: string;
    }>(
      "SELECT source_unit_id::text AS source_unit_id, target_unit_id::text AS target_unit_id, " +
      "source_allocation_sequence::int AS source_allocation_sequence, " +
      "target_allocation_sequence::int AS target_allocation_sequence, quantity::numeric(18,4)::text AS quantity " +
      "FROM inventory_reservation_traceability_allocation_remaps " +
      "WHERE tenant_id=$1 AND factory_id=$2 AND reservation_id=$3 " +
      "ORDER BY target_allocation_sequence",
      [tenantId, factoryId, reservationResult.id],
    );
    if (executionOrder === 'CONCURRENT') {
      expect([0, 2]).toContain(remapEvidence.rows.length);
    } else {
      expect(remapEvidence.rows).toHaveLength(executionOrder === 'RESERVATION_FIRST' ? 2 : 0);
    }
    if (remapEvidence.rows.length === 2) {
      expect(remapEvidence.rows).toEqual([
        {
          source_unit_id: childIds[0],
          target_unit_id: mergedId,
          source_allocation_sequence: 1,
          target_allocation_sequence: 1,
          quantity: '1.5000',
        },
        {
          source_unit_id: childIds[1],
          target_unit_id: mergedId,
          source_allocation_sequence: 2,
          target_allocation_sequence: 2,
          quantity: '1.5000',
        },
      ]);
    }

    const mergeEvidence = await adminPool.query<{
      operation_type: string;
      total_quantity: string;
      source_unit_id: string;
      target_unit_id: string;
      quantity: string;
    }>(
      "SELECT h.operation_type, h.total_quantity::numeric(18,4)::text AS total_quantity, " +
      "l.source_unit_id::text AS source_unit_id, l.target_unit_id::text AS target_unit_id, " +
      "l.quantity::numeric(18,4)::text AS quantity " +
      "FROM inventory_traceability_transformations h " +
      "JOIN inventory_traceability_transformation_lines l ON l.transformation_id=h.id " +
      "AND l.tenant_id=h.tenant_id AND l.factory_id=h.factory_id " +
      "WHERE h.id=$1 AND h.tenant_id=$2 AND h.factory_id=$3 " +
      "ORDER BY l.source_unit_id",
      [mergeResult.transformation_id, tenantId, factoryId],
    );
    expect(mergeEvidence.rows).toHaveLength(2);
    expect(mergeEvidence.rows.every((row) => row.operation_type === 'MERGE' && row.total_quantity === '3.0000')).toBe(true);
    expect(mergeEvidence.rows.map((row) => row.source_unit_id).sort()).toEqual([...childIds].sort());
    expect(mergeEvidence.rows.every((row) => row.target_unit_id === mergedId && row.quantity === '1.5000')).toBe(true);

    const identityState = await adminPool.query<{
      id: string;
      status: string;
      expires_at: string;
      effective_received_at: string;
    }>(
      "SELECT tu.id::text AS id, tu.status, tu.expires_at::text AS expires_at, " +
      "COALESCE(gr.posted_at, gr.received_at, tu.allocation_received_at_override, tu.created_at)::text AS effective_received_at " +
      "FROM traceability_units tu " +
      "LEFT JOIN goods_receipts gr ON gr.id=tu.goods_receipt_id " +
      "AND gr.tenant_id=tu.tenant_id AND gr.factory_id=tu.factory_id " +
      "WHERE tu.tenant_id=$1 AND tu.factory_id=$2 AND tu.id=ANY($3::uuid[])",
      [tenantId, factoryId, [earliestSourceId, ...childIds, mergedId, laterLotId]],
    );
    const byId = new Map(identityState.rows.map((row) => [row.id, row]));
    expect(byId.get(earliestSourceId)?.status).toBe('DISPOSED');
    expect(childIds.every((id) => byId.get(id)?.status === 'DISPOSED')).toBe(true);
    expect(byId.get(mergedId)?.status).toBe('ACTIVE');
    expect(byId.get(mergedId)?.expires_at).toBe(earliestExpiry);
    expect(byId.get(laterLotId)?.status).toBe('ACTIVE');
    expect(new Date(byId.get(mergedId)!.effective_received_at).getTime())
      .toBeLessThan(new Date(byId.get(laterLotId)!.effective_received_at).getTime());

    const lotBalances = await adminPool.query<{
      traceability_unit_id: string;
      quantity_on_hand: string;
      quantity_reserved: string;
    }>(
      "SELECT traceability_unit_id::text AS traceability_unit_id, " +
      "quantity_on_hand::numeric(18,4)::text AS quantity_on_hand, " +
      "quantity_reserved::numeric(18,4)::text AS quantity_reserved " +
      "FROM inventory_traceability_location_balances " +
      "WHERE tenant_id=$1 AND factory_id=$2 AND item_id=$3 AND location_id=$4 " +
      "AND traceability_unit_id=ANY($5::uuid[]) ORDER BY traceability_unit_id",
      [tenantId, factoryId, itemId, bin.id, [earliestSourceId, ...childIds, mergedId, laterLotId]],
    );
    expect(lotBalances.rows).toHaveLength(5);
    expect(lotBalances.rows).toEqual(expect.arrayContaining([
      { traceability_unit_id: earliestSourceId, quantity_on_hand: '0.0000', quantity_reserved: '0.0000' },
      { traceability_unit_id: childIds[0], quantity_on_hand: '0.0000', quantity_reserved: '0.0000' },
      { traceability_unit_id: childIds[1], quantity_on_hand: '0.0000', quantity_reserved: '0.0000' },
      { traceability_unit_id: mergedId, quantity_on_hand: '3.0000', quantity_reserved: '3.0000' },
      { traceability_unit_id: laterLotId, quantity_on_hand: '3.0000', quantity_reserved: '1.0000' },
    ]));

    const balances = await adminPool.query<{
      stock_on_hand: string;
      stock_reserved: string;
      bin_on_hand: string;
      bin_reserved: string;
      traceability_on_hand: string;
      traceability_reserved: string;
    }>(
      "SELECT s.quantity_on_hand::numeric(18,4)::text AS stock_on_hand, " +
      "s.quantity_reserved::numeric(18,4)::text AS stock_reserved, " +
      "b.quantity_on_hand::numeric(18,4)::text AS bin_on_hand, " +
      "b.quantity_reserved::numeric(18,4)::text AS bin_reserved, " +
      "(SELECT COALESCE(SUM(tlb.quantity_on_hand),0)::numeric(18,4)::text " +
      " FROM inventory_traceability_location_balances tlb " +
      " WHERE tlb.tenant_id=s.tenant_id AND tlb.factory_id=s.factory_id " +
      " AND tlb.item_id=s.item_id AND tlb.location_id=$4) AS traceability_on_hand, " +
      "(SELECT COALESCE(SUM(tlb.quantity_reserved),0)::numeric(18,4)::text " +
      " FROM inventory_traceability_location_balances tlb " +
      " WHERE tlb.tenant_id=s.tenant_id AND tlb.factory_id=s.factory_id " +
      " AND tlb.item_id=s.item_id AND tlb.location_id=$4) AS traceability_reserved " +
      "FROM inventory_stock_balances s " +
      "JOIN inventory_location_balances b ON b.tenant_id=s.tenant_id " +
      "AND b.factory_id=s.factory_id AND b.item_id=s.item_id " +
      "WHERE s.tenant_id=$1 AND s.factory_id=$2 AND s.item_id=$3 AND b.location_id=$4",
      [tenantId, factoryId, itemId, bin.id],
    );
    expect(balances.rows).toEqual([{
      stock_on_hand: '6.0000',
      stock_reserved: '4.0000',
      bin_on_hand: '6.0000',
      bin_reserved: '4.0000',
      traceability_on_hand: '6.0000',
      traceability_reserved: '4.0000',
    }]);

    const orphaned = await adminPool.query<{ count: string }>(
      "SELECT count(*)::text AS count " +
      "FROM inventory_reservation_traceability_allocations a " +
      "JOIN traceability_units tu ON tu.id=a.traceability_unit_id " +
      "AND tu.tenant_id=a.tenant_id AND tu.factory_id=a.factory_id " +
      "WHERE a.tenant_id=$1 AND a.factory_id=$2 AND a.item_id=$3 " +
      "AND a.allocated_quantity>a.consumed_quantity+a.released_quantity+a.remapped_quantity " +
      "AND tu.status<>'ACTIVE'",
      [tenantId, factoryId, itemId],
    );
    expect(orphaned.rows[0]?.count).toBe('0');
    // Once the FEFO-preferred LOT has been merged, two independent demands
    // compete for its 3.0000 units. Their combined 4.0000 demand exceeds that
    // LOT but remains within the 6.0000 eligible item balance, so both must
    // serialize successfully and spill exactly 1.0000 into the later LOT.
    const releasedInitial = await service.transitionReservation(
      TEST_USER_ID, tenantId, factoryId, itemId, reservationResult.id,
      { target_status: 'RELEASED' } as TransitionInventoryReservationDto,
      'wms-fefo-merge-race-release-initial-' + token,
      null,
      null,
    );
    expect(releasedInitial).toMatchObject({
      id: reservationResult.id,
      status: 'RELEASED',
      remaining_quantity: '0.0000',
      replayed: false,
    });

    const demandKeys = [
      'wms-fefo-merged-demand-a-' + token,
      'wms-fefo-merged-demand-b-' + token,
    ];
    const reserveDemand = (key: string) => service.createReservation(
      TEST_USER_ID, tenantId, factoryId, itemId,
      { quantity: 2, location_id: bin.id } as CreateInventoryReservationDto,
      key,
      null,
      null,
    );
    const competingDemands = await Promise.all([
      reserveDemand(demandKeys[0]!),
      reserveDemand(demandKeys[1]!),
    ]);
    expect(competingDemands).toHaveLength(2);
    expect(competingDemands.every((reservation) =>
      reservation.status === 'RESERVED' && reservation.replayed === false,
    )).toBe(true);
    expect(new Set(competingDemands.map((reservation) => reservation.id)).size).toBe(2);

    // Replaying one request with its original idempotency key must return the
    // same reservation without creating another allocation or consuming stock.
    const replayedDemand = await reserveDemand(demandKeys[0]!);
    expect(replayedDemand).toMatchObject({
      id: competingDemands[0]!.id,
      status: 'RESERVED',
      replayed: true,
    });

    const competingRows = await adminPool.query<{
      reservation_id: string;
      status: string;
      quantity: string;
      idempotency_key: string;
      allocation_sequence: number;
      traceability_unit_id: string;
      allocated_quantity: string;
      remaining_quantity: string;
    }>(
      "SELECT r.id::text AS reservation_id, r.status, " +
      "r.quantity::numeric(18,4)::text AS quantity, r.idempotency_key, " +
      "a.allocation_sequence::int AS allocation_sequence, " +
      "a.traceability_unit_id::text AS traceability_unit_id, " +
      "a.allocated_quantity::numeric(18,4)::text AS allocated_quantity, " +
      "(a.allocated_quantity-a.consumed_quantity-a.released_quantity-a.remapped_quantity)::numeric(18,4)::text AS remaining_quantity " +
      "FROM inventory_reservations r " +
      "JOIN inventory_reservation_traceability_allocations a ON a.reservation_id=r.id " +
      "AND a.tenant_id=r.tenant_id AND a.factory_id=r.factory_id " +
      "WHERE r.tenant_id=$1 AND r.factory_id=$2 AND r.item_id=$3 " +
      "AND r.id=ANY($4::uuid[]) ORDER BY r.id, a.allocation_sequence",
      [tenantId, factoryId, itemId, competingDemands.map((reservation) => reservation.id)],
    );
    expect(competingRows.rows).toHaveLength(3);
    expect(competingRows.rows.every((row) =>
      row.status === 'RESERVED' && row.quantity === '2.0000' &&
      row.allocated_quantity === row.remaining_quantity,
    )).toBe(true);
    expect(new Set(competingRows.rows.map((row) => row.idempotency_key)))
      .toEqual(new Set(demandKeys));

    const demandGroups = competingDemands.map((reservation) => ({
      reservationId: reservation.id,
      rows: competingRows.rows.filter((row) => row.reservation_id === reservation.id),
    })).sort((left, right) => left.rows.length - right.rows.length);
    expect(demandGroups.map((group) => group.rows.length)).toEqual([1, 2]);
    expect(demandGroups[0]!.rows[0]).toMatchObject({
      allocation_sequence: 1,
      traceability_unit_id: mergedId,
      allocated_quantity: '2.0000',
      remaining_quantity: '2.0000',
    });
    expect(demandGroups[1]!.rows.map((row) => row.allocation_sequence)).toEqual([1, 2]);
    expect(demandGroups[1]!.rows.map((row) => row.traceability_unit_id))
      .toEqual([mergedId, laterLotId]);
    expect(demandGroups[1]!.rows.map((row) => row.allocated_quantity))
      .toEqual(['1.0000', '1.0000']);
    expect(demandGroups[1]!.rows.map((row) => row.remaining_quantity))
      .toEqual(['1.0000', '1.0000']);

    const persistedDemandCount = await adminPool.query<{ reservation_count: string; allocation_count: string }>(
      "SELECT count(DISTINCT r.id)::text AS reservation_count, count(a.id)::text AS allocation_count " +
      "FROM inventory_reservations r " +
      "JOIN inventory_reservation_traceability_allocations a ON a.reservation_id=r.id " +
      "AND a.tenant_id=r.tenant_id AND a.factory_id=r.factory_id " +
      "WHERE r.tenant_id=$1 AND r.factory_id=$2 AND r.item_id=$3 " +
      "AND r.idempotency_key=ANY($4::text[])",
      [tenantId, factoryId, itemId, demandKeys],
    );
    expect(persistedDemandCount.rows[0]).toEqual({
      reservation_count: '2',
      allocation_count: '3',
    });

    const postDemandLotBalances = await adminPool.query<{
      traceability_unit_id: string;
      quantity_on_hand: string;
      quantity_reserved: string;
    }>(
      "SELECT traceability_unit_id::text AS traceability_unit_id, " +
      "quantity_on_hand::numeric(18,4)::text AS quantity_on_hand, " +
      "quantity_reserved::numeric(18,4)::text AS quantity_reserved " +
      "FROM inventory_traceability_location_balances " +
      "WHERE tenant_id=$1 AND factory_id=$2 AND item_id=$3 AND location_id=$4 " +
      "AND traceability_unit_id=ANY($5::uuid[]) ORDER BY traceability_unit_id",
      [tenantId, factoryId, itemId, bin.id, [mergedId, laterLotId]],
    );
    expect(postDemandLotBalances.rows).toEqual(expect.arrayContaining([
      { traceability_unit_id: mergedId, quantity_on_hand: '3.0000', quantity_reserved: '3.0000' },
      { traceability_unit_id: laterLotId, quantity_on_hand: '3.0000', quantity_reserved: '1.0000' },
    ]));

    const postDemandBalances = await adminPool.query<{
      stock_on_hand: string;
      stock_reserved: string;
      bin_on_hand: string;
      bin_reserved: string;
      traceability_on_hand: string;
      traceability_reserved: string;
    }>(
      "SELECT s.quantity_on_hand::numeric(18,4)::text AS stock_on_hand, " +
      "s.quantity_reserved::numeric(18,4)::text AS stock_reserved, " +
      "b.quantity_on_hand::numeric(18,4)::text AS bin_on_hand, " +
      "b.quantity_reserved::numeric(18,4)::text AS bin_reserved, " +
      "(SELECT COALESCE(SUM(tlb.quantity_on_hand),0)::numeric(18,4)::text " +
      " FROM inventory_traceability_location_balances tlb " +
      " WHERE tlb.tenant_id=s.tenant_id AND tlb.factory_id=s.factory_id " +
      " AND tlb.item_id=s.item_id AND tlb.location_id=$4) AS traceability_on_hand, " +
      "(SELECT COALESCE(SUM(tlb.quantity_reserved),0)::numeric(18,4)::text " +
      " FROM inventory_traceability_location_balances tlb " +
      " WHERE tlb.tenant_id=s.tenant_id AND tlb.factory_id=s.factory_id " +
      " AND tlb.item_id=s.item_id AND tlb.location_id=$4) AS traceability_reserved " +
      "FROM inventory_stock_balances s " +
      "JOIN inventory_location_balances b ON b.tenant_id=s.tenant_id " +
      "AND b.factory_id=s.factory_id AND b.item_id=s.item_id " +
      "WHERE s.tenant_id=$1 AND s.factory_id=$2 AND s.item_id=$3 AND b.location_id=$4",
      [tenantId, factoryId, itemId, bin.id],
    );
    expect(postDemandBalances.rows).toEqual([{
      stock_on_hand: '6.0000',
      stock_reserved: '4.0000',
      bin_on_hand: '6.0000',
      bin_reserved: '4.0000',
      traceability_on_hand: '6.0000',
      traceability_reserved: '4.0000',
    }]);

    const postDemandOrphans = await adminPool.query<{ count: string }>(
      "SELECT count(*)::text AS count " +
      "FROM inventory_reservation_traceability_allocations a " +
      "JOIN traceability_units tu ON tu.id=a.traceability_unit_id " +
      "AND tu.tenant_id=a.tenant_id AND tu.factory_id=a.factory_id " +
      "WHERE a.tenant_id=$1 AND a.factory_id=$2 AND a.item_id=$3 " +
      "AND a.allocated_quantity>a.consumed_quantity+a.released_quantity+a.remapped_quantity " +
      "AND tu.status<>'ACTIVE'",
      [tenantId, factoryId, itemId],
    );
    expect(postDemandOrphans.rows[0]?.count).toBe('0');

    const newDemandRemaps = await adminPool.query<{ count: string }>(
      "SELECT count(*)::text AS count " +
      "FROM inventory_reservation_traceability_allocation_remaps " +
      "WHERE tenant_id=$1 AND factory_id=$2 AND reservation_id=ANY($3::uuid[])",
      [tenantId, factoryId, competingDemands.map((reservation) => reservation.id)],
    );
    expect(newDemandRemaps.rows[0]?.count).toBe('0');
  }, 30000);



 
  it('preserves the FEFO FIFO receipt-time tie-break through LOT split and merge', async () => {
    const itemId = await createItem('6.0000');
    const token = randomUUID().slice(0, 8).toUpperCase();
    const defaultResult = await adminPool.query<{ id: string }>(
      "SELECT id::text AS id FROM inventory_locations " +
      "WHERE tenant_id=$1 AND factory_id=$2 AND is_default=TRUE AND status='ACTIVE'",
      [tenantId, factoryId],
    );
    const defaultLocationId = defaultResult.rows[0]?.id;
    if (!defaultLocationId) throw new Error('Factory UNASSIGNED location missing');

    const warehouse = await locationService.createLocation(
      TEST_USER_ID, tenantId, factoryId,
      { location_code: 'WMS-FEFO-MERGE-TIE-WH-' + token, name: 'FEFO merge tie-break warehouse', location_type: 'WAREHOUSE' } as never,
      null, randomUUID(),
    );
    const bin = await locationService.createLocation(
      TEST_USER_ID, tenantId, factoryId,
      { location_code: 'WMS-FEFO-MERGE-TIE-BIN-' + token, name: 'FEFO merge tie-break picking BIN', location_type: 'BIN', parent_location_id: warehouse.id } as never,
      null, randomUUID(),
    );
    locationIds.push(warehouse.id, bin.id);

    const policy = await adminPool.query<{ id: string }>(
      "INSERT INTO inventory_material_allocation_policies (" +
      "tenant_id, factory_id, policy_scope, inventory_item_id, allocation_policy, " +
      "require_traceability, created_by_user_id, updated_by_user_id" +
      ") VALUES ($1,$2,'MATERIAL',$3,'FEFO',TRUE,$4,$4) RETURNING id::text AS id",
      [tenantId, factoryId, itemId, TEST_USER_ID],
    );
    if (policy.rows[0]?.id) policyIds.push(policy.rows[0].id);

    const dateResult = await adminPool.query<{ current_date: string }>(
      "SELECT to_char(CURRENT_DATE, 'YYYY-MM-DD') AS current_date",
    );
    const currentDate = dateResult.rows[0]?.current_date;
    if (!currentDate || !/^\d{4}-\d{2}-\d{2}$/.test(currentDate)) {
      throw new Error('PostgreSQL CURRENT_DATE is unavailable for FEFO merge tie-break fixtures');
    }
    const expiryDate = new Date(currentDate + 'T00:00:00.000Z');
    expiryDate.setUTCDate(expiryDate.getUTCDate() + 60);
    const sharedExpiry = expiryDate.toISOString().slice(0, 10);

    const createLot = async (label: string): Promise<string> => {
      const code = 'LOT-FEFO-MERGE-TIE-' + label + '-' + token;
      const unit = await traceabilityService.createUnit(
        TEST_USER_ID, tenantId, factoryId,
        {
          unit_type: 'LOT',
          product_role: 'MATERIAL',
          unit_code: code,
          barcode_value: 'BAR-' + code,
          inventory_item_id: itemId,
          quantity: 3,
          unit: 'PCS',
          expires_at: sharedExpiry,
          attributes: {},
        } as never,
        'wms-fefo-merge-tie-lot-' + label + '-' + token,
        randomUUID(),
        randomUUID(),
      );
      if (!unit.id) throw new Error('FEFO merge tie-break LOT fixture was not created');
      return unit.id;
    };

    const oldestSourceId = await createLot('OLDEST-SOURCE');
    await adminPool.query('SELECT pg_sleep(0.05)');
    const newerCompetitorId = await createLot('NEWER-COMPETITOR');

    const sourceChronology = await adminPool.query<{
      id: string;
      expires_at: string;
      effective_received_at: string;
    }>(
      "SELECT tu.id::text AS id, tu.expires_at::text AS expires_at, " +
      "COALESCE(gr.posted_at, gr.received_at, tu.allocation_received_at_override, tu.created_at)::text AS effective_received_at " +
      "FROM traceability_units tu " +
      "LEFT JOIN goods_receipts gr ON gr.id=tu.goods_receipt_id " +
      "AND gr.tenant_id=tu.tenant_id AND gr.factory_id=tu.factory_id " +
      "WHERE tu.tenant_id=$1 AND tu.factory_id=$2 AND tu.id=ANY($3::uuid[]) " +
      "ORDER BY COALESCE(gr.posted_at, gr.received_at, tu.allocation_received_at_override, tu.created_at), lower(tu.unit_code), tu.id",
      [tenantId, factoryId, [oldestSourceId, newerCompetitorId]],
    );
    expect(sourceChronology.rows.map((row) => row.id)).toEqual([oldestSourceId, newerCompetitorId]);
    expect(sourceChronology.rows.map((row) => row.expires_at)).toEqual([sharedExpiry, sharedExpiry]);
    expect(new Date(sourceChronology.rows[0]!.effective_received_at).getTime())
      .toBeLessThan(new Date(sourceChronology.rows[1]!.effective_received_at).getTime());

    await locationService.transferStock(
      TEST_USER_ID, tenantId, factoryId, itemId,
      {
        movement_purpose: 'PUT_AWAY',
        source_location_id: defaultLocationId,
        destination_location_id: bin.id,
        traceability_unit_id: oldestSourceId,
        quantity: 3,
      } as never,
      'wms-fefo-merge-tie-putaway-oldest-' + token,
      null,
      randomUUID(),
    );
    await locationService.transferStock(
      TEST_USER_ID, tenantId, factoryId, itemId,
      {
        movement_purpose: 'PUT_AWAY',
        source_location_id: defaultLocationId,
        destination_location_id: bin.id,
        traceability_unit_id: newerCompetitorId,
        quantity: 3,
      } as never,
      'wms-fefo-merge-tie-putaway-newer-' + token,
      null,
      randomUUID(),
    );

    const split = await traceabilityService.splitLot(
      TEST_USER_ID, tenantId, factoryId, oldestSourceId,
      {
        reason: 'Prepare the oldest equal-expiry LOT for a receipt-chronology-preserving merge',
        outputs: [
          {
            unit_type: 'LOT',
            unit_code: 'LOT-FEFO-MERGE-TIE-CHILD-A-' + token,
            quantity: 1.5,
            locations: [{ location_id: bin.id, quantity: 1.5 }],
          },
          {
            unit_type: 'LOT',
            unit_code: 'LOT-FEFO-MERGE-TIE-CHILD-B-' + token,
            quantity: 1.5,
            locations: [{ location_id: bin.id, quantity: 1.5 }],
          },
        ],
      } as never,
      'wms-fefo-merge-tie-split-' + token,
      randomUUID(),
      randomUUID(),
    );
    expect(split.targets).toHaveLength(2);
    const childIds = split.targets.map((target) => target.id);

    const merge = await traceabilityService.mergeLots(
      TEST_USER_ID, tenantId, factoryId,
      {
        source_unit_ids: childIds,
        target_unit_code: 'LOT-FEFO-MERGE-TIE-MERGED-' + token,
        reason: 'Verify FEFO FIFO tie-break chronology survives a stock-conserving LOT merge',
      } as never,
      'wms-fefo-merge-tie-merge-' + token,
      randomUUID(),
      randomUUID(),
    );
    expect(merge.targets).toHaveLength(1);
    const mergedId = merge.targets[0]!.id;

    const transformedChronology = await adminPool.query<{
      id: string;
      status: string;
      expires_at: string;
      effective_received_at: string;
    }>(
      "SELECT tu.id::text AS id, tu.status, tu.expires_at::text AS expires_at, " +
      "COALESCE(gr.posted_at, gr.received_at, tu.allocation_received_at_override, tu.created_at)::text AS effective_received_at " +
      "FROM traceability_units tu " +
      "LEFT JOIN goods_receipts gr ON gr.id=tu.goods_receipt_id " +
      "AND gr.tenant_id=tu.tenant_id AND gr.factory_id=tu.factory_id " +
      "WHERE tu.tenant_id=$1 AND tu.factory_id=$2 AND tu.id=ANY($3::uuid[])",
      [tenantId, factoryId, [oldestSourceId, ...childIds, mergedId, newerCompetitorId]],
    );
    const chronologyById = new Map(transformedChronology.rows.map((row) => [row.id, row]));
    expect(chronologyById.get(oldestSourceId)?.status).toBe('DISPOSED');
    expect(childIds.every((id) => chronologyById.get(id)?.status === 'DISPOSED')).toBe(true);
    expect(chronologyById.get(mergedId)?.status).toBe('ACTIVE');
    expect(chronologyById.get(mergedId)?.expires_at).toBe(sharedExpiry);
    expect(chronologyById.get(newerCompetitorId)?.status).toBe('ACTIVE');
    expect(new Date(chronologyById.get(mergedId)!.effective_received_at).getTime())
      .toBe(new Date(sourceChronology.rows[0]!.effective_received_at).getTime());
    expect(new Date(chronologyById.get(mergedId)!.effective_received_at).getTime())
      .toBeLessThan(new Date(chronologyById.get(newerCompetitorId)!.effective_received_at).getTime());

    const reservation = await service.createReservation(
      TEST_USER_ID, tenantId, factoryId, itemId,
      { quantity: 4, location_id: bin.id } as CreateInventoryReservationDto,
      'wms-fefo-merge-tie-reserve-' + token,
      null,
      randomUUID(),
    );
    expect(reservation).toMatchObject({ status: 'RESERVED', replayed: false });

    const allocations = await adminPool.query<{
      traceability_unit_id: string;
      allocation_sequence: number;
      allocated_quantity: string;
      expires_at: string;
    }>(
      "SELECT a.traceability_unit_id::text AS traceability_unit_id, " +
      "a.allocation_sequence::int AS allocation_sequence, " +
      "a.allocated_quantity::numeric(18,4)::text AS allocated_quantity, " +
      "tu.expires_at::text AS expires_at " +
      "FROM inventory_reservation_traceability_allocations a " +
      "JOIN traceability_units tu ON tu.id=a.traceability_unit_id " +
      "AND tu.tenant_id=a.tenant_id AND tu.factory_id=a.factory_id " +
      "WHERE a.tenant_id=$1 AND a.factory_id=$2 AND a.item_id=$3 AND a.reservation_id=$4 " +
      "AND a.allocated_quantity>a.consumed_quantity+a.released_quantity+a.remapped_quantity " +
      "ORDER BY a.allocation_sequence",
      [tenantId, factoryId, itemId, reservation.id],
    );
    expect(allocations.rows).toEqual([
      {
        traceability_unit_id: mergedId,
        allocation_sequence: 1,
        allocated_quantity: '3.0000',
        expires_at: sharedExpiry,
      },
      {
        traceability_unit_id: newerCompetitorId,
        allocation_sequence: 2,
        allocated_quantity: '1.0000',
        expires_at: sharedExpiry,
      },
    ]);

    const reservationRemaps = await adminPool.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM inventory_reservation_traceability_allocation_remaps " +
      "WHERE tenant_id=$1 AND factory_id=$2 AND reservation_id=$3",
      [tenantId, factoryId, reservation.id],
    );
    expect(reservationRemaps.rows[0]?.count).toBe('0');

    const lotBalances = await adminPool.query<{
      traceability_unit_id: string;
      quantity_on_hand: string;
      quantity_reserved: string;
    }>(
      "SELECT traceability_unit_id::text AS traceability_unit_id, " +
      "quantity_on_hand::numeric(18,4)::text AS quantity_on_hand, " +
      "quantity_reserved::numeric(18,4)::text AS quantity_reserved " +
      "FROM inventory_traceability_location_balances " +
      "WHERE tenant_id=$1 AND factory_id=$2 AND item_id=$3 AND location_id=$4 " +
      "AND traceability_unit_id=ANY($5::uuid[]) ORDER BY traceability_unit_id",
      [tenantId, factoryId, itemId, bin.id, [oldestSourceId, ...childIds, mergedId, newerCompetitorId]],
    );
    expect(lotBalances.rows).toHaveLength(5);
    expect(lotBalances.rows).toEqual(expect.arrayContaining([
      { traceability_unit_id: oldestSourceId, quantity_on_hand: '0.0000', quantity_reserved: '0.0000' },
      { traceability_unit_id: childIds[0], quantity_on_hand: '0.0000', quantity_reserved: '0.0000' },
      { traceability_unit_id: childIds[1], quantity_on_hand: '0.0000', quantity_reserved: '0.0000' },
      { traceability_unit_id: mergedId, quantity_on_hand: '3.0000', quantity_reserved: '3.0000' },
      { traceability_unit_id: newerCompetitorId, quantity_on_hand: '3.0000', quantity_reserved: '1.0000' },
    ]));

    const reconciled = await adminPool.query<{
      stock_on_hand: string;
      stock_reserved: string;
      bin_on_hand: string;
      bin_reserved: string;
      traceability_on_hand: string;
      traceability_reserved: string;
    }>(
      "SELECT s.quantity_on_hand::numeric(18,4)::text AS stock_on_hand, " +
      "s.quantity_reserved::numeric(18,4)::text AS stock_reserved, " +
      "b.quantity_on_hand::numeric(18,4)::text AS bin_on_hand, " +
      "b.quantity_reserved::numeric(18,4)::text AS bin_reserved, " +
      "(SELECT COALESCE(SUM(tlb.quantity_on_hand),0)::numeric(18,4)::text " +
      " FROM inventory_traceability_location_balances tlb " +
      " WHERE tlb.tenant_id=s.tenant_id AND tlb.factory_id=s.factory_id " +
      " AND tlb.item_id=s.item_id AND tlb.location_id=$4) AS traceability_on_hand, " +
      "(SELECT COALESCE(SUM(tlb.quantity_reserved),0)::numeric(18,4)::text " +
      " FROM inventory_traceability_location_balances tlb " +
      " WHERE tlb.tenant_id=s.tenant_id AND tlb.factory_id=s.factory_id " +
      " AND tlb.item_id=s.item_id AND tlb.location_id=$4) AS traceability_reserved " +
      "FROM inventory_stock_balances s " +
      "JOIN inventory_location_balances b ON b.tenant_id=s.tenant_id " +
      "AND b.factory_id=s.factory_id AND b.item_id=s.item_id " +
      "WHERE s.tenant_id=$1 AND s.factory_id=$2 AND s.item_id=$3 AND b.location_id=$4",
      [tenantId, factoryId, itemId, bin.id],
    );
    expect(reconciled.rows).toEqual([{
      stock_on_hand: '6.0000',
      stock_reserved: '4.0000',
      bin_on_hand: '6.0000',
      bin_reserved: '4.0000',
      traceability_on_hand: '6.0000',
      traceability_reserved: '4.0000',
    }]);

    const disposedAllocationCount = await adminPool.query<{ count: string }>(
      "SELECT count(*)::text AS count " +
      "FROM inventory_reservation_traceability_allocations a " +
      "JOIN traceability_units tu ON tu.id=a.traceability_unit_id " +
      "AND tu.tenant_id=a.tenant_id AND tu.factory_id=a.factory_id " +
      "WHERE a.tenant_id=$1 AND a.factory_id=$2 AND a.item_id=$3 " +
      "AND a.allocated_quantity>a.consumed_quantity+a.released_quantity+a.remapped_quantity " +
      "AND tu.status<>'ACTIVE'",
      [tenantId, factoryId, itemId],
    );
    expect(disposedAllocationCount.rows[0]?.count).toBe('0');
  }, 30000);



  it('keeps a traceability-unit quality hold scoped to that LOT during FEFO reservation', async () => {
    const itemId = await createItem('4.0000');
    const token = randomUUID().slice(0, 8).toUpperCase();
    const defaultResult = await adminPool.query<{ id: string }>(
      "SELECT id::text AS id FROM inventory_locations " +
      "WHERE tenant_id=$1 AND factory_id=$2 AND is_default=TRUE AND status='ACTIVE'",
      [tenantId, factoryId],
    );
    const defaultLocationId = defaultResult.rows[0]?.id;
    if (!defaultLocationId) throw new Error('Factory UNASSIGNED location missing');

    const warehouse = await locationService.createLocation(
      TEST_USER_ID, tenantId, factoryId,
      { location_code: 'WMS-FEFO-QUALITY-SCOPE-WH-' + token, name: 'FEFO quality scope warehouse', location_type: 'WAREHOUSE' } as never,
      null, randomUUID(),
    );
    const heldBin = await locationService.createLocation(
      TEST_USER_ID, tenantId, factoryId,
      { location_code: 'WMS-FEFO-QUALITY-HELD-BIN-' + token, name: 'Quality-held LOT BIN', location_type: 'BIN', parent_location_id: warehouse.id } as never,
      null, randomUUID(),
    );
    const siblingBin = await locationService.createLocation(
      TEST_USER_ID, tenantId, factoryId,
      { location_code: 'WMS-FEFO-QUALITY-SIBLING-BIN-' + token, name: 'Independent sibling LOT BIN', location_type: 'BIN', parent_location_id: warehouse.id } as never,
      null, randomUUID(),
    );
    locationIds.push(warehouse.id, heldBin.id, siblingBin.id);

    const dateResult = await adminPool.query<{ current_date: string }>(
      "SELECT to_char(CURRENT_DATE, 'YYYY-MM-DD') AS current_date",
    );
    const currentDate = dateResult.rows[0]?.current_date;
    if (!currentDate || !/^\d{4}-\d{2}-\d{2}$/.test(currentDate)) {
      throw new Error('PostgreSQL CURRENT_DATE is unavailable for FEFO quality-scope fixtures');
    }
    const expiryAt = (offsetDays: number): string => {
      const date = new Date(currentDate + 'T00:00:00.000Z');
      date.setUTCDate(date.getUTCDate() + offsetDays);
      return date.toISOString().slice(0, 10);
    };
    const createLot = async (label: string, expiresAt: string): Promise<string> => {
      const code = 'LOT-FEFO-QUALITY-' + label + '-' + token;
      const unit = await traceabilityService.createUnit(
        TEST_USER_ID, tenantId, factoryId,
        {
          unit_type: 'LOT',
          product_role: 'MATERIAL',
          unit_code: code,
          barcode_value: 'BAR-' + code,
          inventory_item_id: itemId,
          quantity: 2,
          unit: 'PCS',
          external_reference: 'SUPPLIER-' + code,
          expires_at: expiresAt,
          attributes: {},
        } as never,
        'wms-fefo-quality-lot-' + label + '-' + token,
        randomUUID(),
        randomUUID(),
      );
      if (!unit.id) throw new Error('FEFO quality-scope LOT fixture was not created');
      return unit.id;
    };

    const heldLotId = await createLot('HELD', expiryAt(10));
    const siblingLotId = await createLot('SIBLING', expiryAt(20));
    const policy = await adminPool.query<{ id: string }>(
      "INSERT INTO inventory_material_allocation_policies (" +
      "tenant_id, factory_id, policy_scope, inventory_item_id, allocation_policy, " +
      "require_traceability, created_by_user_id, updated_by_user_id" +
      ") VALUES ($1,$2,'MATERIAL',$3,'FEFO',TRUE,$4,$4) RETURNING id::text AS id",
      [tenantId, factoryId, itemId, TEST_USER_ID],
    );
    if (policy.rows[0]?.id) policyIds.push(policy.rows[0].id);

    await locationService.transferStock(
      TEST_USER_ID, tenantId, factoryId, itemId,
      { movement_purpose: 'PUT_AWAY', source_location_id: defaultLocationId,
        destination_location_id: heldBin.id, traceability_unit_id: heldLotId, quantity: 2 } as never,
      'wms-fefo-quality-putaway-held-' + token, null, randomUUID(),
    );
    await locationService.transferStock(
      TEST_USER_ID, tenantId, factoryId, itemId,
      { movement_purpose: 'PUT_AWAY', source_location_id: defaultLocationId,
        destination_location_id: siblingBin.id, traceability_unit_id: siblingLotId, quantity: 2 } as never,
      'wms-fefo-quality-putaway-sibling-' + token, null, randomUUID(),
    );

    // Create a reservation against the LOT that will be held. Once the hold is
    // active, issuing this exact identity must remain blocked; release it afterward
    // so the sibling-consumption balance assertions stay isolated.
    const beforeHoldHeldReservation = await service.createReservation(
      TEST_USER_ID, tenantId, factoryId, itemId,
      { quantity: 1, location_id: heldBin.id } as CreateInventoryReservationDto,
      'wms-fefo-quality-held-before-hold-' + token,
      null,
      randomUUID(),
    );
    expect(beforeHoldHeldReservation).toMatchObject({ status: 'RESERVED', replayed: false });

    // Reserve the sibling LOT before placing a hold on the earlier-expiry LOT.
    // A later reservation against the sibling must remain eligible after that hold.
    const beforeHoldReservation = await service.createReservation(
      TEST_USER_ID, tenantId, factoryId, itemId,
      { quantity: 1, location_id: siblingBin.id } as CreateInventoryReservationDto,
      'wms-fefo-quality-before-hold-' + token,
      null,
      randomUUID(),
    );
    expect(beforeHoldReservation).toMatchObject({ status: 'RESERVED', replayed: false });
    const beforeHoldAllocation = await adminPool.query<{ traceability_unit_id: string; allocated_quantity: string }>(
      "SELECT traceability_unit_id::text AS traceability_unit_id, allocated_quantity::numeric(18,4)::text AS allocated_quantity " +
      "FROM inventory_reservation_traceability_allocations WHERE tenant_id=$1 AND factory_id=$2 AND reservation_id=$3",
      [tenantId, factoryId, beforeHoldReservation.id],
    );
    expect(beforeHoldAllocation.rows).toEqual([
      { traceability_unit_id: siblingLotId, allocated_quantity: '1.0000' },
    ]);

    const qualityContext = {
      userId: TEST_USER_ID,
      tenantId,
      factoryId,
      requestId: randomUUID(),
      traceId: randomUUID(),
    };
    const inspection = await qualityService.createInspection(
      qualityContext,
      { inspection_type: 'INVENTORY', target_type: 'TRACEABILITY_UNIT', target_id: heldLotId, sample_quantity: 1 } as never,
      'wms-fefo-quality-inspection-' + token,
    );
    const heldInspection = await qualityService.decideInspection(
      qualityContext,
      inspection.id,
      {
        expected_version: Number(inspection.row_version),
        action: 'HOLD',
        reason: 'Hold only this material LOT while its sibling remains eligible',
      } as never,
      'wms-fefo-quality-decision-' + token,
    );
    expect(heldInspection).toMatchObject({ status: 'ON_HOLD', row_version: 2 });

    const persistedHold = await adminPool.query<{
      status: string; inventory_item_id: string; traceability_unit_id: string;
    }>(
      "SELECT status, inventory_item_id::text AS inventory_item_id, traceability_unit_id::text AS traceability_unit_id " +
      "FROM quality_holds WHERE tenant_id=$1 AND factory_id=$2 AND inspection_id=$3",
      [tenantId, factoryId, inspection.id],
    );
    expect(persistedHold.rows).toEqual([{
      status: 'ACTIVE',
      inventory_item_id: itemId,
      traceability_unit_id: heldLotId,
    }]);

    await expect(service.transitionReservation(
      TEST_USER_ID, tenantId, factoryId, itemId, beforeHoldHeldReservation.id,
      { target_status: 'CONSUMED', quantity: 1 } as TransitionInventoryReservationDto,
      'wms-fefo-quality-held-consume-reject-' + token,
      randomUUID(),
      randomUUID(),
    )).rejects.toThrow(/inventory item is on quality hold/i);
    const releasedHeldReservation = await service.transitionReservation(
      TEST_USER_ID, tenantId, factoryId, itemId, beforeHoldHeldReservation.id,
      { target_status: 'RELEASED' } as TransitionInventoryReservationDto,
      'wms-fefo-quality-held-release-' + token,
      randomUUID(),
      randomUUID(),
    );
    expect(releasedHeldReservation).toMatchObject({ status: 'RELEASED' });

    await expect(service.createReservation(
      TEST_USER_ID, tenantId, factoryId, itemId,
      { quantity: 1, location_id: heldBin.id } as CreateInventoryReservationDto,
      'wms-fefo-quality-held-bin-reject-' + token,
      null,
      randomUUID(),
    )).rejects.toThrow(/Insufficient eligible FEFO lot\/serial stock/i);

    const afterHoldReservation = await service.createReservation(
      TEST_USER_ID, tenantId, factoryId, itemId,
      { quantity: 1, location_id: siblingBin.id } as CreateInventoryReservationDto,
      'wms-fefo-quality-after-hold-' + token,
      null,
      randomUUID(),
    );
    expect(afterHoldReservation).toMatchObject({ status: 'RESERVED', replayed: false });

    // A unit-scoped hold on the earlier LOT must not strand reservations on its
    // same-item sibling. Both the pre-hold and post-hold sibling reservations remain
    // consumable; only an item-scoped hold is allowed to block every LOT.
    const beforeHoldConsumption = await service.transitionReservation(
      TEST_USER_ID, tenantId, factoryId, itemId, beforeHoldReservation.id,
      { target_status: 'CONSUMED', quantity: 1 } as TransitionInventoryReservationDto,
      'wms-fefo-quality-before-hold-consume-' + token,
      randomUUID(),
      randomUUID(),
    );
    expect(beforeHoldConsumption).toMatchObject({
      status: 'CONSUMED',
      consumed_quantity_this_request: '1.0000',
    });
    const afterHoldConsumption = await service.transitionReservation(
      TEST_USER_ID, tenantId, factoryId, itemId, afterHoldReservation.id,
      { target_status: 'CONSUMED', quantity: 1 } as TransitionInventoryReservationDto,
      'wms-fefo-quality-after-hold-consume-' + token,
      randomUUID(),
      randomUUID(),
    );
    expect(afterHoldConsumption).toMatchObject({
      status: 'CONSUMED',
      consumed_quantity_this_request: '1.0000',
    });

    const allocations = await adminPool.query<{
      reservation_id: string; traceability_unit_id: string; allocation_sequence: number;
      allocated_quantity: string; consumed_quantity: string;
    }>(
      "SELECT reservation_id::text AS reservation_id, traceability_unit_id::text AS traceability_unit_id, " +
      "allocation_sequence::int AS allocation_sequence, allocated_quantity::numeric(18,4)::text AS allocated_quantity, " +
      "consumed_quantity::numeric(18,4)::text AS consumed_quantity " +
      "FROM inventory_reservation_traceability_allocations " +
      "WHERE tenant_id=$1 AND factory_id=$2 AND item_id=$3 AND reservation_id=ANY($4::uuid[]) " +
      "ORDER BY reservation_id, allocation_sequence",
      [tenantId, factoryId, itemId, [beforeHoldReservation.id, afterHoldReservation.id]],
    );
    expect(allocations.rows).toHaveLength(2);
    expect(allocations.rows.every((row) => row.traceability_unit_id === siblingLotId)).toBe(true);
    expect(allocations.rows.every((row) => row.allocation_sequence === 1 && row.allocated_quantity === '1.0000')).toBe(true);
    expect(allocations.rows.every((row) => row.consumed_quantity === '1.0000')).toBe(true);

    const consumptionAllocations = await adminPool.query<{
      reservation_id: string;
      traceability_unit_id: string;
      allocation_sequence: string;
      quantity: string;
    }>(
      "SELECT c.reservation_id::text AS reservation_id, ca.traceability_unit_id::text AS traceability_unit_id, " +
      "ca.allocation_sequence::text AS allocation_sequence, ca.quantity::numeric(18,4)::text AS quantity " +
      "FROM inventory_reservation_consumption_traceability_allocations ca " +
      "JOIN inventory_reservation_consumptions c ON c.id=ca.consumption_id " +
      "WHERE c.tenant_id=$1 AND c.factory_id=$2 AND c.item_id=$3 AND c.reservation_id=ANY($4::uuid[]) " +
      "ORDER BY c.reservation_id, ca.allocation_sequence",
      [tenantId, factoryId, itemId, [beforeHoldReservation.id, afterHoldReservation.id]],
    );
    expect(consumptionAllocations.rows).toHaveLength(2);
    expect(consumptionAllocations.rows).toEqual(expect.arrayContaining([
      {
        reservation_id: beforeHoldReservation.id,
        traceability_unit_id: siblingLotId,
        allocation_sequence: '1',
        quantity: '1.0000',
      },
      {
        reservation_id: afterHoldReservation.id,
        traceability_unit_id: siblingLotId,
        allocation_sequence: '1',
        quantity: '1.0000',
      },
    ]));

    const lotBalances = await adminPool.query<{
      traceability_unit_id: string; quantity_on_hand: string; quantity_reserved: string;
    }>(
      "SELECT traceability_unit_id::text AS traceability_unit_id, " +
      "SUM(quantity_on_hand)::numeric(18,4)::text AS quantity_on_hand, " +
      "SUM(quantity_reserved)::numeric(18,4)::text AS quantity_reserved " +
      "FROM inventory_traceability_location_balances " +
      "WHERE tenant_id=$1 AND factory_id=$2 AND item_id=$3 AND traceability_unit_id=ANY($4::uuid[]) " +
      "GROUP BY traceability_unit_id ORDER BY traceability_unit_id",
      [tenantId, factoryId, itemId, [heldLotId, siblingLotId]],
    );
    expect(lotBalances.rows).toHaveLength(2);
    expect(lotBalances.rows).toEqual(expect.arrayContaining([
      { traceability_unit_id: heldLotId, quantity_on_hand: '2.0000', quantity_reserved: '0.0000' },
      { traceability_unit_id: siblingLotId, quantity_on_hand: '0.0000', quantity_reserved: '0.0000' },
    ]));

    const binBalances = await adminPool.query<{
      location_id: string; quantity_on_hand: string; quantity_reserved: string;
    }>(
      "SELECT location_id::text AS location_id, " +
      "quantity_on_hand::numeric(18,4)::text AS quantity_on_hand, " +
      "quantity_reserved::numeric(18,4)::text AS quantity_reserved " +
      "FROM inventory_location_balances WHERE tenant_id=$1 AND factory_id=$2 " +
      "AND item_id=$3 AND location_id=ANY($4::uuid[]) ORDER BY location_id",
      [tenantId, factoryId, itemId, [heldBin.id, siblingBin.id]],
    );
    expect(binBalances.rows).toHaveLength(2);
    expect(binBalances.rows).toEqual(expect.arrayContaining([
      { location_id: heldBin.id, quantity_on_hand: '2.0000', quantity_reserved: '0.0000' },
      { location_id: siblingBin.id, quantity_on_hand: '0.0000', quantity_reserved: '0.0000' },
    ]));

    const aggregate = await adminPool.query<{ quantity_on_hand: string; quantity_reserved: string }>(
      "SELECT quantity_on_hand::numeric(18,4)::text AS quantity_on_hand, " +
      "quantity_reserved::numeric(18,4)::text AS quantity_reserved " +
      "FROM inventory_stock_balances WHERE tenant_id=$1 AND factory_id=$2 AND item_id=$3",
      [tenantId, factoryId, itemId],
    );
    expect(aggregate.rows[0]).toEqual({ quantity_on_hand: '2.0000', quantity_reserved: '0.0000' });

    const heldLotAllocationCount = await adminPool.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM inventory_reservation_traceability_allocations " +
      "WHERE tenant_id=$1 AND factory_id=$2 AND item_id=$3 AND traceability_unit_id=$4 " +
      "AND allocated_quantity > consumed_quantity + released_quantity + remapped_quantity",
      [tenantId, factoryId, itemId, heldLotId],
    );
    expect(heldLotAllocationCount.rows[0]?.count).toBe('0');
  }, 30000);



  it('allocates FEFO only from eligible active picking BINs and active parents', async () => {
    const token = randomUUID().slice(0, 8);
    const itemId = await createItem('10.0000');
    const defaultResult = await adminPool.query<{ id: string }>(
      "SELECT id::text AS id FROM inventory_locations " +
      "WHERE tenant_id=$1 AND factory_id=$2 AND is_default=TRUE AND status='ACTIVE'",
      [tenantId, factoryId],
    );
    const defaultLocationId = defaultResult.rows[0]?.id;
    if (!defaultLocationId) throw new Error('Factory UNASSIGNED location missing');

    const activeWarehouse = await locationService.createLocation(
      TEST_USER_ID, tenantId, factoryId,
      { location_code: 'WMS-FEFO-ELIG-WH-' + token, name: 'FEFO eligible warehouse', location_type: 'WAREHOUSE' } as never,
      null, randomUUID(),
    );
    const nonPickingWarehouseBin = await locationService.createLocation(
      TEST_USER_ID, tenantId, factoryId,
      { location_code: 'WMS-FEFO-ELIG-NOPICK-' + token, name: 'Non-picking FEFO BIN', location_type: 'BIN', parent_location_id: activeWarehouse.id, picking_enabled: false } as never,
      null, randomUUID(),
    );
    const disabledBin = await locationService.createLocation(
      TEST_USER_ID, tenantId, factoryId,
      { location_code: 'WMS-FEFO-ELIG-DISABLED-' + token, name: 'Disabled FEFO BIN', location_type: 'BIN', parent_location_id: activeWarehouse.id } as never,
      null, randomUUID(),
    );
    const validBin = await locationService.createLocation(
      TEST_USER_ID, tenantId, factoryId,
      { location_code: 'WMS-FEFO-ELIG-VALID-' + token, name: 'Eligible FEFO BIN', location_type: 'BIN', parent_location_id: activeWarehouse.id } as never,
      null, randomUUID(),
    );
    const inactiveWarehouse = await locationService.createLocation(
      TEST_USER_ID, tenantId, factoryId,
      { location_code: 'WMS-FEFO-ELIG-INACTIVE-WH-' + token, name: 'Inactive-parent FEFO warehouse', location_type: 'WAREHOUSE' } as never,
      null, randomUUID(),
    );
    const inactiveParentBin = await locationService.createLocation(
      TEST_USER_ID, tenantId, factoryId,
      { location_code: 'WMS-FEFO-ELIG-INACTIVE-PARENT-BIN-' + token, name: 'BIN under inactive warehouse', location_type: 'BIN', parent_location_id: inactiveWarehouse.id } as never,
      null, randomUUID(),
    );
    locationIds.push(
      activeWarehouse.id, nonPickingWarehouseBin.id, disabledBin.id, validBin.id,
      inactiveWarehouse.id, inactiveParentBin.id,
    );

    const dateResult = await adminPool.query<{ current_date: string }>(
      "SELECT to_char(CURRENT_DATE, 'YYYY-MM-DD') AS current_date",
    );
    const currentDate = dateResult.rows[0]?.current_date;
    if (!currentDate || !/^\d{4}-\d{2}-\d{2}$/.test(currentDate)) {
      throw new Error('PostgreSQL CURRENT_DATE is unavailable for FEFO eligibility fixtures');
    }
    const expiryAt = (offsetDays: number): string => {
      const date = new Date(currentDate + 'T00:00:00.000Z');
      date.setUTCDate(date.getUTCDate() + offsetDays);
      return date.toISOString().slice(0, 10);
    };
    const createLot = async (label: string, quantity: number, expiry: string): Promise<string> => {
      const code = 'LOT-FEFO-ELIG-' + label + '-' + token;
      const unit = await traceabilityService.createUnit(
        TEST_USER_ID, tenantId, factoryId,
        {
          unit_type: 'LOT',
          product_role: 'MATERIAL',
          unit_code: code,
          barcode_value: 'BAR-' + code,
          inventory_item_id: itemId,
          quantity,
          unit: 'PCS',
          external_reference: 'SUPPLIER-' + code,
          expires_at: expiry,
          attributes: {},
        } as never,
        'wms-fefo-elig-lot-' + label + '-' + token,
        randomUUID(),
        randomUUID(),
      );
      if (!unit.id) throw new Error('FEFO eligibility LOT fixture was not created');
      return unit.id;
    };

    const validLotId = await createLot('VALID', 2, expiryAt(90));
    const nonPickingLotId = await createLot('NON-PICKING', 1, expiryAt(7));
    const disabledBinLotId = await createLot('DISABLED-BIN', 1, expiryAt(8));
    const inactiveParentLotId = await createLot('INACTIVE-PARENT', 1, expiryAt(9));
    const expiredLotId = await createLot('EXPIRED', 1, expiryAt(2));
    const damagedLotId = await createLot('DAMAGED', 1, expiryAt(5));
    const attributeHeldLotId = await createLot('ATTRIBUTE-HELD', 1, expiryAt(6));
    const qualityHeldLotId = await createLot('QUALITY-HELD', 1, expiryAt(3));
    const quarantinedLotId = await createLot('QUARANTINED', 1, expiryAt(4));
    const excludedLotIds = [
      nonPickingLotId, disabledBinLotId, inactiveParentLotId, expiredLotId,
      damagedLotId, attributeHeldLotId, qualityHeldLotId, quarantinedLotId,
    ];
    const allLotIds = [validLotId, ...excludedLotIds];

    const policy = await adminPool.query<{ id: string }>(
      "INSERT INTO inventory_material_allocation_policies (" +
      "tenant_id, factory_id, policy_scope, inventory_item_id, allocation_policy, " +
      "require_traceability, created_by_user_id, updated_by_user_id" +
      ") VALUES ($1,$2,'MATERIAL',$3,'FEFO',TRUE,$4,$4) RETURNING id::text AS id",
      [tenantId, factoryId, itemId, TEST_USER_ID],
    );
    if (!policy.rows[0]?.id) throw new Error('FEFO material policy fixture was not created');
    policyIds.push(policy.rows[0].id);

    const putAway = async (unitId: string, locationId: string, quantity: number, label: string) => {
      const result = await locationService.transferStock(
        TEST_USER_ID, tenantId, factoryId, itemId,
        {
          movement_purpose: 'PUT_AWAY',
          source_location_id: defaultLocationId,
          destination_location_id: locationId,
          traceability_unit_id: unitId,
          quantity,
        } as never,
        'wms-fefo-elig-putaway-' + label + '-' + token,
        null,
        randomUUID(),
      );
      expect(result.replayed).toBe(false);
    };
    await putAway(validLotId, validBin.id, 2, 'valid');
    await putAway(nonPickingLotId, nonPickingWarehouseBin.id, 1, 'non-picking');
    await putAway(disabledBinLotId, disabledBin.id, 1, 'disabled-bin');
    await putAway(inactiveParentLotId, inactiveParentBin.id, 1, 'inactive-parent');
    await putAway(expiredLotId, validBin.id, 1, 'expired');
    await putAway(damagedLotId, validBin.id, 1, 'damaged');
    await putAway(attributeHeldLotId, validBin.id, 1, 'attribute-held');
    await putAway(qualityHeldLotId, validBin.id, 1, 'quality-held');
    await putAway(quarantinedLotId, validBin.id, 1, 'quarantined');

    const disabledBinUpdate = await adminPool.query<{ id: string }>(
      "UPDATE inventory_locations SET status='DISABLED', updated_at=clock_timestamp() " +
      "WHERE id=$1 AND tenant_id=$2 AND factory_id=$3 RETURNING id::text AS id",
      [disabledBin.id, tenantId, factoryId],
    );
    expect(disabledBinUpdate.rows).toHaveLength(1);
    const inactiveWarehouseUpdate = await adminPool.query<{ id: string }>(
      "UPDATE inventory_locations SET status='DISABLED', updated_at=clock_timestamp() " +
      "WHERE id=$1 AND tenant_id=$2 AND factory_id=$3 RETURNING id::text AS id",
      [inactiveWarehouse.id, tenantId, factoryId],
    );
    expect(inactiveWarehouseUpdate.rows).toHaveLength(1);

    // These fixture-only updates simulate time passing after put-away and a later
    // inspection finding. Production traceability identities remain immutable.
    const fixtureClient = await adminPool.connect();
    try {
      await fixtureClient.query('BEGIN');
      await fixtureClient.query("SET LOCAL session_replication_role = replica");
      await fixtureClient.query(
        "UPDATE traceability_units SET expires_at=$1::date WHERE id=$2 AND tenant_id=$3 AND factory_id=$4",
        [expiryAt(-1), expiredLotId, tenantId, factoryId],
      );
      await fixtureClient.query(
        "UPDATE traceability_units SET attributes=$1::jsonb WHERE id=$2 AND tenant_id=$3 AND factory_id=$4",
        [JSON.stringify({ damaged: true, condition: 'DAMAGED' }), damagedLotId, tenantId, factoryId],
      );
      await fixtureClient.query(
        "UPDATE traceability_units SET attributes=$1::jsonb WHERE id=$2 AND tenant_id=$3 AND factory_id=$4",
        [JSON.stringify({ held: true, condition: 'HELD' }), attributeHeldLotId, tenantId, factoryId],
      );
      await fixtureClient.query('COMMIT');
    } catch (error) {
      await fixtureClient.query('ROLLBACK');
      throw error;
    } finally {
      fixtureClient.release();
    }

    const qualityContext = {
      userId: TEST_USER_ID,
      tenantId,
      factoryId,
      requestId: randomUUID(),
      traceId: randomUUID(),
    };
    const inspection = await qualityService.createInspection(
      qualityContext,
      { inspection_type: 'INVENTORY', target_type: 'TRACEABILITY_UNIT', target_id: qualityHeldLotId, sample_quantity: 1 } as never,
      'wms-fefo-elig-quality-inspection-' + token,
    );
    const heldDecision = await qualityService.decideInspection(
      qualityContext,
      inspection.id,
      {
        expected_version: Number(inspection.row_version),
        action: 'HOLD',
        reason: 'Exclude this earlier-expiry LOT while retaining eligible same-item stock',
      } as never,
      'wms-fefo-elig-quality-decision-' + token,
    );
    expect(heldDecision).toMatchObject({ status: 'ON_HOLD' });

    const quarantineDecision = await traceabilityService.changeUnitStatus(
      TEST_USER_ID, tenantId, factoryId, quarantinedLotId,
      { target_status: 'QUARANTINED', reason: 'FEFO eligibility regression quarantine fixture' } as never,
      'wms-fefo-elig-quarantine-' + token,
      randomUUID(),
      randomUUID(),
    );
    expect(quarantineDecision.to_status).toBe('QUARANTINED');

    const workOrderId = randomUUID();
    const allocations = await integrationDatabase.transaction(
      { tenantId, userId: TEST_USER_ID },
      async (client) => service.reserveWorkOrderMaterialRequirement(client, {
        userId: TEST_USER_ID,
        tenantId,
        factoryId,
        workOrderId,
        workOrderNumber: 'WO-FEFO-ELIG-' + token,
        requirementId: randomUUID(),
        bomLineId: randomUUID(),
        itemId,
        itemUnit: 'PCS',
        lineNumber: 1,
        quantity: '2.0000',
        correlationId: randomUUID(),
      }),
    );
    expect(allocations).toHaveLength(1);
    expect(allocations[0]).toMatchObject({
      locationId: validBin.id,
      quantity: '2.0000',
    });

    const persistedAllocations = await adminPool.query<{
      reservation_id: string;
      traceability_unit_id: string;
      location_id: string;
      allocation_sequence: number;
      allocated_quantity: string;
    }>(
      "SELECT a.reservation_id::text AS reservation_id, a.traceability_unit_id::text AS traceability_unit_id, " +
      "a.location_id::text AS location_id, a.allocation_sequence::int AS allocation_sequence, " +
      "a.allocated_quantity::numeric(18,4)::text AS allocated_quantity " +
      "FROM inventory_reservation_traceability_allocations a " +
      "WHERE a.tenant_id=$1 AND a.factory_id=$2 AND a.item_id=$3 AND a.reservation_id=ANY($4::uuid[]) " +
      "ORDER BY a.allocation_sequence",
      [tenantId, factoryId, itemId, allocations.map((allocation) => allocation.reservationId)],
    );
    expect(persistedAllocations.rows).toEqual([{
      reservation_id: allocations[0]!.reservationId,
      traceability_unit_id: validLotId,
      location_id: validBin.id,
      allocation_sequence: 1,
      allocated_quantity: '2.0000',
    }]);

    const excludedAllocationCount = await adminPool.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM inventory_reservation_traceability_allocations " +
      "WHERE tenant_id=$1 AND factory_id=$2 AND item_id=$3 AND traceability_unit_id=ANY($4::uuid[])",
      [tenantId, factoryId, itemId, excludedLotIds],
    );
    expect(excludedAllocationCount.rows[0]?.count).toBe('0');

    const lotBalances = await adminPool.query<{
      traceability_unit_id: string;
      quantity_on_hand: string;
      quantity_reserved: string;
    }>(
      "SELECT traceability_unit_id::text AS traceability_unit_id, " +
      "SUM(quantity_on_hand)::numeric(18,4)::text AS quantity_on_hand, " +
      "SUM(quantity_reserved)::numeric(18,4)::text AS quantity_reserved " +
      "FROM inventory_traceability_location_balances " +
      "WHERE tenant_id=$1 AND factory_id=$2 AND item_id=$3 AND traceability_unit_id=ANY($4::uuid[]) " +
      "GROUP BY traceability_unit_id",
      [tenantId, factoryId, itemId, allLotIds],
    );
    expect(lotBalances.rows).toHaveLength(allLotIds.length);
    const lotBalanceById = new Map(lotBalances.rows.map((row) => [row.traceability_unit_id, row]));
    expect(lotBalanceById.get(validLotId)).toMatchObject({
      quantity_on_hand: '2.0000',
      quantity_reserved: '2.0000',
    });
    for (const excludedId of excludedLotIds) {
      expect(lotBalanceById.get(excludedId)).toMatchObject({
        quantity_on_hand: '1.0000',
        quantity_reserved: '0.0000',
      });
    }

    const binBalances = await adminPool.query<{
      location_id: string;
      quantity_on_hand: string;
      quantity_reserved: string;
    }>(
      "SELECT location_id::text AS location_id, quantity_on_hand::numeric(18,4)::text AS quantity_on_hand, " +
      "quantity_reserved::numeric(18,4)::text AS quantity_reserved " +
      "FROM inventory_location_balances WHERE tenant_id=$1 AND factory_id=$2 AND item_id=$3 " +
      "AND location_id=ANY($4::uuid[])",
      [tenantId, factoryId, itemId, [validBin.id, nonPickingWarehouseBin.id, disabledBin.id, inactiveParentBin.id]],
    );
    const binBalanceById = new Map(binBalances.rows.map((row) => [row.location_id, row]));
    expect(binBalanceById.get(validBin.id)).toMatchObject({
      quantity_on_hand: '7.0000',
      quantity_reserved: '2.0000',
    });
    expect(binBalanceById.get(nonPickingWarehouseBin.id)).toMatchObject({
      quantity_on_hand: '1.0000',
      quantity_reserved: '0.0000',
    });
    expect(binBalanceById.get(disabledBin.id)).toMatchObject({
      quantity_on_hand: '1.0000',
      quantity_reserved: '0.0000',
    });
    expect(binBalanceById.get(inactiveParentBin.id)).toMatchObject({
      quantity_on_hand: '1.0000',
      quantity_reserved: '0.0000',
    });

    const aggregate = await adminPool.query<{ quantity_on_hand: string; quantity_reserved: string }>(
      "SELECT quantity_on_hand::numeric(18,4)::text AS quantity_on_hand, " +
      "quantity_reserved::numeric(18,4)::text AS quantity_reserved " +
      "FROM inventory_stock_balances WHERE tenant_id=$1 AND factory_id=$2 AND item_id=$3",
      [tenantId, factoryId, itemId],
    );
    expect(aggregate.rows[0]).toEqual({
      quantity_on_hand: '10.0000',
      quantity_reserved: '2.0000',
    });
    const traceabilityTotals = await adminPool.query<{ quantity_on_hand: string; quantity_reserved: string }>(
      "SELECT SUM(quantity_on_hand)::numeric(18,4)::text AS quantity_on_hand, " +
      "SUM(quantity_reserved)::numeric(18,4)::text AS quantity_reserved " +
      "FROM inventory_traceability_location_balances WHERE tenant_id=$1 AND factory_id=$2 AND item_id=$3",
      [tenantId, factoryId, itemId],
    );
    expect(traceabilityTotals.rows[0]).toEqual({
      quantity_on_hand: '10.0000',
      quantity_reserved: '2.0000',
    });

    const persistedLocations = await adminPool.query<{
      id: string;
      status: string;
      picking_enabled: boolean;
      parent_status: string | null;
    }>(
      "SELECT l.id::text AS id, l.status, l.picking_enabled, parent.status AS parent_status " +
      "FROM inventory_locations l LEFT JOIN inventory_locations parent " +
      "ON parent.id=l.parent_location_id AND parent.tenant_id=l.tenant_id AND parent.factory_id=l.factory_id " +
      "WHERE l.tenant_id=$1 AND l.factory_id=$2 AND l.id=ANY($3::uuid[])",
      [tenantId, factoryId, [validBin.id, nonPickingWarehouseBin.id, disabledBin.id, inactiveParentBin.id]],
    );
    const locationById = new Map(persistedLocations.rows.map((row) => [row.id, row]));
    expect(locationById.get(validBin.id)).toMatchObject({
      status: 'ACTIVE',
      picking_enabled: true,
      parent_status: 'ACTIVE',
    });
    expect(locationById.get(nonPickingWarehouseBin.id)).toMatchObject({
      status: 'ACTIVE',
      picking_enabled: false,
      parent_status: 'ACTIVE',
    });
    expect(locationById.get(disabledBin.id)).toMatchObject({
      status: 'DISABLED',
      picking_enabled: true,
      parent_status: 'ACTIVE',
    });
    expect(locationById.get(inactiveParentBin.id)).toMatchObject({
      status: 'ACTIVE',
      picking_enabled: true,
      parent_status: 'DISABLED',
    });

    const qualityHoldCount = await adminPool.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM quality_holds " +
      "WHERE tenant_id=$1 AND factory_id=$2 AND traceability_unit_id=$3 AND status='ACTIVE'",
      [tenantId, factoryId, qualityHeldLotId],
    );
    expect(qualityHoldCount.rows[0]?.count).toBe('1');
    const quarantineEventCount = await adminPool.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM traceability_unit_status_events " +
      "WHERE tenant_id=$1 AND factory_id=$2 AND unit_id=$3 AND to_status='QUARANTINED'",
      [tenantId, factoryId, quarantinedLotId],
    );
    expect(quarantineEventCount.rows[0]?.count).toBe('1');
  }, 30000);

  it('serializes a traceability-unit HOLD before a competing FEFO reservation', async () => {
    const itemId = await createItem('2.0000');
    const token = randomUUID().slice(0, 8).toUpperCase();
    const defaultResult = await adminPool.query<{ id: string }>(
      "SELECT id::text AS id FROM inventory_locations " +
      "WHERE tenant_id=$1 AND factory_id=$2 AND is_default=TRUE AND status='ACTIVE'",
      [tenantId, factoryId],
    );
    const defaultLocationId = defaultResult.rows[0]?.id;
    if (!defaultLocationId) throw new Error('Factory UNASSIGNED location missing');

    const warehouse = await locationService.createLocation(
      TEST_USER_ID, tenantId, factoryId,
      { location_code: 'WMS-FEFO-HOLD-RACE-WH-' + token, name: 'FEFO quality hold race warehouse', location_type: 'WAREHOUSE' } as never,
      null, randomUUID(),
    );
    const bin = await locationService.createLocation(
      TEST_USER_ID, tenantId, factoryId,
      { location_code: 'WMS-FEFO-HOLD-RACE-BIN-' + token, name: 'FEFO quality hold race picking BIN', location_type: 'BIN', parent_location_id: warehouse.id } as never,
      null, randomUUID(),
    );
    locationIds.push(warehouse.id, bin.id);

    const policy = await adminPool.query<{ id: string }>(
      "INSERT INTO inventory_material_allocation_policies (" +
      "tenant_id, factory_id, policy_scope, inventory_item_id, allocation_policy, " +
      "require_traceability, created_by_user_id, updated_by_user_id" +
      ") VALUES ($1,$2,'MATERIAL',$3,'FEFO',TRUE,$4,$4) RETURNING id::text AS id",
      [tenantId, factoryId, itemId, TEST_USER_ID],
    );
    if (!policy.rows[0]?.id) throw new Error('FEFO material policy fixture was not created');
    policyIds.push(policy.rows[0].id);

    const dateResult = await adminPool.query<{ current_date: string }>(
      "SELECT to_char(CURRENT_DATE, 'YYYY-MM-DD') AS current_date",
    );
    const currentDate = dateResult.rows[0]?.current_date;
    if (!currentDate || !/^\d{4}-\d{2}-\d{2}$/.test(currentDate)) {
      throw new Error('PostgreSQL CURRENT_DATE is unavailable for FEFO quality-hold race fixtures');
    }
    const expiryDate = new Date(currentDate + 'T00:00:00.000Z');
    expiryDate.setUTCDate(expiryDate.getUTCDate() + 30);
    const expiry = expiryDate.toISOString().slice(0, 10);

    const code = 'LOT-FEFO-HOLD-RACE-' + token;
    const lot = await traceabilityService.createUnit(
      TEST_USER_ID, tenantId, factoryId,
      {
        unit_type: 'LOT',
        product_role: 'MATERIAL',
        unit_code: code,
        barcode_value: 'BAR-' + code,
        inventory_item_id: itemId,
        quantity: 2,
        unit: 'PCS',
        expires_at: expiry,
        attributes: {},
      } as never,
      'wms-fefo-hold-race-lot-' + token,
      randomUUID(),
      randomUUID(),
    );
    if (!lot.id) throw new Error('FEFO quality-hold race LOT fixture was not created');

    const putAway = await locationService.transferStock(
      TEST_USER_ID, tenantId, factoryId, itemId,
      {
        movement_purpose: 'PUT_AWAY',
        source_location_id: defaultLocationId,
        destination_location_id: bin.id,
        traceability_unit_id: lot.id,
        quantity: 2,
      } as never,
      'wms-fefo-hold-race-putaway-' + token,
      null,
      randomUUID(),
    );
    expect(putAway.replayed).toBe(false);

    const qualityContext = {
      userId: TEST_USER_ID,
      tenantId,
      factoryId,
      requestId: randomUUID(),
      traceId: randomUUID(),
    };
    const inspection = await qualityService.createInspection(
      qualityContext,
      { inspection_type: 'INVENTORY', target_type: 'TRACEABILITY_UNIT', target_id: lot.id, sample_quantity: 1 } as never,
      'wms-fefo-hold-race-inspection-' + token,
    );

    // Hold the exact inventory-item lock used by reservation planning. Queue the
    // quality HOLD first and the reservation second, then release the blocker.
    // PostgreSQL must serialize the HOLD commit before the reservation's candidate query.
    const blocker = await adminPool.connect();
    let blockerOpen = false;
    let holdPromise: ReturnType<QualityService['decideInspection']> | undefined;
    let reservationPromise: ReturnType<InventoryReservationService['createReservation']> | undefined;
    try {
      await blocker.query('BEGIN');
      blockerOpen = true;
      await blocker.query(
        'SELECT id FROM inventory_items WHERE id=$1 AND tenant_id=$2 AND factory_id=$3 FOR UPDATE',
        [itemId, tenantId, factoryId],
      );

      const waitStartedAt = new Date().toISOString();
      holdPromise = qualityService.decideInspection(
        qualityContext,
        inspection.id,
        {
          expected_version: Number(inspection.row_version),
          action: 'HOLD',
          reason: 'Serialize FEFO reservation planning behind an inventory-backed quality hold',
        } as never,
        'wms-fefo-hold-race-decision-' + token,
      );

      const waitForBlockedQuery = async (pattern: string, description: string): Promise<void> => {
        const deadline = Date.now() + 8000;
        while (Date.now() < deadline) {
          const waiting = await adminPool.query<{ count: string }>(
            'SELECT count(*)::text AS count ' +
            'FROM pg_stat_activity ' +
            'WHERE datname=current_database() ' +
            'AND pid<>pg_backend_pid() ' +
            "AND wait_event_type='Lock' " +
            'AND query_start >= $1::timestamptz ' +
            'AND query ILIKE $2',
            [waitStartedAt, pattern],
          );
          if (Number(waiting.rows[0]?.count ?? 0) > 0) return;
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        throw new Error(description + ' did not block on the inventory-item lock');
      };

      await waitForBlockedQuery('%FROM inventory_items%', 'Quality HOLD');

      const inspectionBeforeRelease = await adminPool.query<{ status: string }>(
        'SELECT status FROM quality_inspections WHERE id=$1 AND tenant_id=$2 AND factory_id=$3',
        [inspection.id, tenantId, factoryId],
      );
      expect(inspectionBeforeRelease.rows[0]?.status).toBe('OPEN');

      reservationPromise = service.createReservation(
        TEST_USER_ID, tenantId, factoryId, itemId,
        { quantity: 1, location_id: bin.id } as CreateInventoryReservationDto,
        'wms-fefo-hold-race-reservation-' + token,
        randomUUID(),
        randomUUID(),
      );
      await waitForBlockedQuery('%status%FROM inventory_items%', 'FEFO reservation');

      await blocker.query('COMMIT');
      blockerOpen = false;
    } finally {
      if (blockerOpen) await blocker.query('ROLLBACK');
      blocker.release();
    }

    if (!holdPromise || !reservationPromise) throw new Error('FEFO quality-hold race operations were not started');
    const holdDecision = await holdPromise;
    expect(holdDecision).toMatchObject({ status: 'ON_HOLD', replayed: false });
    await expect(reservationPromise).rejects.toThrow(/Insufficient eligible FEFO lot\/serial stock/i);

    const persistedHold = await adminPool.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM quality_holds " +
      "WHERE tenant_id=$1 AND factory_id=$2 AND traceability_unit_id=$3 AND status='ACTIVE'",
      [tenantId, factoryId, lot.id],
    );
    expect(persistedHold.rows[0]?.count).toBe('1');

    const reservations = await adminPool.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM inventory_reservations WHERE tenant_id=$1 AND factory_id=$2 AND item_id=$3',
      [tenantId, factoryId, itemId],
    );
    expect(reservations.rows[0]?.count).toBe('0');

    const allocations = await adminPool.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM inventory_reservation_traceability_allocations WHERE tenant_id=$1 AND factory_id=$2 AND item_id=$3',
      [tenantId, factoryId, itemId],
    );
    expect(allocations.rows[0]?.count).toBe('0');

    const lotBalance = await adminPool.query<{ quantity_on_hand: string; quantity_reserved: string }>(
      "SELECT SUM(quantity_on_hand)::numeric(18,4)::text AS quantity_on_hand, " +
      "SUM(quantity_reserved)::numeric(18,4)::text AS quantity_reserved " +
      "FROM inventory_traceability_location_balances " +
      "WHERE tenant_id=$1 AND factory_id=$2 AND item_id=$3 AND traceability_unit_id=$4",
      [tenantId, factoryId, itemId, lot.id],
    );
    expect(lotBalance.rows[0]).toEqual({ quantity_on_hand: '2.0000', quantity_reserved: '0.0000' });

    const binBalance = await adminPool.query<{ quantity_on_hand: string; quantity_reserved: string }>(
      "SELECT quantity_on_hand::numeric(18,4)::text AS quantity_on_hand, " +
      "quantity_reserved::numeric(18,4)::text AS quantity_reserved " +
      "FROM inventory_location_balances WHERE tenant_id=$1 AND factory_id=$2 AND item_id=$3 AND location_id=$4",
      [tenantId, factoryId, itemId, bin.id],
    );
    expect(binBalance.rows[0]).toEqual({ quantity_on_hand: '2.0000', quantity_reserved: '0.0000' });

    const aggregate = await adminPool.query<{ quantity_on_hand: string; quantity_reserved: string }>(
      "SELECT quantity_on_hand::numeric(18,4)::text AS quantity_on_hand, " +
      "quantity_reserved::numeric(18,4)::text AS quantity_reserved " +
      "FROM inventory_stock_balances WHERE tenant_id=$1 AND factory_id=$2 AND item_id=$3",
      [tenantId, factoryId, itemId],
    );
    expect(aggregate.rows[0]).toEqual({ quantity_on_hand: '2.0000', quantity_reserved: '0.0000' });
  }, 30000);



  it('fails closed when registered FEFO LOT identities exist but all stock is quarantined', async () => {
    const token = randomUUID().slice(0, 8).toUpperCase();
    const itemId = await createItem('2.0000');
    const defaultResult = await adminPool.query<{ id: string }>(
      "SELECT id::text AS id FROM inventory_locations " +
      "WHERE tenant_id=$1 AND factory_id=$2 AND is_default=TRUE AND status='ACTIVE'",
      [tenantId, factoryId],
    );
    const defaultLocationId = defaultResult.rows[0]?.id;
    if (!defaultLocationId) throw new Error('Factory UNASSIGNED location missing');

    const warehouse = await locationService.createLocation(
      TEST_USER_ID, tenantId, factoryId,
      { location_code: 'WMS-FEFO-FAIL-CLOSED-WH-' + token, name: 'FEFO fail-closed warehouse', location_type: 'WAREHOUSE' } as never,
      null, randomUUID(),
    );
    const bin = await locationService.createLocation(
      TEST_USER_ID, tenantId, factoryId,
      { location_code: 'WMS-FEFO-FAIL-CLOSED-BIN-' + token, name: 'FEFO fail-closed picking BIN', location_type: 'BIN', parent_location_id: warehouse.id } as never,
      null, randomUUID(),
    );
    locationIds.push(warehouse.id, bin.id);

    const policy = await adminPool.query<{ id: string }>(
      "INSERT INTO inventory_material_allocation_policies (" +
      "tenant_id, factory_id, policy_scope, inventory_item_id, allocation_policy, " +
      "require_traceability, created_by_user_id, updated_by_user_id" +
      ") VALUES ($1,$2,'MATERIAL',$3,'FEFO',TRUE,$4,$4) RETURNING id::text AS id",
      [tenantId, factoryId, itemId, TEST_USER_ID],
    );
    if (!policy.rows[0]?.id) throw new Error('FEFO material policy fixture was not created');
    policyIds.push(policy.rows[0].id);

    const dateResult = await adminPool.query<{ current_date: string }>(
      "SELECT to_char(CURRENT_DATE, 'YYYY-MM-DD') AS current_date",
    );
    const currentDate = dateResult.rows[0]?.current_date;
    if (!currentDate || !/^\d{4}-\d{2}-\d{2}$/.test(currentDate)) {
      throw new Error('PostgreSQL CURRENT_DATE is unavailable for FEFO fail-closed fixture');
    }
    const expiryDate = new Date(currentDate + 'T00:00:00.000Z');
    expiryDate.setUTCDate(expiryDate.getUTCDate() + 30);
    const expiry = expiryDate.toISOString().slice(0, 10);
    const code = 'LOT-FEFO-FAIL-CLOSED-' + token;
    const lot = await traceabilityService.createUnit(
      TEST_USER_ID, tenantId, factoryId,
      {
        unit_type: 'LOT',
        product_role: 'MATERIAL',
        unit_code: code,
        barcode_value: 'BAR-' + code,
        inventory_item_id: itemId,
        quantity: 2,
        unit: 'PCS',
        external_reference: 'SUPPLIER-' + code,
        expires_at: expiry,
        attributes: {},
      } as never,
      'wms-fefo-fail-closed-lot-' + token,
      randomUUID(),
      randomUUID(),
    );
    if (!lot.id) throw new Error('FEFO fail-closed LOT fixture was not created');

    const putAway = await locationService.transferStock(
      TEST_USER_ID, tenantId, factoryId, itemId,
      {
        movement_purpose: 'PUT_AWAY',
        source_location_id: defaultLocationId,
        destination_location_id: bin.id,
        traceability_unit_id: lot.id,
        quantity: 2,
      } as never,
      'wms-fefo-fail-closed-putaway-' + token,
      null,
      randomUUID(),
    );
    expect(putAway.replayed).toBe(false);

    const quarantine = await traceabilityService.changeUnitStatus(
      TEST_USER_ID, tenantId, factoryId, lot.id,
      { target_status: 'QUARANTINED', reason: 'Fail-closed FEFO reservation regression fixture' } as never,
      'wms-fefo-fail-closed-quarantine-' + token,
      randomUUID(),
      randomUUID(),
    );
    expect(quarantine.to_status).toBe('QUARANTINED');

    const identities = await adminPool.query<{
      registered_lot_count: string;
      active_lot_count: string;
      registered_serial_count: string;
    }>(
      "SELECT count(*) FILTER (WHERE unit_type='LOT')::text AS registered_lot_count, " +
      "count(*) FILTER (WHERE unit_type='LOT' AND status='ACTIVE')::text AS active_lot_count, " +
      "count(*) FILTER (WHERE unit_type='SERIAL')::text AS registered_serial_count " +
      "FROM traceability_units WHERE tenant_id=$1 AND factory_id=$2 AND inventory_item_id=$3 " +
      "AND product_role='MATERIAL' AND unit_type IN ('LOT','SERIAL')",
      [tenantId, factoryId, itemId],
    );
    expect(identities.rows[0]).toEqual({
      registered_lot_count: '1',
      active_lot_count: '0',
      registered_serial_count: '0',
    });

    await expect(service.createReservation(
      TEST_USER_ID, tenantId, factoryId, itemId,
      { quantity: 1, location_id: bin.id } as CreateInventoryReservationDto,
      'wms-fefo-fail-closed-reservation-' + token,
      randomUUID(),
      randomUUID(),
    )).rejects.toThrow(/Insufficient eligible FEFO lot\/serial stock/i);

    const reservationCount = await adminPool.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM inventory_reservations WHERE tenant_id=$1 AND factory_id=$2 AND item_id=$3',
      [tenantId, factoryId, itemId],
    );
    expect(reservationCount.rows[0]?.count).toBe('0');
    const allocationCount = await adminPool.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM inventory_reservation_traceability_allocations WHERE tenant_id=$1 AND factory_id=$2 AND item_id=$3',
      [tenantId, factoryId, itemId],
    );
    expect(allocationCount.rows[0]?.count).toBe('0');

    const persistedLot = await adminPool.query<{ status: string; quantity_on_hand: string; quantity_reserved: string }>(
      "SELECT tu.status, SUM(tlb.quantity_on_hand)::numeric(18,4)::text AS quantity_on_hand, " +
      "SUM(tlb.quantity_reserved)::numeric(18,4)::text AS quantity_reserved " +
      "FROM traceability_units tu JOIN inventory_traceability_location_balances tlb " +
      "ON tlb.traceability_unit_id=tu.id AND tlb.tenant_id=tu.tenant_id AND tlb.factory_id=tu.factory_id " +
      "WHERE tu.id=$1 AND tu.tenant_id=$2 AND tu.factory_id=$3 GROUP BY tu.status",
      [lot.id, tenantId, factoryId],
    );
    expect(persistedLot.rows[0]).toEqual({
      status: 'QUARANTINED',
      quantity_on_hand: '2.0000',
      quantity_reserved: '0.0000',
    });

    const binBalance = await adminPool.query<{ quantity_on_hand: string; quantity_reserved: string }>(
      "SELECT quantity_on_hand::numeric(18,4)::text AS quantity_on_hand, " +
      "quantity_reserved::numeric(18,4)::text AS quantity_reserved " +
      "FROM inventory_location_balances WHERE tenant_id=$1 AND factory_id=$2 AND item_id=$3 AND location_id=$4",
      [tenantId, factoryId, itemId, bin.id],
    );
    expect(binBalance.rows[0]).toEqual({ quantity_on_hand: '2.0000', quantity_reserved: '0.0000' });

    const aggregate = await adminPool.query<{ quantity_on_hand: string; quantity_reserved: string }>(
      "SELECT quantity_on_hand::numeric(18,4)::text AS quantity_on_hand, " +
      "quantity_reserved::numeric(18,4)::text AS quantity_reserved " +
      "FROM inventory_stock_balances WHERE tenant_id=$1 AND factory_id=$2 AND item_id=$3",
      [tenantId, factoryId, itemId],
    );
    expect(aggregate.rows[0]).toEqual({ quantity_on_hand: '2.0000', quantity_reserved: '0.0000' });

    const quarantineEvent = await adminPool.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM traceability_unit_status_events " +
      "WHERE tenant_id=$1 AND factory_id=$2 AND unit_id=$3 AND to_status='QUARANTINED'",
      [tenantId, factoryId, lot.id],
    );
    expect(quarantineEvent.rows[0]?.count).toBe('1');
  }, 30000);

  it('uses traceability_settings FEFO fallback with posted-GRN expiry and FIFO tie-breaks under competing demand', async () => {
    const token = randomUUID().slice(0, 8).toUpperCase();
    const factoryResult = await adminPool.query<{ id: string }>(
      "INSERT INTO factories (tenant_id, code, name, status) " +
      "VALUES ($1,$2,$3,'ACTIVE') RETURNING id::text AS id",
      [tenantId, 'WP02-SETTINGS-FEFO-GRN-' + token, 'WP02 traceability-settings FEFO posted-GRN site'],
    );
    const scopedFactoryId = factoryResult.rows[0]?.id;
    if (!scopedFactoryId) throw new Error('Traceability-settings FEFO posted-GRN factory was not created');
    factoryIds.push(scopedFactoryId);

    const defaultLocationResult = await adminPool.query<{ id: string }>(
      "SELECT id::text AS id FROM inventory_locations " +
      "WHERE tenant_id=$1 AND factory_id=$2 AND is_default=TRUE AND status='ACTIVE'",
      [tenantId, scopedFactoryId],
    );
    const defaultLocationId = defaultLocationResult.rows[0]?.id;
    if (!defaultLocationId) throw new Error('Traceability-settings FEFO posted-GRN default location was not seeded');
    locationIds.push(defaultLocationId);

    const itemResult = await adminPool.query<{ id: string }>(
      "INSERT INTO inventory_items (tenant_id, factory_id, sku, name, unit, created_by_user_id) " +
      "VALUES ($1,$2,$3,$4,'PCS',$5) RETURNING id::text AS id",
      [tenantId, scopedFactoryId, 'WP02-SETTINGS-FEFO-GRN-ITEM-' + token,
        'WP02 traceability-settings FEFO posted-GRN material', TEST_USER_ID],
    );
    const itemId = itemResult.rows[0]?.id;
    if (!itemId) throw new Error('Traceability-settings FEFO posted-GRN item was not created');
    itemIds.push(itemId);
    await adminPool.query(
      "INSERT INTO inventory_stock_balances " +
      "(tenant_id, factory_id, item_id, quantity_on_hand, quantity_reserved) " +
      "VALUES ($1,$2,$3,0.0000,0)",
      [tenantId, scopedFactoryId, itemId],
    );

    const settingsBefore = await traceabilityService.getSettings(TEST_USER_ID, tenantId, scopedFactoryId);
    const settingsVersion = Number(settingsBefore.version);
    if (!Number.isInteger(settingsVersion) || settingsVersion < 1) {
      throw new Error('Traceability-settings version is invalid for FEFO posted-GRN fallback fixture');
    }
    const settingsAfter = await traceabilityService.updateSettings(
      TEST_USER_ID, tenantId, scopedFactoryId,
      { expected_version: settingsVersion, allocation_policy: 'FEFO' } as never,
      randomUUID(), randomUUID(),
    );
    expect(settingsAfter.allocation_policy).toBe('FEFO');
    expect(Number(settingsAfter.version)).toBe(settingsVersion + 1);
    expect(settingsAfter.updated_by_user_id).toBe(TEST_USER_ID);

    const overrides = await adminPool.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM inventory_material_allocation_policies " +
      "WHERE tenant_id=$1 AND factory_id=$2",
      [tenantId, scopedFactoryId],
    );
    expect(overrides.rows[0]?.count).toBe('0');

    const effectivePolicy = await adminPool.query<{ allocation_policy: string }>(
      "SELECT COALESCE(" +
      " (SELECT p.allocation_policy FROM inventory_material_allocation_policies p " +
      "  WHERE p.tenant_id=i.tenant_id AND p.factory_id=i.factory_id " +
      "    AND p.policy_scope='MATERIAL' AND p.inventory_item_id=i.id)," +
      " (SELECT p.allocation_policy FROM inventory_material_allocation_policies p " +
      "  WHERE p.tenant_id=i.tenant_id AND p.factory_id=i.factory_id " +
      "    AND p.policy_scope='SECTOR' AND lower(p.sector_code)=lower(i.sector_code))," +
      " (SELECT p.allocation_policy FROM inventory_material_allocation_policies p " +
      "  WHERE p.tenant_id=i.tenant_id AND p.factory_id=i.factory_id " +
      "    AND p.policy_scope='FACTORY')," +
      " (SELECT ts.allocation_policy FROM traceability_settings ts " +
      "  WHERE ts.tenant_id=i.tenant_id AND ts.factory_id=i.factory_id)," +
      " 'FIFO') AS allocation_policy " +
      "FROM inventory_items i WHERE i.tenant_id=$1 AND i.factory_id=$2 AND i.id=$3",
      [tenantId, scopedFactoryId, itemId],
    );
    expect(effectivePolicy.rows[0]?.allocation_policy).toBe('FEFO');

    const approverId = randomUUID();
    await adminPool.query('INSERT INTO users (id, display_name) VALUES ($1,$2)', [
      approverId, 'WP02 traceability-settings FEFO GRN approver ' + token,
    ]);
    approverIds.push(approverId);

    const supplier = await procurementService.createSupplier(
      TEST_USER_ID, tenantId,
      { code: 'WP02-SETTINGS-FEFO-GRN-SUP-' + token,
        name: 'WP02 FEFO fallback supplier ' + token,
        country_code: 'BD', currency: 'BDT' } as never,
      null, null,
    );
    supplierIds.push(supplier.id);

    const po = await procurementService.createPurchaseOrder(
      TEST_USER_ID, tenantId, scopedFactoryId,
      {
        supplier_id: supplier.id,
        po_number: 'WP02-SETTINGS-FEFO-GRN-PO-' + token,
        currency: 'BDT',
        lines: [{
          line_number: 1,
          inventory_item_id: itemId,
          description: 'Traceability-settings FEFO posted-GRN chronology material',
          quantity: 9,
          unit: 'PCS',
          unit_price: 1,
        }],
      } as never,
      'wp02-settings-fefo-grn-po-' + token,
      null, randomUUID(),
    );
    purchaseOrderIds.push(po.id);
    await procurementService.transitionPurchaseOrder(
      TEST_USER_ID, tenantId, scopedFactoryId, po.id,
      'SUBMITTED', 1, 'Submit traceability-settings FEFO posted-GRN PO', null, randomUUID(),
    );
    const approved = await procurementService.transitionPurchaseOrder(
      approverId, tenantId, scopedFactoryId, po.id,
      'APPROVED', 2, 'Approve traceability-settings FEFO posted-GRN PO', null, randomUUID(),
    );
    expect(approved.status).toBe('APPROVED');

    const poLineResult = await adminPool.query<{ id: string }>(
      "SELECT id::text AS id FROM purchase_order_lines " +
      "WHERE tenant_id=$1 AND factory_id=$2 AND purchase_order_id=$3 AND line_number=1",
      [tenantId, scopedFactoryId, po.id],
    );
    const poLineId = poLineResult.rows[0]?.id;
    if (!poLineId) throw new Error('Traceability-settings FEFO posted-GRN PO line was not created');

    const clock = await adminPool.query<{ now: string }>('SELECT clock_timestamp()::text AS now');
    const now = clock.rows[0]?.now;
    if (!now) throw new Error('PostgreSQL clock_timestamp is unavailable for FEFO posted-GRN fixture');
    const firstPostedReceivedAt = new Date(new Date(now).getTime() - 60 * 60 * 1000).toISOString();
    const secondPostedReceivedAt = new Date(new Date(now).getTime() - 2 * 60 * 60 * 1000).toISOString();
    const thirdPostedReceivedAt = new Date(new Date(now).getTime() - 3 * 60 * 60 * 1000).toISOString();

    const postGrn = async (label: string, receivedAt: string): Promise<{
      receiptId: string; receiptLineId: string;
    }> => {
      const receipt = await goodsReceiptService.postGoodsReceipt(
        TEST_USER_ID, tenantId, scopedFactoryId, po.id,
        {
          received_at: receivedAt,
          supplier_delivery_reference: 'WP02-SETTINGS-FEFO-DELIVERY-' + label + '-' + token,
          notes: 'Supplier-backed traceability-settings FEFO chronology acceptance fixture',
          lines: [{ purchase_order_line_id: poLineId, received_quantity: 3, rejected_quantity: 0 }],
        } as never,
        'wp02-settings-fefo-grn-' + label.toLowerCase() + '-' + token,
        null, randomUUID(),
      );
      goodsReceiptIds.push(receipt.id);
      expect(receipt.status).toBe('POSTED');
      expect(receipt.lines[0]?.accepted_quantity).toBe('3.0000');
      const receiptLineId = receipt.lines[0]?.id;
      if (!receiptLineId) throw new Error('Traceability-settings FEFO posted-GRN line was not created');
      return { receiptId: receipt.id, receiptLineId };
    };

    // A posts first but carries a later received_at. B posts second but carries
    // an earlier received_at. C posts last and is the earliest-expiry candidate.
    const olderPostedReceipt = await postGrn('OLDER-POSTED-EQUAL-EXPIRY', firstPostedReceivedAt);
    await adminPool.query('SELECT pg_sleep(0.05)');
    const newerPostedReceipt = await postGrn('NEWER-POSTED-EQUAL-EXPIRY', secondPostedReceivedAt);
    await adminPool.query('SELECT pg_sleep(0.05)');
    const earliestExpiryReceipt = await postGrn('EARLIEST-EXPIRY-POSTED-LAST', thirdPostedReceivedAt);

    const dateResult = await adminPool.query<{ current_date: string }>(
      "SELECT to_char(CURRENT_DATE, 'YYYY-MM-DD') AS current_date",
    );
    const currentDate = dateResult.rows[0]?.current_date;
    if (!currentDate || currentDate.length !== 10 || currentDate[4] !== '-' || currentDate[7] !== '-') {
      throw new Error('PostgreSQL CURRENT_DATE is unavailable for FEFO posted-GRN fixture');
    }
    const earlierExpiryDate = new Date(currentDate + 'T00:00:00.000Z');
    earlierExpiryDate.setUTCDate(earlierExpiryDate.getUTCDate() + 30);
    const sharedExpiryDate = new Date(currentDate + 'T00:00:00.000Z');
    sharedExpiryDate.setUTCDate(sharedExpiryDate.getUTCDate() + 60);
    const earlierExpiry = earlierExpiryDate.toISOString().slice(0, 10);
    const sharedExpiry = sharedExpiryDate.toISOString().slice(0, 10);

    const createLot = async (label: string, receiptLineId: string, expiresAt: string): Promise<string> => {
      const unitCode = 'LOT-WP02-SETTINGS-FEFO-GRN-' + label + '-' + token;
      const unit = await traceabilityService.createUnit(
        TEST_USER_ID, tenantId, scopedFactoryId,
        {
          unit_type: 'LOT',
          product_role: 'MATERIAL',
          unit_code: unitCode,
          barcode_value: 'BAR-' + unitCode,
          inventory_item_id: itemId,
          goods_receipt_line_id: receiptLineId,
          quantity: 3,
          unit: 'PCS',
          expires_at: expiresAt,
          attributes: {},
        } as never,
        'wp02-settings-fefo-grn-lot-' + label.toLowerCase() + '-' + token,
        randomUUID(), randomUUID(),
      );
      if (!unit.id) throw new Error('Traceability-settings FEFO posted-GRN LOT was not created');
      return unit.id;
    };

    // Create B's identity before A's even though A's GRN was posted first.
    // For equal-expiry LOTs, posted_at must beat both received_at and created_at.
    const newerPostedEqualExpiryLotId = await createLot(
      'NEWER-POSTED-EQUAL-EXPIRY', newerPostedReceipt.receiptLineId, sharedExpiry,
    );
    await adminPool.query('SELECT pg_sleep(0.05)');
    const olderPostedEqualExpiryLotId = await createLot(
      'OLDER-POSTED-EQUAL-EXPIRY', olderPostedReceipt.receiptLineId, sharedExpiry,
    );
    await adminPool.query('SELECT pg_sleep(0.05)');
    const earliestExpiryLotId = await createLot(
      'EARLIEST-EXPIRY-POSTED-LAST', earliestExpiryReceipt.receiptLineId, earlierExpiry,
    );

    const provenance = await adminPool.query<{
      lot_id: string; unit_code: string; receipt_id: string; unit_goods_receipt_id: string;
      receipt_status: string; supplier_id: string; posted_at: string; received_at: string; identity_created_at: string;
      expires_at: string; accepted_quantity: string; effective_received_at: string;
    }>(
      "SELECT tu.id::text AS lot_id, tu.unit_code, gr.id::text AS receipt_id, " +
      "tu.goods_receipt_id::text AS unit_goods_receipt_id, gr.status AS receipt_status, " +
      "po.supplier_id::text AS supplier_id, gr.posted_at::text AS posted_at, " +
      "gr.received_at::text AS received_at, tu.created_at::text AS identity_created_at, " +
      "tu.expires_at::text AS expires_at, gl.accepted_quantity::text AS accepted_quantity, " +
      "COALESCE(gr.posted_at, gr.received_at, tu.allocation_received_at_override, tu.created_at)::text AS effective_received_at " +
      "FROM traceability_units tu " +
      "JOIN goods_receipt_lines gl ON gl.id=tu.goods_receipt_line_id " +
      " AND gl.tenant_id=tu.tenant_id AND gl.factory_id=tu.factory_id " +
      "JOIN goods_receipts gr ON gr.id=tu.goods_receipt_id AND gr.id=gl.goods_receipt_id " +
      " AND gr.tenant_id=gl.tenant_id AND gr.factory_id=gl.factory_id " +
      "JOIN purchase_orders po ON po.id=gr.purchase_order_id " +
      " AND po.tenant_id=gr.tenant_id AND po.factory_id=gr.factory_id " +
      "WHERE tu.tenant_id=$1 AND tu.factory_id=$2 AND tu.id=ANY($3::uuid[])",
      [tenantId, scopedFactoryId, [
        olderPostedEqualExpiryLotId, newerPostedEqualExpiryLotId, earliestExpiryLotId,
      ]],
    );
    expect(provenance.rows).toHaveLength(3);
    const provenanceByLot = new Map(provenance.rows.map((row) => [row.lot_id, row]));
    const olderPosted = provenanceByLot.get(olderPostedEqualExpiryLotId);
    const newerPosted = provenanceByLot.get(newerPostedEqualExpiryLotId);
    const earliest = provenanceByLot.get(earliestExpiryLotId);
    expect(olderPosted).toBeDefined();
    expect(newerPosted).toBeDefined();
    expect(earliest).toBeDefined();
    expect(provenance.rows.every((row) =>
      row.receipt_status === 'POSTED' && row.accepted_quantity === '3.0000' &&
      row.supplier_id === supplier.id && row.unit_goods_receipt_id === row.receipt_id,
    )).toBe(true);
    expect(olderPosted?.receipt_id).toBe(olderPostedReceipt.receiptId);
    expect(newerPosted?.receipt_id).toBe(newerPostedReceipt.receiptId);
    expect(earliest?.receipt_id).toBe(earliestExpiryReceipt.receiptId);
    expect(olderPosted?.expires_at).toBe(sharedExpiry);
    expect(newerPosted?.expires_at).toBe(sharedExpiry);
    expect(earliest?.expires_at).toBe(earlierExpiry);
    expect(new Date(olderPosted!.posted_at).getTime())
      .toBeLessThan(new Date(newerPosted!.posted_at).getTime());
    expect(new Date(olderPosted!.received_at).getTime())
      .toBeGreaterThan(new Date(newerPosted!.received_at).getTime());
    expect(new Date(olderPosted!.identity_created_at).getTime())
      .toBeGreaterThan(new Date(newerPosted!.identity_created_at).getTime());
    expect(new Date(olderPosted!.effective_received_at).getTime())
      .toBeLessThan(new Date(newerPosted!.effective_received_at).getTime());
    expect(new Date(earliest!.posted_at).getTime())
      .toBeGreaterThan(new Date(newerPosted!.posted_at).getTime());
    expect(new Date(earliest!.received_at).getTime())
      .toBeLessThan(new Date(newerPosted!.received_at).getTime());

    const warehouse = await locationService.createLocation(
      TEST_USER_ID, tenantId, scopedFactoryId,
      { location_code: 'WP02-SETTINGS-FEFO-GRN-WH-' + token,
        name: 'Traceability-settings FEFO posted-GRN warehouse', location_type: 'WAREHOUSE' } as never,
      null, randomUUID(),
    );
    const bin = await locationService.createLocation(
      TEST_USER_ID, tenantId, scopedFactoryId,
      { location_code: 'WP02-SETTINGS-FEFO-GRN-BIN-' + token,
        name: 'Traceability-settings FEFO posted-GRN picking BIN', location_type: 'BIN',
        parent_location_id: warehouse.id } as never,
      null, randomUUID(),
    );
    locationIds.push(warehouse.id, bin.id);

    for (const lotId of [
      newerPostedEqualExpiryLotId, olderPostedEqualExpiryLotId, earliestExpiryLotId,
    ]) {
      await locationService.transferStock(
        TEST_USER_ID, tenantId, scopedFactoryId, itemId,
        { movement_purpose: 'PUT_AWAY', source_location_id: defaultLocationId,
          destination_location_id: bin.id, traceability_unit_id: lotId, quantity: 3 } as never,
        'wp02-settings-fefo-grn-putaway-' + lotId,
        null, randomUUID(),
      );
    }

    const reserve = (key: string) => service.createReservation(
      TEST_USER_ID, tenantId, scopedFactoryId, itemId,
      { quantity: 5, location_id: bin.id } as CreateInventoryReservationDto,
      key, randomUUID(), randomUUID(),
    );
    const competing = await Promise.allSettled([
      reserve('wp02-settings-fefo-grn-contender-a-' + token),
      reserve('wp02-settings-fefo-grn-contender-b-' + token),
    ]);
    expect(competing.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(competing.filter((result) => result.status === 'rejected')).toHaveLength(1);
    const rejected = competing.find(
      (result): result is PromiseRejectedResult => result.status === 'rejected',
    );
    expect(String(rejected?.reason?.message ?? rejected?.reason))
      .toContain('Insufficient eligible FEFO lot/serial stock');

    const reservations = await adminPool.query<{ id: string; quantity: string; status: string }>(
      "SELECT id::text AS id, quantity::text AS quantity, status FROM inventory_reservations " +
      "WHERE tenant_id=$1 AND factory_id=$2 AND item_id=$3 ORDER BY created_at, id",
      [tenantId, scopedFactoryId, itemId],
    );
    expect(reservations.rows).toHaveLength(1);
    expect(reservations.rows[0]).toMatchObject({ quantity: '5.0000', status: 'RESERVED' });

    const allocations = await adminPool.query<{
      traceability_unit_id: string; allocation_sequence: number; allocated_quantity: string;
      expires_at: string; posted_at: string; effective_received_at: string;
    }>(
      "SELECT a.traceability_unit_id::text AS traceability_unit_id, " +
      "a.allocation_sequence::int AS allocation_sequence, a.allocated_quantity::text AS allocated_quantity, " +
      "tu.expires_at::text AS expires_at, gr.posted_at::text AS posted_at, " +
      "COALESCE(gr.posted_at, gr.received_at, tu.allocation_received_at_override, tu.created_at)::text AS effective_received_at " +
      "FROM inventory_reservation_traceability_allocations a " +
      "JOIN traceability_units tu ON tu.id=a.traceability_unit_id " +
      " AND tu.tenant_id=a.tenant_id AND tu.factory_id=a.factory_id " +
      "JOIN goods_receipt_lines gl ON gl.id=tu.goods_receipt_line_id " +
      " AND gl.tenant_id=tu.tenant_id AND gl.factory_id=tu.factory_id " +
      "JOIN goods_receipts gr ON gr.id=tu.goods_receipt_id AND gr.id=gl.goods_receipt_id " +
      " AND gr.tenant_id=gl.tenant_id AND gr.factory_id=gl.factory_id " +
      "WHERE a.tenant_id=$1 AND a.factory_id=$2 AND a.item_id=$3 AND a.reservation_id=$4 " +
      "ORDER BY a.allocation_sequence",
      [tenantId, scopedFactoryId, itemId, reservations.rows[0]!.id],
    );
    expect(allocations.rows).toHaveLength(2);
    expect(allocations.rows.map((row) => row.traceability_unit_id))
      .toEqual([earliestExpiryLotId, olderPostedEqualExpiryLotId]);
    expect(allocations.rows.map((row) => row.allocation_sequence)).toEqual([1, 2]);
    expect(allocations.rows.map((row) => row.allocated_quantity)).toEqual(['3.0000', '2.0000']);
    expect(allocations.rows.map((row) => row.expires_at)).toEqual([earlierExpiry, sharedExpiry]);
    expect(new Date(allocations.rows[0]!.posted_at).getTime())
      .toBeGreaterThan(new Date(allocations.rows[1]!.posted_at).getTime());
    expect(new Date(allocations.rows[1]!.effective_received_at).getTime())
      .toBeLessThan(new Date(newerPosted!.effective_received_at).getTime());

    const lotBalances = await adminPool.query<{
      traceability_unit_id: string; quantity_on_hand: string; quantity_reserved: string;
    }>(
      "SELECT traceability_unit_id::text AS traceability_unit_id, " +
      "quantity_on_hand::text AS quantity_on_hand, quantity_reserved::text AS quantity_reserved " +
      "FROM inventory_traceability_location_balances " +
      "WHERE tenant_id=$1 AND factory_id=$2 AND item_id=$3 AND location_id=$4",
      [tenantId, scopedFactoryId, itemId, bin.id],
    );
    expect(lotBalances.rows).toHaveLength(3);
    expect(lotBalances.rows).toEqual(expect.arrayContaining([
      { traceability_unit_id: earliestExpiryLotId, quantity_on_hand: '3.0000', quantity_reserved: '3.0000' },
      { traceability_unit_id: olderPostedEqualExpiryLotId, quantity_on_hand: '3.0000', quantity_reserved: '2.0000' },
      { traceability_unit_id: newerPostedEqualExpiryLotId, quantity_on_hand: '3.0000', quantity_reserved: '0.0000' },
    ]));

    const balances = await adminPool.query<{
      stock_on_hand: string; stock_reserved: string; bin_on_hand: string; bin_reserved: string;
    }>(
      "SELECT s.quantity_on_hand::text AS stock_on_hand, s.quantity_reserved::text AS stock_reserved, " +
      "b.quantity_on_hand::text AS bin_on_hand, b.quantity_reserved::text AS bin_reserved " +
      "FROM inventory_stock_balances s JOIN inventory_location_balances b " +
      "ON b.tenant_id=s.tenant_id AND b.factory_id=s.factory_id AND b.item_id=s.item_id " +
      "WHERE s.tenant_id=$1 AND s.factory_id=$2 AND s.item_id=$3 AND b.location_id=$4",
      [tenantId, scopedFactoryId, itemId, bin.id],
    );
    expect(balances.rows).toEqual([{
      stock_on_hand: '9.0000', stock_reserved: '5.0000',
      bin_on_hand: '9.0000', bin_reserved: '5.0000',
    }]);
  }, 30000);
});
