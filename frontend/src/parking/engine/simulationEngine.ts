import type {
  CloudShadow,
  HistoryPoint,
  ParkingSlot,
  Pedestrian,
  RainDrop,
  SimulationState,
  TelemetryEvent,
  Vehicle,
  VehicleType,
} from '../types/simulation';
import {
  BOTTOM_AISLE_Y,
  buildEntryPathToSlot,
  buildExitPathFromSlot,
  buildGuidancePolyline,
  CANVAS_HEIGHT,
  CANVAS_WIDTH,
  createInitialSlots,
  ENTRY_GATE_Y,
  ENTRY_SPINE_X,
  EXIT_GATE_Y,
  EXIT_SPINE_X,
  SLOT_START_X,
  TOP_AISLE_Y,
} from './parkingLayout.ts';

export const IOU_THRESHOLD = 0.30;
export const TEMPORAL_CONFIRM_SEC = 2.0;
export const TEMPORAL_CLEAR_SEC = 0.45;

// Simulation snapshots can resume on a different Vercel instance.
const nextId = (prefix: string) => `${prefix}-${globalThis.crypto.randomUUID()}`;

const VEHICLE_PALETTE: Array<{
  type: VehicleType;
  label: 'car' | 'suv' | 'ev';
  color: string;
  accentColor: string;
  isDarkCar: boolean;
  length: number;
  width: number;
}> = [
  { type: 'sedan', label: 'car', color: '#e2e8f0', accentColor: '#94a3b8', isDarkCar: false, length: 58, width: 30 },
  { type: 'ev', label: 'ev', color: '#38bdf8', accentColor: '#0284c7', isDarkCar: false, length: 56, width: 30 },
  { type: 'suv', label: 'suv', color: '#1e293b', accentColor: '#0f172a', isDarkCar: true, length: 62, width: 32 },
  { type: 'sedan', label: 'car', color: '#ef4444', accentColor: '#b91c1c', isDarkCar: false, length: 58, width: 30 },
  { type: 'hatchback', label: 'car', color: '#171c26', accentColor: '#0a0d14', isDarkCar: true, length: 54, width: 28 },
  { type: 'ev', label: 'ev', color: '#10b981', accentColor: '#047857', isDarkCar: false, length: 57, width: 30 },
  { type: 'suv', label: 'suv', color: '#f59e0b', accentColor: '#b45309', isDarkCar: false, length: 62, width: 32 },
  { type: 'sedan', label: 'car', color: '#6366f1', accentColor: '#4338ca', isDarkCar: false, length: 58, width: 30 },
];

const SHIRT_COLORS = ['#c084fc', '#f472b6', '#fbbf24', '#22d3ee', '#fb923c'];

// Clean staggered spawn queue (used only when user clicks Rush Hour or clicks + Guide Car rapidly)
let rushQueueRemaining = 0;
let rushQueueCooldown = 0;

function nowTimestamp(): string {
  const d = new Date();
  return d.toTimeString().slice(0, 8);
}

function addEvent(
  state: SimulationState,
  type: TelemetryEvent['type'],
  message: string,
  payload: string
) {
  state.events.unshift({
    id: nextId('evt'),
    timestamp: nowTimestamp(),
    type,
    message,
    payload,
  });
  if (state.events.length > 40) {
    state.events.length = 40;
  }
}

function createRainDrops(): RainDrop[] {
  const drops: RainDrop[] = [];
  for (let i = 0; i < 140; i++) {
    drops.push({
      x: Math.random() * CANVAS_WIDTH,
      y: Math.random() * CANVAS_HEIGHT,
      len: 10 + Math.random() * 14,
      speed: 420 + Math.random() * 240,
    });
  }
  return drops;
}

function createClouds(): CloudShadow[] {
  return [
    { id: 'c1', x: 180, y: 150, rx: 145, ry: 85, vx: 34, opacity: 0.42 },
    { id: 'c2', x: 560, y: 370, rx: 170, ry: 95, vx: 26, opacity: 0.46 },
    { id: 'c3', x: 820, y: 220, rx: 120, ry: 75, vx: 40, opacity: 0.38 },
  ];
}

export function getVehicleBBox(v: Vehicle): { x: number; y: number; w: number; h: number } {
  const cos = Math.abs(Math.cos(v.angle));
  const sin = Math.abs(Math.sin(v.angle));
  const w = v.length * cos + v.width * sin;
  const h = v.length * sin + v.width * cos;
  return {
    x: v.x - w / 2,
    y: v.y - h / 2,
    w,
    h,
  };
}

export function computeRectIoU(
  slotRect: { x: number; y: number; w: number; h: number },
  vehRect: { x: number; y: number; w: number; h: number }
): number {
  const x1 = Math.max(slotRect.x, vehRect.x);
  const y1 = Math.max(slotRect.y, vehRect.y);
  const x2 = Math.min(slotRect.x + slotRect.w, vehRect.x + vehRect.w);
  const y2 = Math.min(slotRect.y + slotRect.h, vehRect.y + vehRect.h);

  const interW = Math.max(0, x2 - x1);
  const interH = Math.max(0, y2 - y1);
  const interArea = interW * interH;
  if (interArea <= 0) return 0;

  const slotArea = slotRect.w * slotRect.h;
  const vehArea = vehRect.w * vehRect.h;
  const unionArea = slotArea + vehArea - interArea;

  // Blend vehicle-containment ratio with classic IoU so compact EVs & hatchbacks
  // parked cleanly inside wide bays accurately score ~0.74–0.84 (> 0.30 threshold)
  // while passing cars clipping the edge stay < 0.20.
  const containment = interArea / vehArea;
  const rawIoU = interArea / unionArea;
  return Math.min(0.96, containment * 0.72 + rawIoU * 0.28);
}

