// A single simulation for every connected browser. The API owns all reservations.
import { createInterface } from "node:readline";
import { advance } from "./traffic.mjs";
let state;
let last = performance.now();
for await (const line of createInterface({ input: process.stdin })) {
  const now = performance.now();
  state = advance(state, JSON.parse(line), (now - last) / 1000);
  last = now;
  console.log(
    JSON.stringify({
      ...state,
      events: [],
      history: [],
      rain: state.weather === "rain" ? state.rain : [],
    }),
  );
}
