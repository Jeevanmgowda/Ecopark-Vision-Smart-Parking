import {
  BOTTOM_AISLE_Y,
  CANVAS_HEIGHT,
  CANVAS_WIDTH,
  ENTRY_SPINE_X,
  EXIT_SPINE_X,
  SLOT_H,
  SLOT_W,
  TOP_AISLE_Y,
} from "./engine/parkingLayout";
import type { Bay } from "./types";

type Side = "up" | "down" | "left" | "right";
export type Box = {
  id: string;
  /** Centre and size in scene units. */
  x: number;
  y: number;
  w: number;
  h: number;
  /** The side that cars drive in from. Unknown for camera lots. */
  open?: Side;
};
export type Scene = {
  x: number;
  y: number;
  w: number;
  h: number;
  bays: Box[];
  turned: boolean;
  /** Projects a point of the simulated lot, which has known roads. */
  road?: (x: number, y: number) => [number, number];
};

export const aisles = [TOP_AISLE_Y, BOTTOM_AISLE_Y];
export const spines = { entry: ENTRY_SPINE_X, exit: EXIT_SPINE_X };

/**
 * Lays bays out for drawing. The simulated lot has real roads and bay sizes,
 * and turns a quarter clockwise on tall screens. Bays stay easy to tap and the
 * entry comes first, at the top.
 * Camera lots only have the image position of each bay, so they get equal
 * boxes that just fit between neighbours, cropped to where the bays are.
 */
export function layout(bays: Bay[], turned: boolean): Scene {
  if (bays.length && bays.every((b) => b.aisle)) {
    const road = (x: number, y: number): [number, number] =>
      turned ? [CANVAS_HEIGHT - y, x] : [x, y];
    return {
      x: 0,
      y: 0,
      w: turned ? CANVAS_HEIGHT : CANVAS_WIDTH,
      h: turned ? CANVAS_WIDTH : CANVAS_HEIGHT,
      turned,
      road,
      bays: bays.map((b) => {
        const [x, y] = road(b.x * CANVAS_WIDTH, b.y * CANVAS_HEIGHT);
        const below = b.aisle! > b.y;
        return {
          id: b.id,
          x,
          y,
          w: turned ? SLOT_H : SLOT_W,
          h: turned ? SLOT_W : SLOT_H,
          open: turned ? (below ? "left" : "right") : below ? "down" : "up",
        };
      }),
    };
  }
  const W = 1600,
    H = 900;
  const at = bays.map((b) => [b.x * W, b.y * H]);
  let gap = 160;
  at.forEach(([x, y], i) => {
    for (let j = 0; j < i; j++)
      gap = Math.min(gap, Math.hypot(x - at[j][0], y - at[j][1]));
  });
  const w = Math.max(14, gap * 0.9),
    h = w * 1.3,
    pad = w * 0.9;
  const xs = at.map((p) => p[0]),
    ys = at.map((p) => p[1]);
  const x0 = Math.min(...xs) - w / 2 - pad,
    y0 = Math.min(...ys) - h / 2 - pad;
  return {
    x: x0,
    y: y0,
    w: Math.max(...xs) + w / 2 + pad - x0,
    h: Math.max(...ys) + h / 2 + pad - y0,
    turned: false,
    bays: bays.map((b, i) => ({ id: b.id, x: at[i][0], y: at[i][1], w, h })),
  };
}

/** The closest pickable bay in an arrow key's direction. */
export function neighbour(boxes: Box[], from: string, key: string) {
  const a = boxes.find((b) => b.id === from);
  if (!a) return;
  const dir = {
    ArrowLeft: [-1, 0],
    ArrowRight: [1, 0],
    ArrowUp: [0, -1],
    ArrowDown: [0, 1],
  }[key];
  if (!dir) return;
  let best: Box | undefined,
    cost = Infinity;
  for (const b of boxes) {
    const along = (b.x - a.x) * dir[0] + (b.y - a.y) * dir[1];
    const across = Math.abs((b.x - a.x) * dir[1]) + Math.abs((b.y - a.y) * dir[0]);
    if (along <= 1 || across > along * 2) continue;
    if (along + across * 2.5 < cost) {
      cost = along + across * 2.5;
      best = b;
    }
  }
  return best?.id;
}