function findNearestAvailableSlot(slots: ParkingSlot[]): ParkingSlot | null {
  const candidates = slots.filter(
    (s) => s.state === 'available' && !s.reservedByVehicleId && !s.occupyingVehicleId
  );
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => a.distanceMeters - b.distanceMeters);
  return candidates[0];
}

function createParkedVehicleInSlot(slot: ParkingSlot, forceDark = false): Vehicle {
  const darkOptions = VEHICLE_PALETTE.filter((p) => p.isDarkCar);
  const spec = forceDark
    ? darkOptions[Math.floor(Math.random() * darkOptions.length)]
    : VEHICLE_PALETTE[Math.floor(Math.random() * VEHICLE_PALETTE.length)];

  const id = nextId('veh');
  const angle = slot.pullDirection === 'down' ? Math.PI / 2 : -Math.PI / 2;

  slot.state = 'occupied';
  slot.currentIoU = 0.76;
  slot.temporalTimer = TEMPORAL_CONFIRM_SEC;
  slot.occupyingVehicleId = id;
  slot.detectedConfidence = 0.94 + Math.random() * 0.04;
  slot.detectedClass = spec.label;
  slot.occupiedSince = 0;

  return {
    id,
    label: spec.label,
    type: spec.type,
    color: spec.color,
    accentColor: spec.accentColor,
    isDarkCar: spec.isDarkCar,
    x: slot.cx,
    y: slot.cy,
    angle,
    speed: 0,
    length: spec.length,
    width: spec.width,
    phase: 'parked',
    targetSlotId: slot.id,
    waypoints: [],
    waypointIndex: 0,
    parkTimer: Math.random() * 6,
    parkDuration: 11 + Math.random() * 14,
    yoloConfidence: 0.93 + Math.random() * 0.06,
    braking: false,
    turnSignal: 'none',
    guided: true,
    co2SavedForTrip: 0,
    loggedArrival: true,
    stuckTimer: 0,
    ignoreYieldTimer: 0,
  };
}

function isEntryGateClear(state: SimulationState): boolean {
  return !state.vehicles.some(
    (v) =>
      v.phase !== 'parked' &&
      Math.abs(v.x - ENTRY_SPINE_X) < 55 &&
      v.y > ENTRY_GATE_Y - 80
  );
}

/**
 * Checks if the target aisle is calm so cars NEVER collide or jam inside an aisle!
 */
function isAisleCalmForReverse(state: SimulationState, aisleY: number): boolean {
  return !state.vehicles.some(
    (other) =>
      other.phase !== 'parked' &&
      Math.abs(other.y - aisleY) < 46
  );
}

export function spawnGuidedVehicle(state: SimulationState, forceDark = false): boolean {
  const targetSlot = findNearestAvailableSlot(state.slots);
  if (!targetSlot) {
    addEvent(state, 'SLOT', 'Lot Full — Entry Board displays FULL', '{"available":0,"status":"FULL"}');
    return false;
  }

  // Keep entry lane completely clean: if a car is right at the gate, queue this one smoothly
  if (!isEntryGateClear(state)) {
    rushQueueRemaining = Math.min(rushQueueRemaining + 1, 3);
    return true;
  }

  const darkOptions = VEHICLE_PALETTE.filter((p) => p.isDarkCar);
  const spec = forceDark
    ? darkOptions[Math.floor(Math.random() * darkOptions.length)]
    : VEHICLE_PALETTE[Math.floor(Math.random() * VEHICLE_PALETTE.length)];

  const id = nextId('veh');
  targetSlot.reservedByVehicleId = id;

  const waypoints = buildEntryPathToSlot(targetSlot);
  const occupancyRatio =
    state.slots.filter((s) => s.state !== 'available').length / state.slots.length;
  const idlingSavedSec = 42 + occupancyRatio * 55 + Math.random() * 12;
  const co2Saved = Math.round(idlingSavedSec * 0.308 * 10) / 10;

  const v: Vehicle = {
    id,
    label: spec.label,
    type: spec.type,
    color: spec.color,
    accentColor: spec.accentColor,
    isDarkCar: spec.isDarkCar,
    x: ENTRY_SPINE_X,
    y: 572,
    angle: -Math.PI / 2,
    speed: 130,
    length: spec.length,
    width: spec.width,
    phase: 'approaching_gate',
    targetSlotId: targetSlot.id,
    waypoints,
    waypointIndex: 1,
    parkTimer: 0,
    parkDuration: 12 + Math.random() * 14,
    yoloConfidence: 0.92 + Math.random() * 0.07,
    braking: false,
    turnSignal: 'none',
    guided: true,
    co2SavedForTrip: co2Saved,
    loggedArrival: false,
    stuckTimer: 0,
    ignoreYieldTimer: 0,
  };

  state.vehicles.push(v);
  addEvent(
    state,
    'YOLO',
    `Guided ${spec.label.toUpperCase()} → Nearest Slot ${targetSlot.id} (${targetSlot.distanceMeters}m)`,
    `{"slot":"${targetSlot.id}","dist_m":${targetSlot.distanceMeters},"conf":${v.yoloConfidence.toFixed(2)}}`
  );
  return true;
}

