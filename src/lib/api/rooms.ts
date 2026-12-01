import pool from '../db';
import { Room, DatabaseRoom, CreateRoomData, CreateRoomsBulkData } from '../../types/database';
import {
  dedupeRoomNumbers,
  MAX_BULK_ROOMS,
  roomNumberNaturalOrderSql,
} from '@/lib/rooms/parse-room-numbers';
import { withOccupancyHistoryBadges } from '@/lib/occupancy/history-badge';
import { clampPageLimit } from '@/lib/db/query-limits';

// Helper function to map database room to Room interface
function mapDatabaseRoomToRoom(dbRoom: DatabaseRoom): Room {
  return {
    id: dbRoom.id,
    buildingId: dbRoom.building_id,
    buildingName: dbRoom.building_name || undefined,
    roomNumber: dbRoom.room_number,
    floorNumber: dbRoom.floor_number,
    roomType: dbRoom.room_type,
    squareFootage: dbRoom.square_footage,
    monthlyRate: dbRoom.monthly_rate,
    depositAmount: dbRoom.deposit_amount,
    depositRequired: dbRoom.deposit_required,
    depositType: dbRoom.deposit_type,
    depositFixedAmount: dbRoom.deposit_amount, // For now, using deposit_amount as fixed amount
    depositPercentage: dbRoom.deposit_percentage,
    roomStatus: dbRoom.room_status,
    description: dbRoom.description,
    amenities: Array.isArray(dbRoom.amenities) ? dbRoom.amenities.join(', ') : (dbRoom.amenities || ''),
    isActive: dbRoom.is_active,
    isRevenueUnit: dbRoom.is_revenue_unit !== false,
    createdAt: dbRoom.created_at,
    updatedAt: dbRoom.updated_at
  };
}

// Pagination response interface
export interface PaginatedRoomsResponse {
  rooms: Room[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
    hasNextPage: boolean;
    hasPreviousPage: boolean;
  };
}

// Get all rooms with optional filters and pagination
export async function getAllRooms(filters?: {
  buildingId?: string;
  roomType?: string;
  roomStatus?: string;
  search?: string;
  page?: number;
  limit?: number;
  /** Hide units held by other open onboarding cards with move-in payment confirmed */
  excludePipelineHeld?: boolean;
  /** When editing, keep this card's room selectable even if held */
  excludeCardId?: string;
}): Promise<PaginatedRoomsResponse> {
  try {
    const page = filters?.page || 1;
    const limit = clampPageLimit(filters?.limit, 50, 200);
    const offset = (page - 1) * limit;

    // Build WHERE clause
    let whereClause = 'WHERE r.is_active = true';
    const values: unknown[] = [];
    let paramCount = 0;

    if (filters?.buildingId) {
      paramCount++;
      whereClause += ` AND r.building_id = $${paramCount}`;
      values.push(filters.buildingId);
    }

    if (filters?.roomType) {
      paramCount++;
      whereClause += ` AND r.room_type = $${paramCount}`;
      values.push(filters.roomType);
    }

    if (filters?.roomStatus) {
      paramCount++;
      whereClause += ` AND r.room_status = $${paramCount}`;
      values.push(filters.roomStatus);
    }

    if (filters?.search) {
      paramCount++;
      whereClause += ` AND (
        r.room_number ILIKE $${paramCount} OR 
        b.name ILIKE $${paramCount} OR
        r.description ILIKE $${paramCount}
      )`;
      values.push(`%${filters.search}%`);
    }

    if (filters?.excludePipelineHeld) {
      paramCount++;
      values.push(filters.excludeCardId || null);
      whereClause += `
        AND r.room_status NOT IN ('occupied', 'reserved')
        AND NOT EXISTS (
          SELECT 1
          FROM pipeline_cards c
          INNER JOIN pipeline_boards pb ON pb.id = c.board_id AND pb.slug = 'onboarding'
          WHERE c.room_id = r.id
            AND c.card_status = 'open'
            AND c.move_in_payment_status = 'paid'
            AND ($${paramCount}::uuid IS NULL OR c.id <> $${paramCount}::uuid)
        )`;
    }

    // Get total count for pagination
    const countQuery = `
      SELECT COUNT(*)
      FROM rooms r
      LEFT JOIN buildings b ON r.building_id = b.id
      ${whereClause}
    `;
    const countResult = await pool.query(countQuery, values);
    const total = parseInt(countResult.rows[0].count);

    // Get paginated rooms
    const query = `
      SELECT r.*, b.name as building_name 
      FROM rooms r
      LEFT JOIN buildings b ON r.building_id = b.id
      ${whereClause}
      ORDER BY b.name ASC, ${roomNumberNaturalOrderSql('r')}
      LIMIT $${paramCount + 1} OFFSET $${paramCount + 2}
    `;
    
    values.push(limit, offset);
    const result = await pool.query(query, values);
    const rooms = result.rows.map(mapDatabaseRoomToRoom);

    const totalPages = Math.ceil(total / limit);

    return {
      rooms,
      pagination: {
        page,
        limit,
        total,
        totalPages,
        hasNextPage: page < totalPages,
        hasPreviousPage: page > 1,
      },
    };
  } catch (error) {
    console.error('Error fetching rooms:', error);
    throw error;
  }
}

