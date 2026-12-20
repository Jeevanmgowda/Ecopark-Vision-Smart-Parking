import type { ParkingSlot, Point } from '../types/simulation';

export const CANVAS_WIDTH = 960;
export const CANVAS_HEIGHT = 580;

// Key road coordinates
export const ENTRY_SPINE_X = 76;
export const EXIT_SPINE_X = 886;
export const ENTRY_GATE_Y = 486;
export const EXIT_GATE_Y = 58;

export const TOP_AISLE_Y = 152;
export const BOTTOM_AISLE_Y = 418;

// 4 rows of 6 slots = 24 slots
const ROW_CONFIGS: Array<{
  zone: 'A' | 'B' | 'C' | 'D';
  rowIndex: number;
  y: number;
  aisleY: number;
  pullDirection: 'up' | 'down';
}> = [
  { zone: 'D', rowIndex: 0, y: 30, aisleY: TOP_AISLE_Y, pullDirection: 'up' },
  { zone: 'C', rowIndex: 1, y: 192, aisleY: TOP_AISLE_Y, pullDirection: 'down' },
  { zone: 'B', rowIndex: 2, y: 298, aisleY: BOTTOM_AISLE_Y, pullDirection: 'up' },
  { zone: 'A', rowIndex: 3, y: 458, aisleY: BOTTOM_AISLE_Y, pullDirection: 'down' },
];

export const SLOT_W = 102;
export const SLOT_H = 82;
export const SLOT_GAP_X = 10;
export const SLOT_START_X = 154;

export function createInitialSlots(): ParkingSlot[] {
  const slots: ParkingSlot[] = [];

  for (const row of ROW_CONFIGS) {
    for (let col = 0; col < 6; col++) {
      const x = SLOT_START_X + col * (SLOT_W + SLOT_GAP_X);
      const y = row.y;
      const cx = x + SLOT_W / 2;
      const cy = y + SLOT_H / 2;

      const verticalToAisle = Math.abs(ENTRY_GATE_Y - row.aisleY);
      const horizontalAlongAisle = Math.abs(cx - ENTRY_SPINE_X);
      const pullInDist = Math.abs(cy - row.aisleY);
      const totalPx = verticalToAisle + horizontalAlongAisle + pullInDist;
      const distanceMeters = Math.round((totalPx / 14) * 10) / 10;

      const num = String(col + 1).padStart(2, '0');
      slots.push({
        id: `${row.zone}-${num}`,
        zone: row.zone,
        rowIndex: row.rowIndex,
        colIndex: col,
        x,
        y,
        w: SLOT_W,
        h: SLOT_H,
        cx,
        cy,
        aisleY: row.aisleY,
        pullDirection: row.pullDirection,
        distanceMeters,
        currentIoU: 0,
        temporalTimer: 0,
        emptyTimer: 0,
        state: 'available',
        detectedConfidence: 0,
        detectedClass: null,
        legacyOccupied: false,
        legacyAnomaly: 'none',
        legacyBrightnessDelta: 0,
        reservedByVehicleId: null,
        occupyingVehicleId: null,
        occupiedSince: null,
      });
    }
  }

  return slots.sort((a, b) => {
    const order = { A: 0, B: 1, C: 2, D: 3 };
    if (order[a.zone] !== order[b.zone]) return order[a.zone] - order[b.zone];
    return a.colIndex - b.colIndex;
  });
}

/**
 * Smooth collision-free entry waypoints from Entry Gate to target bay
 */
export function buildEntryPathToSlot(slot: ParkingSlot): Point[] {
  const aisleEntryX = ENTRY_SPINE_X + 30;
  const approachX = Math.max(aisleEntryX + 12, slot.cx - 28);

  return [
    { x: ENTRY_SPINE_X, y: 565 },
    { x: ENTRY_SPINE_X, y: ENTRY_GATE_Y + 6 },
    { x: ENTRY_SPINE_X, y: slot.aisleY + 26 },
    { x: aisleEntryX, y: slot.aisleY },
    { x: approachX, y: slot.aisleY },
    { x: slot.cx - 4, y: slot.aisleY + (slot.pullDirection === 'down' ? 20 : -20) },
    { x: slot.cx, y: slot.cy },
  ];
}

/**
 * Glowing shortest-path guidance polyline from Entry Gate to Nearest Bay
 */
export function buildGuidancePolyline(slot: ParkingSlot): Point[] {
  return [
    { x: ENTRY_SPINE_X, y: ENTRY_GATE_Y },
    { x: ENTRY_SPINE_X, y: slot.aisleY },
    { x: slot.cx, y: slot.aisleY },
    { x: slot.cx, y: slot.cy },
  ];
}

/**
 * Realistic curved reverse-out & smooth forward exit to top-right Exit Gate & off-screen
 */
export function buildExitPathFromSlot(slot: ParkingSlot): Point[] {
  const pullOutY = slot.aisleY;
  // Slightly swing tail west while backing into aisle so nose smoothly points east!
  const reverseEndX = Math.max(ENTRY_SPINE_X + 44, slot.cx - 14);
  const forwardX = Math.min(slot.cx + 46, EXIT_SPINE_X - 44);

  return [
    // WP 0: Back straight halfway out of bay (clears neighboring parked cars completely!)
    { x: slot.cx, y: slot.cy + (slot.pullDirection === 'down' ? -44 : 44) },
    // WP 1: Complete curved reverse onto exact aisle centerline facing East
    { x: reverseEndX, y: pullOutY },
    // WP 2: Accelerate smoothly East along aisle
    { x: forwardX, y: pullOutY },
    // WP 3: Approach right exit spine corner
    { x: EXIT_SPINE_X - 24, y: pullOutY },
    // WP 4: Smooth 90-degree curve North onto Right Exit Spine
    { x: EXIT_SPINE_X, y: pullOutY - 24 },
    // WP 5: Drive straight through top-right Exit Gate barrier
    { x: EXIT_SPINE_X, y: EXIT_GATE_Y },
    // WP 6: Exit completely off-screen & despawn
    { x: EXIT_SPINE_X, y: -75 },
  ];
}
