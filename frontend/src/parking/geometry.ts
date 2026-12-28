export type Point = [number, number];
export type Shape = {
  id: string;
  type: string;
  poly: number[][];
  confidence?: number | null;
  inferred?: string[];
  review?: boolean;
  approved?: boolean;
};

/** Corners clockwise from the top left, whatever order they were clicked in. */
export function clockwise(poly: number[][]): number[][] {
  const cx = poly.reduce((a, p) => a + p[0], 0) / poly.length;
  const cy = poly.reduce((a, p) => a + p[1], 0) / poly.length;
  const turned = [...poly].sort(
    (a, b) => Math.atan2(a[1] - cy, a[0] - cx) - Math.atan2(b[1] - cy, b[0] - cx),
  );
  const first = turned.reduce((m, p, i) => (p[0] + p[1] < turned[m][0] + turned[m][1] ? i : m), 0);
  return [...turned.slice(first), ...turned.slice(0, first)];
}

/** Mirrors the server's check: four corners around one convex area. */
export function convex(poly: number[][]): boolean {
  if (poly.length !== 4) return false;
  const turns = poly.map((a, i) => {
    const b = poly[(i + 1) % 4];
    const c = poly[(i + 2) % 4];
    return (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
  });
  const area = Math.abs(poly.reduce((s, p, i) => s + p[0] * poly[(i + 1) % 4][1] - poly[(i + 1) % 4][0] * p[1], 0)) / 2;
  return area >= 60 && (turns.every((t) => t > 0) || turns.every((t) => t < 0));
}

/** Nearest painted corner or stripe end within `reach`, else the nearest point on a stripe. */
export function snap(p: Point, lines: number[][], corners: number[][], reach: number): Point {
  let best: Point = p;
  let left = reach;
  const spots = [...corners, ...lines.flatMap(([a, b, c, d]) => [[a, b], [c, d]])];
  for (const [x, y] of spots) {
    const d = Math.hypot(x - p[0], y - p[1]);
    if (d < left) [best, left] = [[Number(x), Number(y)], d];
  }
  if (best !== p) return best;
  left = reach * 0.7;
  for (const [a, b, c, d] of lines) {
    const n = (c - a) ** 2 + (d - b) ** 2;
    const t = Math.min(1, Math.max(0, ((p[0] - a) * (c - a) + (p[1] - b) * (d - b)) / (n || 1)));
    const q: Point = [a + t * (c - a), b + t * (d - b)];
    const far = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (far < left) [best, left] = [q, far];
  }
  return best;
}