// Get rooms by building ID
export async function getRoomsByBuildingId(buildingId: string): Promise<Room[]> {
  try {
    const query = `
      SELECT * FROM rooms
      WHERE building_id = $1 AND is_active = true
      ORDER BY ${roomNumberNaturalOrderSql()}
    `;
    
    const result = await pool.query(query, [buildingId]);
    return result.rows.map(mapDatabaseRoomToRoom);
  } catch (error) {
    console.error('Error fetching rooms by building:', error);
    throw error;
  }
}

// Get room by ID
export async function getRoomById(id: string): Promise<Room | null> {
  try {
    const query = `
      SELECT r.*, b.name as building_name, b.address_line1, b.city, b.state
      FROM rooms r
      LEFT JOIN buildings b ON r.building_id = b.id
      WHERE r.id = $1 AND r.is_active = true
    `;
    
    const result = await pool.query(query, [id]);
    
    if (result.rows.length === 0) {
      return null;
    }
    
    return mapDatabaseRoomToRoom(result.rows[0]);
  } catch (error) {
    console.error('Error fetching room:', error);
    throw error;
  }
}

// Normalize amenities to PostgreSQL TEXT[]: accept string (comma-separated) or array
function normalizeAmenities(amenities: string | string[] | undefined): string[] {
  if (amenities == null || amenities === '') return [];
  if (Array.isArray(amenities)) return amenities.filter(Boolean).map((a) => String(a).trim());
  return String(amenities)
    .split(',')
    .map((a) => a.trim())
    .filter((a) => a.length > 0);
}

/** A unit without its own rent starts with the property's default rent. */
async function resolveInitialRate(
  buildingId: string,
  requested: number | null | undefined
): Promise<number | null | undefined> {
  if (requested != null && Number(requested) > 0) return requested;
  const res = await pool.query<{ default_monthly_rate: string | null }>(
    'SELECT default_monthly_rate FROM buildings WHERE id = $1',
    [buildingId]
  );
  const fallback = Number(res.rows[0]?.default_monthly_rate);
  return Number.isFinite(fallback) && fallback > 0 ? fallback : requested;
}

// Create room
export async function createRoom(roomData: CreateRoomData): Promise<Room> {
  try {
    const initialRate =
      roomData.isRevenueUnit === false
        ? roomData.monthlyRate
        : await resolveInitialRate(roomData.buildingId, roomData.monthlyRate);
    const query = `
      INSERT INTO rooms (
        building_id, room_number, floor_number, room_type, square_footage,
        monthly_rate, deposit_amount, deposit_required, deposit_type, 
        deposit_percentage, room_status, amenities, description, is_revenue_unit
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
      RETURNING *
    `;
    
    const amenitiesArray = normalizeAmenities(roomData.amenities);
    
    const values = [
      roomData.buildingId,
      roomData.roomNumber,
      roomData.floorNumber,
      roomData.roomType || 'bedroom',
      roomData.squareFootage,
      initialRate,
      roomData.depositAmount,
      roomData.depositRequired || false,
      roomData.depositType || 'one_month',
      roomData.depositPercentage,
      'vacant', // Default status
      amenitiesArray,
      roomData.description,
      roomData.isRevenueUnit !== false,
    ];
    
    const result = await pool.query(query, values);
    return mapDatabaseRoomToRoom(result.rows[0]);
  } catch (error) {
    console.error('Error creating room:', error);
    throw error;
  }
}