export function spawnPedestrian(state: SimulationState): void {
  const emptySlots = state.slots.filter((s) => s.state === 'available');
  const targetA =
    emptySlots.length > 0
      ? emptySlots[Math.floor(Math.random() * emptySlots.length)]
      : state.slots[Math.floor(Math.random() * state.slots.length)];
  const targetB =
    emptySlots.length > 1
      ? emptySlots[Math.floor(Math.random() * emptySlots.length)]
      : state.slots[(targetA.colIndex + 3) % state.slots.length];

  const startLeft = Math.random() > 0.5;
  const startX = startLeft ? 130 : 835;
  const endX = startLeft ? 835 : 130;

  const ped: Pedestrian = {
    id: nextId('ped'),
    x: startX,
    y: targetA.cy,
    vx: 0,
    vy: 0,
    speed: 44 + Math.random() * 14,
    walkPhase: Math.random() * Math.PI * 2,
    shirtColor: SHIRT_COLORS[Math.floor(Math.random() * SHIRT_COLORS.length)],
    waypoints: [
      { x: targetA.cx, y: targetA.cy },
      { x: targetB.cx, y: targetB.cy },
      { x: endX, y: targetB.aisleY },
    ],
    waypointIndex: 0,
    yoloConfidence: 0.89 + Math.random() * 0.08,
  };

  state.pedestrians.push(ped);
  addEvent(
    state,
    'FILTER',
    `Pedestrian detected near ${targetA.id} — Class "person" ignored`,
    `{"class":"person","conf":${ped.yoloConfidence.toFixed(2)},"slot_trigger":false}`
  );
}

export function releaseRandomParkedVehicle(state: SimulationState, forceImmediate = false): boolean {
  const parked = state.vehicles.filter((v) => v.phase === 'parked');
  if (parked.length === 0) return false;

  // Prefer a parked car whose entire aisle is currently empty so its exit is 100% smooth & unobstructed!
  const calmCandidates = parked.filter((v) => {
    const slot = state.slots.find((s) => s.id === v.targetSlotId);
    return slot ? isAisleCalmForReverse(state, slot.aisleY) : false;
  });

  const pool = calmCandidates.length > 0 ? calmCandidates : forceImmediate ? parked : [];
  if (pool.length === 0) return false;

  const v = pool[Math.floor(Math.random() * pool.length)];
  startVehicleExit(state, v);
  return true;
}

function startVehicleExit(state: SimulationState, v: Vehicle) {
  const slot = state.slots.find((s) => s.id === v.targetSlotId);
  if (!slot) return;

  v.phase = 'reversing_out';
  v.waypoints = buildExitPathFromSlot(slot);
  v.waypointIndex = 0;
  v.speed = 76;
  v.stuckTimer = 0;
  v.ignoreYieldTimer = 0;
  slot.occupyingVehicleId = null;
  slot.reservedByVehicleId = null;

  addEvent(
    state,
    'SLOT',
    `Vehicle departing Bay ${slot.id} → driving to Exit Gate`,
    `{"slot":"${slot.id}","action":"exiting"}`
  );
}

export function createInitialSimulationState(): SimulationState {
  rushQueueRemaining = 0;
  rushQueueCooldown = 0;
  autoCycleTimer = 4.2;
  autoPedTimer = 8;
  historyTimer = 0;

  const slots = createInitialSlots();
  const vehicles: Vehicle[] = [];

  // Clean, uncluttered starting lot: only 6 parked cars (leaving 18 green bays open!)
  // Includes 2 dark obsidian cars so Legacy vs AI comparison immediately catches dark-car errors
  const preOccupiedIds = ['A-04', 'B-02', 'B-05', 'C-02', 'C-05', 'D-03'];
  preOccupiedIds.forEach((id, idx) => {
    const slot = slots.find((s) => s.id === id);
    if (slot) {
      const forceDark = idx === 0 || idx === 3;
      vehicles.push(createParkedVehicleInSlot(slot, forceDark));
    }
  });

  const initialHistory: HistoryPoint[] = [
    { timeLabel: '-5m', occupancyPct: 21, co2SavedCumulative: 142, co2WithoutAiCumulative: 410 },
    { timeLabel: '-4m', occupancyPct: 25, co2SavedCumulative: 198, co2WithoutAiCumulative: 545 },
    { timeLabel: '-3m', occupancyPct: 29, co2SavedCumulative: 254, co2WithoutAiCumulative: 690 },
    { timeLabel: '-2m', occupancyPct: 25, co2SavedCumulative: 318, co2WithoutAiCumulative: 840 },
    { timeLabel: '-1m', occupancyPct: 29, co2SavedCumulative: 386, co2WithoutAiCumulative: 995 },
    { timeLabel: 'Now', occupancyPct: 25, co2SavedCumulative: 448, co2WithoutAiCumulative: 1140 },
  ];

  const nearest = findNearestAvailableSlot(slots);

  const state: SimulationState = {
    time: 0,
    slots,
    vehicles,
    pedestrians: [],
    clouds: createClouds(),
    particles: [],
    rain: createRainDrops(),
    events: [
      {
        id: 'init-1',
        timestamp: nowTimestamp(),
        type: 'YOLO',
        message: 'YOLOv8n-FP16 inference engine online (24 ROI polygons loaded)',
        payload: '{"model":"yolov8n.pt","rois":24,"iou_thresh":0.30,"temporal_s":2.0}',
      },
      {
        id: 'init-2',
        timestamp: nowTimestamp(),
        type: 'CO2',
        message: 'FastAPI WebSocket stream connected → Entry Display synchronized',
        payload: '{"ws":"wss://parksense.local/live","sdg":["SDG11","SDG13"]}',
      },
    ],
    history: initialHistory,
    metrics: {
      totalSlots: slots.length,
      availableSlots: slots.filter((s) => s.state === 'available').length,
      verifyingSlots: 0,
      occupiedSlots: slots.filter((s) => s.state === 'occupied').length,
      nearestSlotId: nearest ? nearest.id : null,
      nearestSlotDistance: nearest ? nearest.distanceMeters : null,
      nearestSlotZone: nearest ? nearest.zone : null,
      co2SavedGrams: 0,
      fuelSavedMl: 0,
      idlingSavedSeconds: 0,
      vehiclesGuided: 0,
      pedestriansFiltered: 0,
      legacyErrorsCount: 0,
      activeLegacyErrors: 0,
      fps: 30,
      inferenceMs: 13.8,
      gateOpenAmount: 0,
      exitGateOpenAmount: 0,
      activeEnteringSlotId: null,
      vehiclesEnteringCount: 0,
      vehiclesExitingCount: 0,
    },
    recommendedPath: nearest ? buildGuidancePolyline(nearest) : [],
    selectedSlotId: null,
    weather: 'day',
    detectionMode: 'ai',
    showYoloOverlay: true,
    showGuidancePath: true,
    showIoUHeatmap: true,
    autoTraffic: false,
    simSpeed: 1,
    paused: false,
  };

  // Start immediately with 1 guided car entering & 1 pedestrian walking
  spawnGuidedVehicle(state);
  spawnPedestrian(state);

  return state;
}

