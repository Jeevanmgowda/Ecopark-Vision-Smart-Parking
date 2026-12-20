export type WeatherMode = 'day' | 'shadows' | 'rain' | 'night';
export type DetectionMode = 'ai' | 'legacy';
export type ViewTab = 'control' | 'entry-board' | 'architecture';

export type SlotState = 'available' | 'verifying' | 'occupied';
export type LegacyAnomaly = 'none' | 'shadow_fp' | 'pedestrian_fp' | 'rain_fp' | 'dark_car_fn';

export interface Point {
  x: number;
  y: number;
}

export interface ParkingSlot {
  id: string; // e.g., "A-01"
  zone: 'A' | 'B' | 'C' | 'D';
  rowIndex: number; // 0=D(top), 1=C, 2=B, 3=A(bottom)
  colIndex: number; // 0..5
  x: number; // top-left X
  y: number; // top-left Y
  w: number;
  h: number;
  cx: number; // center X
  cy: number; // center Y
  aisleY: number; // aisle center Y this bay connects to
  pullDirection: 'up' | 'down'; // direction car enters bay from aisle
  distanceMeters: number; // real driving distance from Entry Gate

  // Real-time AI Detection & Temporal Smoothing State
  currentIoU: number;
  temporalTimer: number; // seconds IoU > 0.30 has persisted (target: 2.0s)
  emptyTimer: number; // seconds IoU <= 0.30 to clear
  state: SlotState;
  detectedConfidence: number;
  detectedClass: string | null;

  // Legacy Pixel-Thresholding State (for AI vs Legacy comparison)
  legacyOccupied: boolean;
  legacyAnomaly: LegacyAnomaly;
  legacyBrightnessDelta: number;

  // Reservation / Occupancy tracking
  reservedByVehicleId: string | null;
  occupyingVehicleId: string | null;
  occupiedSince: number | null;
  manualOverride?: boolean;
}

export type VehicleType = 'sedan' | 'suv' | 'ev' | 'hatchback';
export type VehiclePhase =
  | 'approaching_gate'
  | 'entering'
  | 'turning_in'
  | 'parked'
  | 'reversing_out'
  | 'exiting';

export interface Vehicle {
  id: string;
  label: 'car' | 'suv' | 'ev';
  type: VehicleType;
  color: string;
  accentColor: string;
  isDarkCar: boolean; // tests dark-car visibility in legacy thresholding
  x: number;
  y: number;
  angle: number; // radians
  speed: number;
  length: number;
  width: number;
  phase: VehiclePhase;
  targetSlotId: string | null;
  waypoints: Point[];
  waypointIndex: number;
  parkTimer: number;
  parkDuration: number;
  yoloConfidence: number;
  braking: boolean;
  turnSignal: 'none' | 'left' | 'right';
  guided: boolean; // true = ParkSense guided straight to slot
  co2SavedForTrip: number;
  loggedArrival: boolean;
  stuckTimer: number;
  ignoreYieldTimer: number;
}

export interface Pedestrian {
  id: string;
  x: number;
  y: number;
  vx: number;
  vy: number;
  speed: number;
  walkPhase: number;
  shirtColor: string;
  waypoints: Point[];
  waypointIndex: number;
  yoloConfidence: number;
}

export interface CloudShadow {
  id: string;
  x: number;
  y: number;
  rx: number;
  ry: number;
  vx: number;
  opacity: number;
}

export interface FloatingParticle {
  id: string;
  x: number;
  y: number;
  vy: number;
  vx: number;
  life: number;
  maxLife: number;
  kind: 'co2_toast' | 'exhaust' | 'eco_spark' | 'alert_toast';
  text?: string;
  color: string;
  size: number;
}

export interface RainDrop {
  x: number;
  y: number;
  len: number;
  speed: number;
}

export interface TelemetryEvent {
  id: string;
  timestamp: string;
  type: 'YOLO' | 'SLOT' | 'FILTER' | 'CO2' | 'LEGACY_ERR';
  message: string;
  payload: string;
}

export interface HistoryPoint {
  timeLabel: string;
  occupancyPct: number;
  co2SavedCumulative: number;
  co2WithoutAiCumulative: number;
}

export interface SimulationMetrics {
  totalSlots: number;
  availableSlots: number;
  verifyingSlots: number;
  occupiedSlots: number;
  nearestSlotId: string | null;
  nearestSlotDistance: number | null;
  nearestSlotZone: string | null;
  co2SavedGrams: number;
  fuelSavedMl: number;
  idlingSavedSeconds: number;
  vehiclesGuided: number;
  pedestriansFiltered: number;
  legacyErrorsCount: number;
  activeLegacyErrors: number;
  fps: number;
  inferenceMs: number;
  gateOpenAmount: number; // 0 = closed, 1 = fully open
  exitGateOpenAmount: number; // 0 = closed, 1 = fully open
  activeEnteringSlotId: string | null;
  vehiclesEnteringCount: number;
  vehiclesExitingCount: number;
}

export interface SimulationState {
  time: number;
  slots: ParkingSlot[];
  vehicles: Vehicle[];
  pedestrians: Pedestrian[];
  clouds: CloudShadow[];
  particles: FloatingParticle[];
  rain: RainDrop[];
  events: TelemetryEvent[];
  history: HistoryPoint[];
  metrics: SimulationMetrics;
  recommendedPath: Point[];
  selectedSlotId: string | null;
  weather: WeatherMode;
  detectionMode: DetectionMode;
  showYoloOverlay: boolean;
  showGuidancePath: boolean;
  showIoUHeatmap: boolean;
  autoTraffic: boolean;
  simSpeed: number;
  paused: boolean;
}