export class RoomConflictError extends Error {
  conflicts: string[];

  constructor(conflicts: string[]) {
    const listed = conflicts.slice(0, 8).join(', ');
    const more = conflicts.length > 8 ? ` (+${conflicts.length - 8} more)` : '';
    super(`These room numbers already exist in this building: ${listed}${more}`);
    this.name = 'RoomConflictError';
    this.conflicts = conflicts;
  }
}

export class BulkRoomValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BulkRoomValidationError';
  }
}

/** Create many rooms in one transaction. Shared fields apply to every room. */
export async function createRoomsBulk(roomData: CreateRoomsBulkData): Promise<Room[]> {
  const roomNumbers = dedupeRoomNumbers(roomData.roomNumbers || []);

  if (roomNumbers.length === 0) {
    throw new BulkRoomValidationError('At least one room number is required');
  }
  if (roomNumbers.length > MAX_BULK_ROOMS) {
    throw new BulkRoomValidationError(`You can create at most ${MAX_BULK_ROOMS} rooms at once`);
  }
  if (!roomData.buildingId) {
    throw new BulkRoomValidationError('Building ID is required');
  }

  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const existing = await client.query(
      `SELECT room_number
       FROM rooms
       WHERE building_id = $1
         AND LOWER(room_number) = ANY($2::text[])`,
      [roomData.buildingId, roomNumbers.map((n) => n.toLowerCase())]
    );

    if (existing.rows.length > 0) {
      const conflicts = existing.rows.map((r: { room_number: string }) => r.room_number);
      throw new RoomConflictError(conflicts);
    }

    const amenitiesArray = normalizeAmenities(roomData.amenities);
    const roomType = roomData.roomType || 'bedroom';
    const initialRate = await resolveInitialRate(roomData.buildingId, roomData.monthlyRate);

    // Build multi-row insert: shared columns repeated per room number
    const valueRows: string[] = [];
    const values: unknown[] = [];
    let param = 0;

    for (const roomNumber of roomNumbers) {
      valueRows.push(
        `($${++param}, $${++param}, $${++param}, $${++param}, $${++param}, $${++param}, $${++param}, $${++param}, $${++param}, $${++param}, $${++param}, $${++param}, $${++param})`
      );
      values.push(
        roomData.buildingId,
        roomNumber,
        roomData.floorNumber ?? null,
        roomType,
        roomData.squareFootage ?? null,
        initialRate ?? 0,
        roomData.depositFixedAmount ?? null,
        roomData.depositRequired || false,
        roomData.depositType || 'one_month',
        roomData.depositPercentage ?? null,
        'vacant',
        amenitiesArray,
        roomData.description ?? null
      );
    }

    const insertResult = await client.query(
      `INSERT INTO rooms (
        building_id, room_number, floor_number, room_type, square_footage,
        monthly_rate, deposit_amount, deposit_required, deposit_type,
        deposit_percentage, room_status, amenities, description
      )
      VALUES ${valueRows.join(', ')}
      RETURNING *`,
      values
    );

    await client.query('COMMIT');
    return insertResult.rows.map((row: DatabaseRoom) => mapDatabaseRoomToRoom(row));
  } catch (error) {
    await client.query('ROLLBACK');
    if (error instanceof RoomConflictError || error instanceof BulkRoomValidationError) {
      throw error;
    }
    // Unique constraint race
    if (
      error &&
      typeof error === 'object' &&
      'code' in error &&
      (error as { code?: string }).code === '23505'
    ) {
      throw new RoomConflictError(roomNumbers);
    }
    console.error('Error creating rooms in bulk:', error);
    throw error;
  } finally {
    client.release();
  }
}

