// A single simulation for every connected browser. The API owns all reservations.
import { createInterface } from "node:readline";
import * as sim from "./engine/simulationEngine.ts";
let state = sim.createInitialSimulationState();
let last = performance.now();
for await (const line of createInterface({ input: process.stdin })) {
  const { action, value, holds = [] } = JSON.parse(line);
  if (action === "reset") state = sim.createInitialSimulationState();
  for (const s of state.slots) {
    if (s.reservedByVehicleId === "hold") s.reservedByVehicleId = null;
    if (holds.includes(s.id) && !s.reservedByVehicleId && action !== "reset")
      s.reservedByVehicleId = "hold";
  }
  if (action === "bay") {
    const s = state.slots.find((x) => x.id === value);
    if (s?.reservedByVehicleId === "hold") s.reservedByVehicleId = null;
    if (s) sim.toggleSlotManual(state, value);
  }
  if (action === "arrive") sim.spawnGuidedVehicle(state);
  if (action === "leave") sim.releaseRandomParkedVehicle(state);
  if (action === "pedestrian") sim.spawnPedestrian(state);
  if (action === "rush") sim.triggerRushHour(state);
  if (
    action === "weather" &&
    ["day", "rain", "night", "shadows"].includes(value)
  )
    state.weather = value;
  if (action === "speed" && [0.5, 1, 2, 3].includes(value))
    state.simSpeed = value;
  if (action === "legacy")
    state.detectionMode = state.detectionMode === "ai" ? "legacy" : "ai";
  if (
    ["autoTraffic", "paused", "showYoloOverlay", "showGuidancePath"].includes(
      action,
    )
  )
    state[action] = !state[action];
  const now = performance.now();
  let dt = Math.min((now - last) / 1000, 0.5);
  last = now;
  while (dt > 0) {
    sim.stepSimulation(state, Math.min(dt, 0.025));
    dt -= 0.025;
  }
  state.metrics.availableSlots = state.slots.filter(
    (s) =>
      s.state === "available" &&
      !s.reservedByVehicleId &&
      !s.occupyingVehicleId,
  ).length;
  console.log(
    JSON.stringify({
      ...state,
      events: [],
      history: [],
      rain: state.weather === "rain" ? state.rain : [],
    }),
  );
}