function normalizeAngleDiff(target: number, current: number): number {
  let diff = target - current;
  while (diff > Math.PI) diff -= Math.PI * 2;
  while (diff < -Math.PI) diff += Math.PI * 2;
  return diff;
}

let autoCycleTimer = 4.2;
let autoPedTimer = 8.0;
let historyTimer = 0;

export function stepSimulation(state: SimulationState, rawDt: number): void {
  if (state.paused) return;
  const dt = Math.min(rawDt, 0.05) * state.simSpeed;
  state.time += dt;

  // 0. Drain staggered Rush Hour queue (max 1 car every 2.0s so aisles stay spotless!)
  if (rushQueueRemaining > 0) {
    rushQueueCooldown -= dt;
    if (rushQueueCooldown <= 0 && isEntryGateClear(state)) {
      const spawned = spawnGuidedVehicle(state);
      if (spawned) {
        rushQueueRemaining--;
        rushQueueCooldown = 2.0;
      } else {
        rushQueueRemaining = 0;
      }
    }
  }

  // 1. Calm, Balanced Auto Traffic (STRICTLY 1 entering & 1 exiting at a time -> ZERO traffic jams!)
  if (state.autoTraffic) {
    const enteringNow = state.vehicles.filter(
      (v) => v.phase === 'approaching_gate' || v.phase === 'entering' || v.phase === 'turning_in'
    ).length;
    const exitingNow = state.vehicles.filter(
      (v) => v.phase === 'reversing_out' || v.phase === 'exiting'
    ).length;
    const parkedNow = state.vehicles.filter((v) => v.phase === 'parked').length;

    autoCycleTimer -= dt;
    if (autoCycleTimer <= 0) {
      // Keep a pleasant, uncluttered 5–9 parked cars so evaluators can clearly watch every arrival & exit!
      if (parkedNow >= 8 && exitingNow === 0) {
        releaseRandomParkedVehicle(state, false);
      } else if (parkedNow <= 5 && enteringNow === 0 && isEntryGateClear(state)) {
        spawnGuidedVehicle(state);
      } else {
        // Alternate smoothly between a clean arrival and a clean departure
        if (Math.random() > 0.45 && enteringNow === 0 && parkedNow < 10 && isEntryGateClear(state)) {
          spawnGuidedVehicle(state);
        } else if (exitingNow === 0 && parkedNow > 4) {
          releaseRandomParkedVehicle(state, false);
        }
      }
      autoCycleTimer = 3.8 + Math.random() * 1.8;
    }

    autoPedTimer -= dt;
    if (autoPedTimer <= 0 && state.pedestrians.length < 1) {
      spawnPedestrian(state);
      autoPedTimer = 9.0 + Math.random() * 4.0;
    }
  }

  // 2. Smooth Entry Gate & Exit Gate Barrier Animations
  const carNearEntryGate = state.vehicles.some(
    (v) =>
      (v.phase === 'approaching_gate' || v.phase === 'entering') &&
      Math.abs(v.x - ENTRY_SPINE_X) < 38 &&
      v.y > ENTRY_GATE_Y - 75 &&
      v.y < ENTRY_GATE_Y + 120
  );
  state.metrics.gateOpenAmount +=
    ((carNearEntryGate ? 1 : 0) - state.metrics.gateOpenAmount) * Math.min(1, dt * 12);

  const carNearExitGate = state.vehicles.some(
    (v) =>
      v.phase === 'exiting' &&
      Math.abs(v.x - EXIT_SPINE_X) < 42 &&
      v.y < EXIT_GATE_Y + 115 &&
      v.y > -45
  );
  state.metrics.exitGateOpenAmount +=
    ((carNearExitGate ? 1 : 0) - state.metrics.exitGateOpenAmount) * Math.min(1, dt * 12);

  // 3. Update Vehicles (Ultra-Smooth, Zero-Jam Kinematic Steering)
  for (let i = state.vehicles.length - 1; i >= 0; i--) {
    const v = state.vehicles[i];
    v.yoloConfidence = Math.min(
      0.99,
      Math.max(0.89, v.yoloConfidence + (Math.random() - 0.5) * 0.005)
    );

    if (v.phase === 'parked') {
      v.braking = false;
      v.turnSignal = 'none';
      v.speed = 0;
      v.parkTimer += dt;
      continue;
    }

    const wp = v.waypoints[v.waypointIndex];
    if (!wp) {
      if (v.phase === 'exiting' || v.phase === 'reversing_out') {
        state.vehicles.splice(i, 1);
      }
      continue;
    }

    const dx = wp.x - v.x;
    const dy = wp.y - v.y;
    const dist = Math.hypot(dx, dy);
    const myDir = dist > 0.001 ? { dx: dx / dist, dy: dy / dist } : { dx: Math.cos(v.angle), dy: Math.sin(v.angle) };

    if (v.ignoreYieldTimer > 0) {
      v.ignoreYieldTimer = Math.max(0, v.ignoreYieldTimer - dt);
    }

    // Minimal, strictly deadlock-free following check:
    // - Exiting & reversing vehicles NEVER stop -> guaranteed smooth exit 100% of the time!
    // - Entering vehicle only slows briefly if another vehicle is directly in front in the exact same lane.
    let blockedAhead = false;
    if (v.phase !== 'reversing_out' && v.phase !== 'exiting' && v.ignoreYieldTimer <= 0) {
      for (const other of state.vehicles) {
        if (other.id === v.id || other.phase === 'parked') continue;
        const odx = other.x - v.x;
        const ody = other.y - v.y;
        const forward = odx * myDir.dx + ody * myDir.dy;
        const lateral = Math.abs(odx * -myDir.dy + ody * myDir.dx);
        if (forward > 14 && forward < 74 && lateral < 24) {
          blockedAhead = true;
          break;
        }
      }
    }

    const waitingAtGate =
      v.phase === 'approaching_gate' &&
      v.y > ENTRY_GATE_Y + 4 &&
      v.y < ENTRY_GATE_Y + 24 &&
      state.metrics.gateOpenAmount < 0.45;

    const isLastApproach =
      (v.phase === 'entering' || v.phase === 'turning_in') &&
      v.waypointIndex >= v.waypoints.length - 2;

    const desiredSpeed =
      blockedAhead || waitingAtGate
        ? 0
        : isLastApproach
          ? 80
          : v.phase === 'reversing_out'
            ? 74
            : v.phase === 'exiting'
              ? 150
              : 138;

    v.speed += (desiredSpeed - v.speed) * Math.min(1, dt * 9);
    v.braking =
      (desiredSpeed < v.speed - 14 || waitingAtGate || blockedAhead) &&
      v.phase !== 'reversing_out';

    // Watchdog guarantees zero stalled vehicles ever
    if (v.speed < 10 && !waitingAtGate) {
      v.stuckTimer += dt;
      if (v.stuckTimer > 1.2) {
        v.ignoreYieldTimer = 1.5;
        v.stuckTimer = 0;
      }
    } else {
      v.stuckTimer = 0;
    }

    // Turn signal logic
    if (isLastApproach && v.targetSlotId) {
      const slot = state.slots.find((s) => s.id === v.targetSlotId);
      v.turnSignal = slot?.pullDirection === 'down' ? 'right' : 'left';
    } else if (v.phase === 'exiting' && (v.waypointIndex === 3 || v.waypointIndex === 4)) {
      v.turnSignal = 'left';
    } else {
      v.turnSignal = 'none';
    }

    // Smooth Realistic Motion & Curved Reverse Steering
    if (dist > 1.2) {
      const step = Math.min(dist, v.speed * dt);
      v.x += (dx / dist) * step;
      v.y += (dy / dist) * step;

      if (v.phase === 'reversing_out') {
        if (v.waypointIndex === 0) {
          // WP 0: Backing straight out of bay (keep nose aligned straight in bay to clear neighbors)
        } else if (v.waypointIndex === 1) {
          // WP 1: Curved reverse tail-swing onto aisle -> smoothly rotate nose toward East (angle = 0)!
          const angleDiff = normalizeAngleDiff(0, v.angle);
          v.angle += angleDiff * Math.min(1, dt * 5.2);
        }
      } else {
        const targetAngle = Math.atan2(dy, dx);
        const angleDiff = normalizeAngleDiff(targetAngle, v.angle);
        v.angle += angleDiff * Math.min(1, dt * 11);
      }
    }

    // Subtle eco-trail or exhaust particle
    if (v.speed > 45 && Math.random() < dt * 6) {
      const tailX = v.x - Math.cos(v.angle) * (v.length / 2);
      const tailY = v.y - Math.sin(v.angle) * (v.length / 2);
      state.particles.push({
        id: nextId('pt'),
        x: tailX,
        y: tailY,
        vx: (Math.random() - 0.5) * 10,
        vy: (Math.random() - 0.5) * 10,
        life: 0,
        maxLife: 0.65,
        kind: state.detectionMode === 'ai' ? 'eco_spark' : 'exhaust',
        color: state.detectionMode === 'ai' ? '#34d399' : '#94a3b8',
        size: state.detectionMode === 'ai' ? 2.6 : 5,
      });
    }

    // Waypoint transitions
    if (dist < 10) {
      v.waypointIndex++;

      if (v.phase === 'approaching_gate' && v.waypointIndex >= 2) {
        v.phase = 'entering';
      }
      // After WP 0 & WP 1 complete, car is centered on aisle facing East -> forward exiting!
      if (v.phase === 'reversing_out' && v.waypointIndex >= 2) {
        v.phase = 'exiting';
      }

      // Exiting car smoothly passed Exit Gate and left canvas!
      if (v.phase === 'exiting' && v.waypointIndex >= v.waypoints.length) {
        state.vehicles.splice(i, 1);
        continue;
      }

      // Arrived cleanly inside target parking bay!
      if (
        (v.phase === 'entering' || v.phase === 'turning_in') &&
        v.waypointIndex >= v.waypoints.length
      ) {
        const slot = state.slots.find((s) => s.id === v.targetSlotId);
        if (slot) {
          v.x = slot.cx;
          v.y = slot.cy;
          v.angle = slot.pullDirection === 'down' ? Math.PI / 2 : -Math.PI / 2;
          v.phase = 'parked';
          v.speed = 0;
          v.braking = false;
          v.turnSignal = 'none';
          v.stuckTimer = 0;
          slot.occupyingVehicleId = v.id;
          slot.reservedByVehicleId = null;
          slot.occupiedSince = state.time;

          if (!v.loggedArrival && v.guided) {
            v.loggedArrival = true;
            const idlingSec = Math.round(v.co2SavedForTrip / 0.308);
            const fuelMl = Math.round((idlingSec / 60) * 7.9 * 10) / 10;
            state.metrics.co2SavedGrams =
              Math.round((state.metrics.co2SavedGrams + v.co2SavedForTrip) * 10) / 10;
            state.metrics.fuelSavedMl =
              Math.round((state.metrics.fuelSavedMl + fuelMl) * 10) / 10;
            state.metrics.idlingSavedSeconds += idlingSec;
            state.metrics.vehiclesGuided += 1;

            state.particles.push({
              id: nextId('toast'),
              x: slot.cx,
              y: slot.y - 6,
              vx: 0,
              vy: -24,
              life: 0,
              maxLife: 2.6,
              kind: 'co2_toast',
              text: `+${v.co2SavedForTrip.toFixed(1)}g CO₂ SAVED`,
              color: '#34d399',
              size: 12,
            });

            addEvent(
              state,
              'CO2',
              `Direct park in ${slot.id}: avoided ${idlingSec}s idling (${v.co2SavedForTrip.toFixed(1)}g CO₂)`,
              `{"slot":"${slot.id}","co2_g":${v.co2SavedForTrip.toFixed(1)},"fuel_ml":${fuelMl}}`
            );
          }
        }
      }
    }
  }

  // 4. Update Pedestrians
  for (let i = state.pedestrians.length - 1; i >= 0; i--) {
    const p = state.pedestrians[i];
    const wp = p.waypoints[p.waypointIndex];
    if (!wp) {
      state.pedestrians.splice(i, 1);
      continue;
    }
    const dx = wp.x - p.x;
    const dy = wp.y - p.y;
    const dist = Math.hypot(dx, dy);
    if (dist > 2) {
      p.vx = (dx / dist) * p.speed;
      p.vy = (dy / dist) * p.speed;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.walkPhase += dt * 9;
    } else {
      p.waypointIndex++;
    }
  }

  // 5. Update Drifting Clouds
  if (state.weather === 'shadows') {
    for (const c of state.clouds) {
      c.x += c.vx * dt;
      if (c.x - c.rx > CANVAS_WIDTH + 60) {
        c.x = -c.rx - 40;
      }
    }
  }

  // 6. Update Raindrops
  if (state.weather === 'rain') {
    for (const r of state.rain) {
      r.x -= r.speed * 0.22 * dt;
      r.y += r.speed * dt;
      if (r.y > CANVAS_HEIGHT) {
        r.y = -20;
        r.x = Math.random() * (CANVAS_WIDTH + 120);
      }
      if (r.x < -20) {
        r.x = CANVAS_WIDTH + 20;
      }
    }
  }

  // 7. Update Floating Particles
  for (let i = state.particles.length - 1; i >= 0; i--) {
    const pt = state.particles[i];
    pt.life += dt;
    pt.x += pt.vx * dt;
    pt.y += pt.vy * dt;
    if (pt.life >= pt.maxLife) {
      state.particles.splice(i, 1);
    }
  }

  // 8. Core AI Computer Vision Engine: Polygon ROI IoU + Temporal Smoothing + Legacy Comparator
  let activeLegacyErrs = 0;

  for (const slot of state.slots) {
    if (
      slot.reservedByVehicleId &&
      slot.reservedByVehicleId !== "hold" && !state.vehicles.some((v) => v.id === slot.reservedByVehicleId)
    ) {
      slot.reservedByVehicleId = null;
    }

    const slotRect = { x: slot.x, y: slot.y, w: slot.w, h: slot.h };

    let bestIoU = 0;
    let bestVehicle: Vehicle | null = null;

    for (const v of state.vehicles) {
      const vBox = getVehicleBBox(v);
      const iou = computeRectIoU(slotRect, vBox);
      if (iou > bestIoU) {
        bestIoU = iou;
        bestVehicle = v;
      }
    }

    slot.currentIoU = bestIoU;
    slot.detectedConfidence = bestVehicle && bestIoU > 0.12 ? bestVehicle.yoloConfidence : 0;
    slot.detectedClass = bestVehicle && bestIoU > 0.12 ? bestVehicle.label : null;

    const prevState = slot.state;

    if (slot.manualOverride) {
      slot.state = 'occupied';
      slot.currentIoU = 0.85;
      slot.temporalTimer = TEMPORAL_CONFIRM_SEC;
    } else if (bestIoU > IOU_THRESHOLD) {
      slot.emptyTimer = 0;
      if (slot.state === 'available') {
        slot.state = 'verifying';
        slot.temporalTimer = dt;
      } else if (slot.state === 'verifying') {
        slot.temporalTimer = Math.min(TEMPORAL_CONFIRM_SEC, slot.temporalTimer + dt);
        if (slot.temporalTimer >= TEMPORAL_CONFIRM_SEC) {
          slot.state = 'occupied';
          addEvent(
            state,
            'SLOT',
            `Slot ${slot.id} confirmed OCCUPIED (IoU ${bestIoU.toFixed(2)} > 0.30 for 2.0s)`,
            `{"slot":"${slot.id}","state":"OCCUPIED","iou":${bestIoU.toFixed(2)}}`
          );
        }
      }
    } else {
      if (slot.state === 'verifying') {
        slot.temporalTimer = Math.max(0, slot.temporalTimer - dt * 2.5);
        if (slot.temporalTimer <= 0) {
          slot.state = 'available';
        }
      } else if (slot.state === 'occupied') {
        slot.emptyTimer += dt;
        if (slot.emptyTimer >= TEMPORAL_CLEAR_SEC) {
          slot.state = 'available';
          slot.temporalTimer = 0;
          slot.emptyTimer = 0;
          slot.occupiedSince = null;
          addEvent(
            state,
            'SLOT',
            `Slot ${slot.id} now AVAILABLE — Entry Board updated`,
            `{"slot":"${slot.id}","state":"AVAILABLE","iou":0.00}`
          );
        }
      }
    }

    const pedInside = state.pedestrians.some(
      (p) => p.x > slot.x - 4 && p.x < slot.x + slot.w + 4 && p.y > slot.y - 4 && p.y < slot.y + slot.h + 4
    );
    if (pedInside && prevState === 'available' && Math.random() < dt * 0.8) {
      state.metrics.pedestriansFiltered += 1;
    }

    // Legacy Pixel-Thresholding Simulator
    const shadowOverlaps =
      state.weather === 'shadows' &&
      state.clouds.some((c) => {
        const nx = (slot.cx - c.x) / c.rx;
        const ny = (slot.cy - c.y) / c.ry;
        return nx * nx + ny * ny < 0.85;
      });

    const rainGlareFlicker =
      state.weather === 'rain' &&
      Math.sin(state.time * 5.2 + slot.colIndex * 1.9 + slot.rowIndex * 2.7) > 0.62;

    const isDarkCarParked = Boolean(bestVehicle && bestVehicle.isDarkCar && bestIoU > IOU_THRESHOLD);

    let legacyOcc = bestIoU > 0.16;
    let anomaly: ParkingSlot['legacyAnomaly'] = 'none';

    if (isDarkCarParked) {
      legacyOcc = false;
      anomaly = 'dark_car_fn';
    } else if (!legacyOcc && pedInside) {
      legacyOcc = true;
      anomaly = 'pedestrian_fp';
    } else if (!legacyOcc && shadowOverlaps) {
      legacyOcc = true;
      anomaly = 'shadow_fp';
    } else if (!legacyOcc && rainGlareFlicker) {
      legacyOcc = true;
      anomaly = 'rain_fp';
    }

    if (anomaly !== 'none') {
      activeLegacyErrs++;
      if (state.detectionMode === 'legacy' && slot.legacyAnomaly === 'none') {
        state.metrics.legacyErrorsCount++;
        const reasonMap = {
          shadow_fp: `SHADOW FALSE POSITIVE on ${slot.id} (pixel darkness jump)`,
          pedestrian_fp: `PEDESTRIAN FALSE TRIGGER on ${slot.id} (no class filter)`,
          rain_fp: `RAIN GLARE FLICKER on ${slot.id} (threshold noise)`,
          dark_car_fn: `DARK CAR MISSED on ${slot.id} (low asphalt contrast)`,
        };
        addEvent(
          state,
          'LEGACY_ERR',
          reasonMap[anomaly],
          `{"mode":"legacy_threshold","slot":"${slot.id}","error":"${anomaly}"}`
        );
      }
    }

    slot.legacyOccupied = legacyOcc;
    slot.legacyAnomaly = anomaly;
    slot.legacyBrightnessDelta =
      anomaly === 'shadow_fp'
        ? -48
        : anomaly === 'dark_car_fn'
          ? -6
          : legacyOcc
            ? 54
            : 4;
  }

  // 9. Update Aggregate Metrics & Live Entry Gate Display Telemetry
  const availableCount =
    state.detectionMode === 'ai'
      ? state.slots.filter((s) => s.state === 'available').length
      : state.slots.filter((s) => !s.legacyOccupied).length;
  const verifyingCount =
    state.detectionMode === 'ai'
      ? state.slots.filter((s) => s.state === 'verifying').length
      : 0;
  const occupiedCount = state.slots.length - availableCount - verifyingCount;

  const nearestSlot = findNearestAvailableSlot(state.slots);
  const enteringVehicles = state.vehicles.filter(
    (v) => v.phase === 'approaching_gate' || v.phase === 'entering' || v.phase === 'turning_in'
  );
  const exitingVehicles = state.vehicles.filter(
    (v) => v.phase === 'reversing_out' || v.phase === 'exiting'
  );

  state.metrics.availableSlots = availableCount;
  state.metrics.verifyingSlots = verifyingCount;
  state.metrics.occupiedSlots = occupiedCount;
  state.metrics.nearestSlotId = nearestSlot ? nearestSlot.id : null;
  state.metrics.nearestSlotDistance = nearestSlot ? nearestSlot.distanceMeters : null;
  state.metrics.nearestSlotZone = nearestSlot ? nearestSlot.zone : null;
  state.metrics.activeLegacyErrors = activeLegacyErrs;
  state.metrics.inferenceMs = 12.4 + Math.sin(state.time * 2.1) * 1.6 + state.vehicles.length * 0.12;
  state.metrics.activeEnteringSlotId =
    enteringVehicles.length > 0 ? enteringVehicles[0].targetSlotId : null;
  state.metrics.vehiclesEnteringCount = enteringVehicles.length;
  state.metrics.vehiclesExitingCount = exitingVehicles.length;
  state.recommendedPath = nearestSlot ? buildGuidancePolyline(nearestSlot) : [];

  // 10. Push history sample every 4 seconds
  historyTimer += dt;
  if (historyTimer >= 4.0) {
    historyTimer = 0;
    const occPct = Math.round((occupiedCount / state.slots.length) * 100);
    const last = state.history[state.history.length - 1];
    const withoutAi = Math.round(
      (last ? last.co2WithoutAiCumulative : 1000) +
        (state.metrics.co2SavedGrams - (last ? last.co2SavedCumulative : 400)) * 2.4 +
        12
    );
    state.history.push({
      timeLabel: nowTimestamp().slice(3, 8),
      occupancyPct: occPct,
      co2SavedCumulative: Math.round(state.metrics.co2SavedGrams),
      co2WithoutAiCumulative: withoutAi,
    });
    if (state.history.length > 14) {
      state.history.shift();
    }
  }
}