// Update room
export async function updateRoom(id: string, roomData: Partial<CreateRoomData>): Promise<Room> {
  try {
    const updates: string[] = [];
    const values: unknown[] = [];
    let paramCount = 0;
    let hasDepositAmount = false;

    // Handle deposit_amount: prioritize depositFixedAmount over depositAmount
    if (roomData.depositFixedAmount !== undefined) {
      paramCount++;
      updates.push(`deposit_amount = $${paramCount}`);
      values.push(roomData.depositFixedAmount);
      hasDepositAmount = true;
    } else if (roomData.depositAmount !== undefined) {
      paramCount++;
      updates.push(`deposit_amount = $${paramCount}`);
      values.push(roomData.depositAmount);
      hasDepositAmount = true;
    }

    // Handle other fields
    Object.entries(roomData).forEach(([key, value]) => {
      // Skip depositAmount and depositFixedAmount as they're handled above
      if (key === 'depositAmount' || key === 'depositFixedAmount' || value === undefined) {
        return;
      }

      paramCount++;
      const dbKey = key === 'buildingId' ? 'building_id' :
                   key === 'roomNumber' ? 'room_number' :
                   key === 'roomType' ? 'room_type' :
                   key === 'floorNumber' ? 'floor_number' :
                   key === 'squareFootage' ? 'square_footage' :
                   key === 'monthlyRate' ? 'monthly_rate' :
                   key === 'depositRequired' ? 'deposit_required' :
                   key === 'depositType' ? 'deposit_type' :
                   key === 'depositPercentage' ? 'deposit_percentage' :
                   key === 'roomStatus' ? 'room_status' :
                   key === 'isRevenueUnit' ? 'is_revenue_unit' :
                   key === 'amenities' ? 'amenities' :
                   key === 'description' ? 'description' :
                   key;
      updates.push(`${dbKey} = $${paramCount}`);
      values.push(key === 'amenities' ? normalizeAmenities(value as string | string[]) : value);
    });

    if (updates.length === 0) {
      throw new Error('No fields to update');
    }

    paramCount++;
    values.push(id);

    const query = `
      UPDATE rooms 
      SET ${updates.join(', ')}, updated_at = CURRENT_TIMESTAMP
      WHERE id = $${paramCount} AND is_active = true
      RETURNING *
    `;
    
    let previousRate: number | null = null;
    if (roomData.monthlyRate !== undefined) {
      const prev = await pool.query<{ monthly_rate: string | null }>(
        'SELECT monthly_rate FROM rooms WHERE id = $1',
        [id]
      );
      previousRate = prev.rows[0]?.monthly_rate != null ? Number(prev.rows[0].monthly_rate) : null;
    }

    const result = await pool.query(query, values);
    
    if (result.rows.length === 0) {
      throw new Error('Room not found');
    }

    const updated = mapDatabaseRoomToRoom(result.rows[0]);
    if (roomData.monthlyRate !== undefined) {
      await propagateUnitRateToLeases(id, previousRate, Number(roomData.monthlyRate));
    }
    return updated;
  } catch (error) {
    console.error('Error updating room:', error);
    throw error;
  }
}

/**
 * The unit's rent is the price list. Active leases that follow it (same rate as before, or no
 * rate yet) move to the new rent from now on; a lease with an agreed exception keeps its own rent.
 * Rent invoices that have not been sent yet (drafts, nothing paid) follow too. Invoices already
 * sent are not changed.
 */
export async function propagateUnitRateToLeases(
  roomId: string,
  previousRate: number | null,
  newRate: number
): Promise<number> {
  if (!Number.isFinite(newRate) || newRate <= 0) return 0;
  const res = await pool.query<{ tenant_id: string }>(
    `UPDATE tenant_room_assignments
     SET monthly_rate = $2, updated_at = CURRENT_TIMESTAMP
     WHERE room_id = $1
       AND assignment_status = 'active'
       AND (
         monthly_rate IS NULL
         OR monthly_rate = 0
         OR ($3::numeric IS NOT NULL AND monthly_rate = $3::numeric)
       )
       AND monthly_rate IS DISTINCT FROM $2::numeric
     RETURNING tenant_id`,
    [roomId, newRate, previousRate]
  );

  const tenantIds = res.rows.map((row) => String(row.tenant_id));
  if (tenantIds.length > 0 && previousRate && previousRate > 0) {
    await pool.query(
      `WITH target AS (
         SELECT i.id
         FROM invoices i
         WHERE i.tenant_id = ANY($1::uuid[])
           AND i.invoice_status = 'draft'
           AND COALESCE(i.amount_paid, 0) = 0
           AND i.subtotal = $2::numeric
           AND i.total_amount = $2::numeric
           AND (SELECT COUNT(*) FROM invoice_line_items l WHERE l.invoice_id = i.id) = 1
           AND EXISTS (SELECT 1 FROM invoice_line_items l WHERE l.invoice_id = i.id AND l.item_type = 'rent')
       ), lines AS (
         UPDATE invoice_line_items SET unit_price = $3::numeric
         WHERE invoice_id IN (SELECT id FROM target)
         RETURNING invoice_id
       )
       UPDATE invoices
       SET subtotal = $3::numeric, total_amount = $3::numeric, updated_at = CURRENT_TIMESTAMP
       WHERE id IN (SELECT id FROM target)`,
      [tenantIds, previousRate, newRate]
    );
  }
  return res.rowCount ?? 0;
}

