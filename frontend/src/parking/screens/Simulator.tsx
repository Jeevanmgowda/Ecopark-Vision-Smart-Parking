import { useEffect, useRef, useState } from "react";
import {
  CarFront,
  Footprints,
  LogOut,
  Pause,
  Play,
  RotateCcw,
  Route,
  TrafficCone,
} from "lucide-react";
import { Metric, Metrics, Skeleton } from "../../ui/Bits";
import { Button } from "../../ui/Button";
import { ask, toast } from "../../ui/messages";
import { api, hosted } from "../api";
import { ParkingCanvas } from "../components/ParkingCanvas";
import type { SimulationState } from "../types/simulation";
import type { Action } from "../types";

const steps = [
  "Open the driver page in a second tab and reserve a space. Watch it turn amber here.",
  "Select the reserved space here to send another vehicle into it. Wait until it shows as occupied.",
  "On the driver page, ask for another space and accept the offer.",
  "Enter the code from the entrance display. Then select the new space here to park the driver’s car.",
  "Select the parked car to make it leave. Check the activity log and the estimated savings.",
];
const weather = {
  day: "Clear day",
  shadows: "Moving shadows",
  rain: "Rain",
  night: "Night",
};

export default function Simulator({ act }: { act: Action }) {
  const ref = useRef<SimulationState>(null!);
  const [sim, show] = useState<SimulationState>();
  const [step, tour] = useState(-1);
  const [fail, setFail] = useState(false);
  const [bay, choose] = useState("");
  useEffect(() => {
    let end = false,
      timer = 0,
      told = 0;
    async function next() {
      if (end) return;
      if (document.hidden) {
        timer = window.setTimeout(next, 800);
        return;
      }
      try {
        const data = await api("animation");
        if (end) return;
        // The canvas draws from the ref; the panel only needs a slow update.
        const first = !ref.current;
        ref.current = data;
        if (first || performance.now() - told > 300) {
          told = performance.now();
          show(data);
        }
        setFail(false);
      } catch {
        if (!end) setFail(true);
      }
      if (!end)
        timer = window.setTimeout(
          next,
          hosted
            ? 650
            : document.documentElement.classList.contains("reduce")
              ? 500
              : location.protocol === "https:"
                ? 180
                : 70,
        );
    }
    next();
    return () => {
      end = true;
      clearTimeout(timer);
    };
  }, []);
  if (!sim)
    return fail ? (
      <p className="notice bad" role="alert">
        The simulator is not answering. Trying again.
      </p>
    ) : (
      <Skeleton height={420} />
    );
  const options = (
    [
      ["autoTraffic", "Automatic traffic"],
      ["showYoloOverlay", "Detection boxes"],
      ["showGuidancePath", "Guidance path"],
    ] as const
  ).map(([key, name]) => (
    <label className="check" key={key}>
      <input type="checkbox" checked={sim[key]} onChange={() => act(key)} />
      {name}
    </label>
  ));
  return (
    <div className="stack">
      <div className="section-head">
        <p className="grow">
          Simulated traffic. Detection labels are drawn for illustration.
        </p>
        <Button variant="ghost" onClick={() => tour(step < 0 ? 0 : -1)}>
          <Route />
          {step < 0 ? "Guided tour" : "End tour"}
        </Button>
      </div>
      {fail && (
        <p className="notice bad" role="alert">
          Connection lost. The picture is paused.
        </p>
      )}
      {step >= 0 && (
        <div className="notice info" role="status">
          <span className="grow">
            <b>
              Step {step + 1} of {steps.length}.
            </b>{" "}
            {steps[step]}
          </span>
          <Button
            variant="ghost"
            onClick={() => tour(step === steps.length - 1 ? -1 : step + 1)}
          >
            {step === steps.length - 1 ? "Finish" : "Next"}
          </Button>
        </div>
      )}
      <div className="split">
        <section className="card stack sim">
          <div className="section-head">
            <h2>Simulated lot</h2>
            <span className={"badge " + (sim.paused ? "held" : "info")}>
              {sim.paused ? <Pause /> : <Play />}
              {sim.paused ? "Paused" : "Running"}
            </span>
          </div>
          <ParkingCanvas simRef={ref} onSlotClick={(id) => void act("bay", id)} />
          <form
            className="row"
            onSubmit={(e) => {
              e.preventDefault();
              void act("bay", bay || sim.slots[0].id);
            }}
          >
            <select
              className="select grow"
              aria-label="Space"
              value={bay || sim.slots[0]?.id}
              onChange={(e) => choose(e.target.value)}
            >
              {sim.slots.map((x) => (
                <option key={x.id}>{x.id}</option>
              ))}
            </select>
            <Button type="submit" variant="ghost">
              Send or release a car
            </Button>
          </form>
          <small>
            Select a space in the picture or in the list. An empty one gets a
            car, a parked car leaves, and a reserved one tests a conflict.
          </small>
        </section>
        <section className="card stack">
          <h2>Traffic controls</h2>
          <Button className="btn-block" onClick={() => act("paused")}>
            {sim.paused ? <Play /> : <Pause />}
            {sim.paused ? "Resume traffic" : "Pause traffic"}
          </Button>
          <div className="pairs">
            <Button variant="ghost" onClick={() => act("arrive")}>
              <CarFront /> Arrive
            </Button>
            <Button variant="ghost" onClick={() => act("leave")}>
              <LogOut /> Depart
            </Button>
            <Button variant="ghost" onClick={() => act("pedestrian")}>
              <Footprints /> Pedestrian
            </Button>
            <Button variant="ghost" onClick={() => act("rush")}>
              <TrafficCone /> Rush hour
            </Button>
          </div>
          <div className="pairs">
            <label className="field">
              Conditions
              <select
                className="select"
                value={sim.weather}
                onChange={(e) => act("weather", e.target.value)}
              >
                {Object.entries(weather).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              Speed
              <select
                className="select"
                value={sim.simSpeed}
                onChange={(e) => act("speed", e.target.value)}
              >
                {[0.5, 1, 2, 3].map((x) => (
                  <option key={x} value={x}>
                    {x}×
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div>{options}</div>
          <div className="stack tight">
            <Button
              variant="ghost"
              className="btn-block"
              onClick={() => act("legacy")}
            >
              {sim.detectionMode === "ai"
                ? "Compare with a simple threshold"
                : "Return to normal detection"}
            </Button>
            <small>
              Simulated threshold errors now: {sim.metrics.activeLegacyErrors}
            </small>
          </div>
          <Button
            variant="danger"
            className="btn-block"
            onClick={async () => {
              if (
                (await ask({
                  title: "Reset the demo?",
                  body: "This clears demo passes, traffic and demo history. Camera lots are not affected.",
                  action: "Reset demo",
                  danger: true,
                })) &&
                (await act("reset"))
              )
                toast("Demo reset.");
            }}
          >
            <RotateCcw /> Reset demo
          </Button>
        </section>
      </div>
      <Metrics>
        <Metric label="Guided arrivals" value={sim.metrics.vehiclesGuided} />
        <Metric label="CO₂ saved" value={sim.metrics.co2SavedGrams + " g"} />
        <Metric label="Fuel saved" value={sim.metrics.fuelSavedMl + " ml"} />
        <Metric
          label="Idling avoided"
          value={sim.metrics.idlingSavedSeconds + " s"}
        />
      </Metrics>
      <small>
        Modelled, not measured. Assumes 0.308 g of CO₂ per second and 7.9 ml of
        fuel per idle minute.
      </small>
    </div>
  );
}
