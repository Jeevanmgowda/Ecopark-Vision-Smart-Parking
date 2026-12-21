// A single simulation for every connected browser. The API owns all reservations.
import { createInterface } from "node:readline";
import { advance } from "./traffic.mjs";
let state;
let last = performance.now();
for await (const line of createInterface({ input: process.stdin })) {
  const now = performance.now();
  const command = JSON.parse(line);
  // A PostgreSQL request can land on any replica. Always resume the committed state.
  if ("checkpoint" in command) state = command.checkpoint;
  state = advance(state, command, command.elapsed ?? (now - last) / 1000);
  last = now;
  console.log(
    JSON.stringify({
      ...state,
      events: [],
      history: [],
      rain: "checkpoint" in command || state.weather === "rain" ? state.rain : [],
    }),
  );
}