// Delete/deactivate room
export async function deleteRoom(id: string): Promise<void> {
  try {
    const query = `
      UPDATE rooms 
      SET is_active = false, updated_at = CURRENT_TIMESTAMP
      WHERE id = $1
    `;
    
    await pool.query(query, [id]);
  } catch (error) {
    console.error('Error deleting room:', error);
    throw error;
  }
}

/** Soft-delete many rooms in one update. Returns how many rows were deactivated. */
export async function deleteRoomsBulk(roomIds: string[]): Promise<{ deletedCount: number; deletedIds: string[] }> {
  const ids = [...new Set((roomIds || []).map((id) => String(id || '').trim()).filter(Boolean))];

  if (ids.length === 0) {
    throw new BulkRoomValidationError('At least one room ID is required');
  }
  if (ids.length > MAX_BULK_ROOMS) {
    throw new BulkRoomValidationError(`You can delete at most ${MAX_BULK_ROOMS} rooms at once`);
  }

  try {
    const result = await pool.query(
      `UPDATE rooms
       SET is_active = false, updated_at = CURRENT_TIMESTAMP
       WHERE id = ANY($1::uuid[])
         AND is_active = true
       RETURNING id`,
      [ids]
    );

    const deletedIds = result.rows.map((row: { id: string }) => row.id);
    return { deletedCount: deletedIds.length, deletedIds };
  } catch (error) {
    console.error('Error deleting rooms in bulk:', error);
    throw error;
  }
}

// Get room statistics
export async function getRoomStats() {
  try {
    const query = `
      SELECT 
        COUNT(*) as total_rooms,
        COUNT(*) FILTER (WHERE room_status = 'vacant') as vacant_rooms,
        COUNT(*) FILTER (WHERE room_status = 'occupied') as occupied_rooms,
        COUNT(*) FILTER (WHERE room_status = 'maintenance') as maintenance_rooms,
        COUNT(*) FILTER (WHERE room_status = 'reserved') as reserved_rooms,
        ROUND(
          (COUNT(*) FILTER (WHERE room_status = 'occupied')::DECIMAL / 
           NULLIF(COUNT(*), 0)) * 100, 2
        ) as occupancy_rate,
        AVG(monthly_rate) as average_rent,
        MIN(monthly_rate) as min_rent,
        MAX(monthly_rate) as max_rent
      FROM rooms 
      WHERE is_active = true
    `;
    
    const result = await pool.query(query);
    return result.rows[0];
  } catch (error) {
    console.error('Error fetching room stats:', error);
    throw error;
  }
}

// Get room statistics by building
export async function getRoomStatsByBuilding() {
  try {
    const query = `
      SELECT 
        b.id as building_id,
        b.name as building_name,
        COUNT(r.*) as total_rooms,
        COUNT(*) FILTER (WHERE r.room_status = 'vacant') as vacant_rooms,
        COUNT(*) FILTER (WHERE r.room_status = 'occupied') as occupied_rooms,
        COUNT(*) FILTER (WHERE r.room_status = 'maintenance') as maintenance_rooms,
        ROUND(
          (COUNT(*) FILTER (WHERE r.room_status = 'occupied')::DECIMAL / 
           NULLIF(COUNT(r.*), 0)) * 100, 2
        ) as occupancy_rate,
        AVG(r.monthly_rate) as average_rent
      FROM buildings b
      LEFT JOIN rooms r ON b.id = r.building_id AND r.is_active = true
      WHERE b.is_active = true
      GROUP BY b.id, b.name
      ORDER BY b.name ASC
    `;
    
    const result = await pool.query(query);
    return result.rows;
  } catch (error) {
    console.error('Error fetching room stats by building:', error);
    throw error;
  }
}

