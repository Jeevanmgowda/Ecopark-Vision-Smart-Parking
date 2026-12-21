import { check, field } from "./accounts.mjs";
import clips from "./clips.generated.json" with { type: "json" };

export function selectSource({ lot, input, now, owner }) {
  const id = field(input.id, 120, 1);
  const same = lot.source?.id === id;
  check(
    !lot.passes.length || same,
    "Finish existing passes before changing the source.",
    409,
  );
  if (id === "demo") {
    delete lot.source;
    lot.last = 0;
    return;
  }
  if (id === "live") {
    const bays = input.bays;
    check(
      Array.isArray(bays) && bays.length > 0 && bays.length <= 60,
      "Mark 1–60 parking spaces.",
      400,
    );
    if (same && lot.passes.length)
      check(
        lot.source.bays.length === bays.length && lot.source.owner === owner,
        "Finish existing passes before changing the layout.",
        409,
      );
    lot.source = {
      id,
      owner,
      start: now,
      bays: bays.map(({ x, y, occupied }, i) => {
        check(
          Number.isFinite(x) &&
            Number.isFinite(y) &&
            x >= 0 &&
            y >= 0 &&
            x <= 1 &&
            y <= 1 &&
            typeof occupied === "boolean",
          "Invalid camera data.",
          400,
        );
        return {
          id: "L-" + (i + 1),
          x,
          y,
          state: occupied ? "occupied" : "free",
          distance: Math.hypot(x - 0.5, 1 - y),
        };
      }),
    };
    return;
  }
  const clip = Object.hasOwn(clips, id) ? clips[id] : null;
  check(
    clip &&
      Number.isInteger(input.frame) &&
      input.frame >= 0 &&
      input.frame < clip.rows.length,
    "Select a labeled recording.",
    400,
  );
  lot.source = {
    id,
    start: now,
    frame: input.frame,
    playing: input.playing === true,
  };
}

export function observe(lot, now) {
  const src = lot.source;
  if (src.id === "live") {
    const fresh = now - src.start < lot.config.staleSeconds;
    return {
      fresh,
      source: { id: "live", title: "Browser camera" },
      bays: src.bays
        .map((b) => ({ ...b, state: fresh ? b.state : "offline" }))
        .sort((a, b) => a.distance - b.distance),
    };
  }
  const clip = clips[src.id];
  const frame =
    (src.frame +
      (src.playing
        ? Math.floor(Math.max(0, now - src.start) / clip.step)
        : 0)) %
    clip.rows.length;
  return {
    fresh: true,
    source: { id: src.id, title: clip.title, frame, playing: src.playing },
    bays: clip.points
      .map(([x, y], i) => ({
        id: "P-" + String(i + 1).padStart(2, "0"),
        x,
        y,
        distance: Math.hypot(x - 0.5, 1 - y),
        state:
          clip.rows[frame][i] === 1
            ? "occupied"
            : clip.rows[frame][i] === 0
              ? "free"
              : "unknown",
      }))
      .sort((a, b) => a.distance - b.distance),
  };
}