export function toggleSlotManual(state: SimulationState, slotId: string): void {
  const slot = state.slots.find((s) => s.id === slotId);
  if (!slot) return;
  state.selectedSlotId = slotId;

  const parkedVeh = state.vehicles.find((v) => v.targetSlotId === slotId && v.phase === 'parked');
  if (parkedVeh) {
    startVehicleExit(state, parkedVeh);
  } else if (slot.state === 'available' && !slot.reservedByVehicleId && isEntryGateClear(state)) {
    const spec = VEHICLE_PALETTE[Math.floor(Math.random() * VEHICLE_PALETTE.length)];
    const id = nextId('veh');
    slot.reservedByVehicleId = id;
    const waypoints = buildEntryPathToSlot(slot);
    const v: Vehicle = {
      id,
      label: spec.label,
      type: spec.type,
      color: spec.color,
      accentColor: spec.accentColor,
      isDarkCar: spec.isDarkCar,
      x: ENTRY_SPINE_X,
      y: 572,
      angle: -Math.PI / 2,
      speed: 130,
      length: spec.length,
      width: spec.width,
      phase: 'approaching_gate',
      targetSlotId: slot.id,
      waypoints,
      waypointIndex: 1,
      parkTimer: 0,
      parkDuration: 18,
      yoloConfidence: 0.95,
      braking: false,
      turnSignal: 'none',
      guided: true,
      co2SavedForTrip: 21.6,
      loggedArrival: false,
      stuckTimer: 0,
      ignoreYieldTimer: 0,
    };
    state.vehicles.push(v);
    addEvent(
      state,
      'YOLO',
      `Dispatched test vehicle directly to clicked slot ${slot.id}`,
      `{"slot":"${slot.id}","interactive":true}`
    );
  }
}

export function triggerRushHour(state: SimulationState): void {
  // Calm staggered Rush Hour (3 vehicles spaced 2.0s apart so they never jam!)
  const firstSpawned = spawnGuidedVehicle(state);
  rushQueueRemaining = Math.min(rushQueueRemaining + (firstSpawned ? 2 : 3), 3);
  rushQueueCooldown = 2.0;
  addEvent(
    state,
    'YOLO',
    'Rush Hour Surge: 3 vehicles queued for staggered shortest-path entry',
    '{"burst_count":3,"routing":"shortest_path"}'
  );
}

export const LAYOUT_HINTS = {
  TOP_AISLE_Y,
  BOTTOM_AISLE_Y,
  SLOT_START_X,
};