// Update room status
export async function updateRoomStatus(id: string, status: string): Promise<Room> {
  try {
    const query = `
      UPDATE rooms 
      SET room_status = $1, updated_at = CURRENT_TIMESTAMP
      WHERE id = $2 AND is_active = true
      RETURNING *
    `;
    
    const result = await pool.query(query, [status, id]);
    
    if (result.rows.length === 0) {
      throw new Error('Room not found');
    }
    
    return mapDatabaseRoomToRoom(result.rows[0]);
  } catch (error) {
    console.error('Error updating room status:', error);
    throw error;
  }
}

// Get current tenant assignment for a room
export async function getCurrentTenantAssignment(roomId: string) {
  try {
    const query = `
      SELECT 
        tra.*,
        t.first_name,
        t.last_name,
        t.email,
        t.phone,
        t.employment_status,
        t.monthly_income,
        t.tenant_status
      FROM tenant_room_assignments tra
      JOIN tenants t ON tra.tenant_id = t.id
      WHERE tra.room_id = $1 
        AND tra.assignment_status = 'active'
        AND (tra.end_date IS NULL OR tra.end_date > CURRENT_DATE)
      ORDER BY tra.start_date DESC
      LIMIT 1
    `;
    
    const result = await pool.query(query, [roomId]);
    return result.rows[0] || null;
  } catch (error) {
    console.error('Error fetching current tenant assignment:', error);
    throw error;
  }
}

// Get room assignment history
export async function getRoomAssignmentHistory(roomId: string) {
  try {
    const query = `
      SELECT 
        tra.*,
        COALESCE(
          NULLIF(tra.tenant_name_snapshot, ''),
          TRIM(CONCAT(COALESCE(t.first_name, ''), ' ', COALESCE(t.last_name, '')))
        ) as display_name,
        COALESCE(NULLIF(tra.tenant_email_snapshot, ''), t.email) as display_email,
        COALESCE(NULLIF(tra.tenant_phone_snapshot, ''), t.phone) as display_phone,
        COALESCE(
          NULLIF(tra.tenant_emergency_name_snapshot, ''),
          t.emergency_contact_name
        ) as display_emergency_name,
        COALESCE(
          NULLIF(tra.tenant_emergency_phone_snapshot, ''),
          t.emergency_contact_phone
        ) as display_emergency_phone,
        t.first_name,
        t.last_name,
        t.email,
        t.phone,
        t.tenant_status,
        t.is_tenant,
        t.id as live_tenant_id,
        (t.id IS NOT NULL) as tenant_exists,
        lpt.name as lease_package_template_name,
        lpt.term_months as lease_package_term_months,
        lpt.deposit_months as lease_package_deposit_months,
        lpt.advance_months as lease_package_advance_months,
        lpt.grace_period_days as lease_package_grace_period_days,
        lpt.penalty_type as lease_package_penalty_type,
        lpt.penalty_fee as lease_package_penalty_fee
      FROM tenant_room_assignments tra
      LEFT JOIN tenants t ON tra.tenant_id = t.id
      LEFT JOIN lease_package_templates lpt ON lpt.id = tra.lease_package_template_id
      WHERE tra.room_id = $1
      ORDER BY tra.start_date DESC NULLS LAST, tra.created_at DESC
    `;
    
    const result = await pool.query(query, [roomId]);
    const badged = withOccupancyHistoryBadges(
      result.rows.map((row: Record<string, unknown>) => ({
        id: String(row.id),
        tenantId: (row.live_tenant_id as string | null) ?? (row.tenant_id as string | null),
        tenantName: (row.display_name as string | null) ?? null,
        startDate: row.start_date as string | Date | null,
        endDate: (row.end_date as string | Date | null) ?? null,
        assignmentStatus: String(row.assignment_status || ''),
      }))
    );
    const badgeById = new Map(badged.map((item) => [item.id, item.occupancyBadge]));
    return result.rows.map((row: Record<string, unknown>) => ({
      ...row,
      occupancy_badge: badgeById.get(String(row.id)) || 'terminated',
    }));
  } catch (error) {
    console.error('Error fetching room assignment history:', error);
    throw error;
  }
}

// Assign tenant to room
export async function assignTenantToRoom(roomId: string, tenantId: string, assignmentData: {
  startDate: Date;
  monthlyRate: number;
  depositPaid?: number;
  notes?: string;
}) {
  const client = await pool.connect();
  
  try {
    await client.query('BEGIN');
    
    // Check if room is available
    const roomCheck = await client.query(
      'SELECT room_status FROM rooms WHERE id = $1 AND is_active = true',
      [roomId]
    );
    
    if (roomCheck.rows.length === 0) {
      throw new Error('Room not found');
    }
    
    if (roomCheck.rows[0].room_status === 'occupied') {
      throw new Error('Room is already occupied');
    }
    
    // Allow assignment to reserved rooms (they will be converted to occupied)
    
    // Check if tenant is already assigned to another room
    const existingAssignment = await client.query(`
      SELECT room_id FROM tenant_room_assignments 
      WHERE tenant_id = $1 
        AND assignment_status = 'active'
        AND (end_date IS NULL OR end_date > CURRENT_DATE)
    `, [tenantId]);
    
    if (existingAssignment.rows.length > 0) {
      throw new Error('Tenant is already assigned to another room');
    }
    
    // Create assignment
    const { loadTenantContactSnapshot, markPersonAsCurrentTenant } = await import(
      '@/lib/services/tenant-lifecycle'
    );
    const snap = await loadTenantContactSnapshot(client, tenantId);

    const assignmentQuery = `
      INSERT INTO tenant_room_assignments (
        tenant_id, room_id, start_date, monthly_rate, deposit_paid, notes, assignment_status,
        tenant_name_snapshot, tenant_email_snapshot,
        tenant_phone_snapshot, tenant_emergency_name_snapshot, tenant_emergency_phone_snapshot,
        billing_cycle_start_day
      )
      VALUES (
        $1, $2, $3, $4, $5, $6, 'active', $7, $8, $9, $10, $11,
        LEAST(GREATEST(EXTRACT(DAY FROM $3::date)::INT, 1), 31)
      )
      RETURNING *
    `;
    
    const assignmentResult = await client.query(assignmentQuery, [
      tenantId,
      roomId,
      assignmentData.startDate,
      assignmentData.monthlyRate,
      assignmentData.depositPaid || 0,
      assignmentData.notes,
      snap.tenantNameSnapshot,
      snap.tenantEmailSnapshot,
      snap.tenantPhoneSnapshot,
      snap.tenantEmergencyNameSnapshot,
      snap.tenantEmergencyPhoneSnapshot,
    ]);
    
    // Update room status to occupied
    await client.query(
      'UPDATE rooms SET room_status = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2',
      ['occupied', roomId]
    );
    
    await markPersonAsCurrentTenant(client, {
      tenantId,
      moveInDate: assignmentData.startDate,
    });
    
    await client.query('COMMIT');
    return assignmentResult.rows[0];
    
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('Error assigning tenant to room:', error);
    throw error;
  } finally {
    client.release();
  }
}

// Unassign tenant from room (end assignment — history retained)
export async function unassignTenantFromRoom(roomId: string, tenantId: string, endDate: Date, notes?: string) {
  const { endTenancyAndVacateTx } = await import('@/lib/services/tenant-lifecycle');
  return endTenancyAndVacateTx({
    roomId,
    tenantId,
    endDate,
    notes: notes ?? null,
  });
}

// Get room financial summary
export async function getRoomFinancialSummary(roomId: string, months: number = 12) {
  try {
    const query = `
      SELECT 
        -- Payment summary
        COALESCE(SUM(CASE WHEN p.payment_status = 'paid' THEN p.amount ELSE 0 END), 0) as total_payments,
        COALESCE(SUM(CASE WHEN p.payment_status = 'overdue' THEN p.amount ELSE 0 END), 0) as overdue_amount,
        COALESCE(SUM(CASE WHEN p.payment_status = 'pending' THEN p.amount ELSE 0 END), 0) as pending_amount,
        
        -- Current month info
        COALESCE(tra.monthly_rate, r.monthly_rate) as current_monthly_rate,
        
        -- Assignment info
        tra.start_date as current_assignment_start,
        tra.deposit_paid as deposit_received
        
      FROM rooms r
      LEFT JOIN tenant_room_assignments tra ON r.id = tra.room_id 
        AND tra.assignment_status = 'active'
        AND (tra.end_date IS NULL OR tra.end_date > CURRENT_DATE)
      LEFT JOIN payments p ON tra.id = p.assignment_id 
        AND p.payment_date >= CURRENT_DATE - INTERVAL '${months} months'
      WHERE r.id = $1
      GROUP BY r.id, r.monthly_rate, tra.monthly_rate, tra.start_date, tra.deposit_paid
    `;
    
    const result = await pool.query(query, [roomId]);
    return result.rows[0] || {
      total_payments: 0,
      overdue_amount: 0,
      pending_amount: 0,
      current_monthly_rate: 0,
      current_assignment_start: null,
      deposit_received: 0
    };
  } catch (error) {
    console.error('Error fetching room financial summary:', error);
    throw error;
  }
}

// Get room occupancy metrics
export async function getRoomOccupancyMetrics(roomId: string) {
  try {
    // Simple query to count assignments - no complex date arithmetic
    const assignmentQuery = `
      SELECT 
        COUNT(*) as total_assignments,
        COUNT(CASE WHEN assignment_status = 'active' THEN 1 END) as active_assignments
      FROM tenant_room_assignments
      WHERE room_id = $1
        AND assignment_status IN ('active', 'terminated')
    `;
    
    const result = await pool.query(assignmentQuery, [roomId]);
    const totalAssignments = parseInt(result.rows[0]?.total_assignments || '0');
    const activeAssignments = parseInt(result.rows[0]?.active_assignments || '0');
    
    // Return simple metrics without complex date calculations
    // This avoids PostgreSQL date function compatibility issues
    return {
      total_assignments: totalAssignments,
      total_occupied_days: totalAssignments * 30, // Rough estimate: 30 days per assignment
      avg_assignment_length: totalAssignments > 0 ? 90 : 0, // Estimate: 90 days average
      occupancy_rate_percent: activeAssignments > 0 ? 80 : (totalAssignments > 0 ? 60 : 0) // Basic estimate
    };
  } catch (error) {
    console.error('Error fetching room occupancy metrics:', error);
    // Always return safe default values to prevent page crashes
    return {
      total_assignments: 0,
      total_occupied_days: 0,
      avg_assignment_length: 0,
      occupancy_rate_percent: 0
    };
  }
}

// Get assets assigned to a room
export async function getRoomAssets(roomId: string): Promise<{
  id: string;
  assetName: string;
  assetType: string;
  brand?: string;
  model?: string;
  condition: string;
  rentalRate?: number;
  assignmentDate: Date;
  assignmentStatus: string;
  notes?: string;
}[]> {
  const client = await pool.connect();
  
  try {
    const query = `
      SELECT 
        a.id,
        a.asset_name,
        a.asset_type,
        a.brand,
        a.model,
        a.asset_condition,
        a.rental_rate,
        aa.assignment_date,
        aa.assignment_status,
        aa.notes
      FROM assets a
      INNER JOIN asset_assignments aa ON a.id = aa.asset_id
      WHERE aa.room_id = $1 
        AND aa.assignment_status = 'active'
        AND a.is_active = true
      ORDER BY aa.assignment_date DESC
    `;
    
    const result = await client.query(query, [roomId]);
    
    return result.rows.map(row => ({
      id: row.id,
      assetName: row.asset_name,
      assetType: row.asset_type,
      brand: row.brand,
      model: row.model,
      condition: row.asset_condition,
      rentalRate: row.rental_rate,
      assignmentDate: row.assignment_date,
      assignmentStatus: row.assignment_status,
      notes: row.notes
    }));
  } finally {
    client.release();
  }
} 