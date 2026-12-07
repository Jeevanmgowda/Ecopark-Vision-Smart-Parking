"""Synthetic overhead parking-lot camera.

Renders a top-down view of a lot with painted bays, cars of many colours
(including near-black cars, the hard case for thresholding), shadows, a
day/night lighting cycle and sensor noise. Cars arrive as a Poisson process
whose rate follows a daily demand curve; stays are exponentially distributed.
Ground-truth occupancy is exact, so detection accuracy can be measured live.
"""
import math

import cv2
import numpy as np

from .layout import centroid, default_layout

CAR_COLOURS = [  # BGR
    (25, 25, 28), (35, 35, 40), (60, 60, 65),            # black / charcoal
    (225, 225, 228), (245, 245, 245), (180, 180, 185),   # white / silver
    (40, 40, 170), (30, 30, 120),                        # reds
    (150, 80, 30), (110, 50, 20),                        # blues
    (60, 110, 60), (40, 150, 200), (80, 160, 220),       # green / orange / yellow-ish
    (120, 100, 90),                                      # grey-brown
]


def demand_curve(hour):
    """Relative arrival demand (0..1) over a day: morning and evening peaks."""
    h = hour % 24
    morning = math.exp(-((h - 9.5) ** 2) / (2 * 1.6 ** 2))
    midday = 0.55 * math.exp(-((h - 13.5) ** 2) / (2 * 2.0 ** 2))
    evening = 0.8 * math.exp(-((h - 18.5) ** 2) / (2 * 1.7 ** 2))
    night = 0.04
    return min(1.0, night + morning + midday + evening)


def daylight(hour):
    """0 = night, 1 = noon."""
    h = hour % 24
    if h < 5.5 or h > 19.5:
        return 0.0
    return max(0.0, math.sin(math.pi * (h - 5.5) / 14.0))


class Car:
    __slots__ = ("colour", "w", "h", "dx", "dy", "depart", "flip", "kind")

    def __init__(self, rng, depart):
        self.colour = CAR_COLOURS[rng.integers(len(CAR_COLOURS))]
        self.w = int(rng.integers(50, 62))
        self.h = int(rng.integers(100, 128))
        self.dx = int(rng.integers(-5, 6))
        self.dy = int(rng.integers(-6, 7))
        self.depart = depart
        self.flip = bool(rng.integers(2))
        self.kind = int(rng.integers(3))  # sedan / hatch / suv roof style


class ParkingSimulator:
    def __init__(self, cfg, seed=7):
        self.cfg = cfg
        self.sim_cfg = cfg["simulation"]
        self.W, self.H = cfg["frame"]["width"], cfg["frame"]["height"]
        self.slots = default_layout(cfg)
        self.polys = [s["poly"] for s in self.slots]
        ent = cfg["entrance"]
        self.entrance = (ent["x"], ent["y"])
        self.seed = seed
        self.arrival_multiplier = 1.0
        self.seconds_per_frame = float(self.sim_cfg["seconds_per_frame"])
        self.hour_override = None  # fix lighting/time-of-day if set
        self.reset()

    # ------------------------------------------------------------------ state
    def reset(self):
        self.rng = np.random.default_rng(self.seed)
        self.t = self.sim_cfg["start_hour"] * 3600.0  # seconds since day 0 00:00
        self.cars = [None] * len(self.slots)
        self.turned_away = 0
        self.arrivals = 0
        self.departures = 0
        self._base = self._render_base()
        # warm start: a few cars already parked
        for i in range(len(self.slots)):
            if self.rng.random() < 0.15:
                self.cars[i] = Car(self.rng, self.t + self.rng.exponential(self._mean_stay()))

    def _mean_stay(self):
        return self.sim_cfg["mean_stay_minutes"] * 60.0

    @property
    def hour(self):
        return (self.t / 3600.0) % 24

    @property
    def day(self):
        return int(self.t // 86400)

    def truth(self):
        return [1 if c is not None else 0 for c in self.cars]

    def occupancy(self):
        return sum(self.truth()) / len(self.slots)

    def arrival_rate_per_hour(self, hour=None):
        h = self.hour if hour is None else hour
        return self.sim_cfg["peak_arrivals_per_hour"] * demand_curve(h) * self.arrival_multiplier

    # ------------------------------------------------------------------ dynamics
    def step(self, choose_slot=None, dt=None):
        """Advance simulated time. choose_slot(free_truth_indices) -> preferred index or None.

        Returns a list of arrival events: dict(slot, occ_before, guided_choice_correct, turned_away)
        """
        dt = self.seconds_per_frame if dt is None else dt
        self.t += dt
        events = []
        for i, c in enumerate(self.cars):
            if c is not None and c.depart <= self.t:
                self.cars[i] = None
                self.departures += 1
                events.append({"type": "depart", "slot": i})
        lam = self.arrival_rate_per_hour() * dt / 3600.0
        n = self.rng.poisson(lam)
        for _ in range(n):
            free = [i for i, c in enumerate(self.cars) if c is None]
            occ_before = 1.0 - len(free) / len(self.cars)
            if not free:
                self.turned_away += 1
                events.append({"type": "turned_away", "slot": None, "occ_before": 1.0})
                continue
            correct = True
            pick = choose_slot(free) if choose_slot else None
            if pick is None or pick not in free:
                # guidance pointed at an occupied/unknown slot -> driver searches
                correct = pick is None and choose_slot is None
                pick = min(free, key=lambda k: self._dist_to_entrance(k))
            stay = max(10 * 60.0, self.rng.exponential(self._mean_stay()))
            self.cars[pick] = Car(self.rng, self.t + stay)
            self.arrivals += 1
            events.append({"type": "arrive", "slot": pick, "occ_before": occ_before,
                           "guidance_correct": correct})
        return events

    def _dist_to_entrance(self, i):
        cx, cy = centroid(self.polys[i])
        return math.hypot(cx - self.entrance[0], cy - self.entrance[1])

    # ------------------------------------------------------------------ rendering
    def _render_base(self):
        rng = np.random.default_rng(self.seed + 1)
        img = np.full((self.H, self.W, 3), (88, 90, 94), np.float32)
        tex = rng.normal(0, 7, (self.H // 4, self.W // 4)).astype(np.float32)
        tex = cv2.resize(tex, (self.W, self.H), interpolation=cv2.INTER_CUBIC)
        img += tex[..., None]
        img += rng.normal(0, 4, (self.H, self.W, 1)).astype(np.float32)
        # oil stains / cracks for realism
        for _ in range(25):
            x, y = int(rng.integers(0, self.W)), int(rng.integers(0, self.H))
            cv2.ellipse(img, (x, y), (int(rng.integers(6, 18)), int(rng.integers(4, 12))),
                        float(rng.integers(0, 180)), 0, 360, (70, 72, 75), -1)
        img = cv2.GaussianBlur(img, (3, 3), 0)
        lay = self.cfg["layout"]
        paint = (215, 220, 225)
        for row in lay["rows"]:
            y1, y2 = row["y_top"], row["y_bottom"]
            for i in range(lay["slots_per_row"] + 1):
                x = lay["x_start"] + i * lay["slot_width"]
                cv2.line(img, (x, y1), (x, y2), paint, 3)
            # back line
            yb = y1 if row["name"] == "A" else y2
            cv2.line(img, (lay["x_start"], yb),
                     (lay["x_start"] + lay["slots_per_row"] * lay["slot_width"], yb), paint, 3)
        # lane arrows + entrance
        for x in range(160, self.W - 60, 200):
            cv2.arrowedLine(img, (x, 270), (x + 70, 270), (190, 200, 205), 4, tipLength=0.35)
        ex, ey = self.entrance
        cv2.rectangle(img, (0, ey - 45), (12, ey + 45), (40, 200, 240), -1)
        # kerb / planter
        cv2.rectangle(img, (0, 0), (self.W - 1, 18), (70, 110, 70), -1)
        cv2.rectangle(img, (0, self.H - 18), (self.W - 1, self.H - 1), (70, 110, 70), -1)
        return img

    def _draw_car(self, img, i, car):
        x1, y1 = self.polys[i][0]
        x2, y2 = self.polys[i][2]
        cx, cy = (x1 + x2) // 2 + car.dx, (y1 + y2) // 2 + car.dy
        w, h = car.w, car.h
        # shadow
        # shadow (blurred locally around the car only - much faster than full-frame)
        pad = 20
        x0, y0 = max(0, cx - w // 2 - pad), max(0, cy - h // 2 - pad)
        x1, y1 = min(img.shape[1], cx + w // 2 + pad + 8), min(img.shape[0], cy + h // 2 + pad + 8)
        sh = np.zeros((y1 - y0, x1 - x0), np.uint8)
        cv2.rectangle(sh, (cx - w // 2 + 6 - x0, cy - h // 2 + 7 - y0), (cx + w // 2 + 6 - x0, cy + h // 2 + 7 - y0), 255, -1)
        sh = cv2.GaussianBlur(sh, (15, 15), 0).astype(np.float32) / 255.0
        img[y0:y1, x0:x1] *= (1.0 - 0.45 * sh[..., None])
        col = np.array(car.colour, np.float32)
        tl, br = (cx - w // 2, cy - h // 2), (cx + w // 2, cy + h // 2)
        r = 12
        cv2.rectangle(img, (tl[0] + r, tl[1]), (br[0] - r, br[1]), col.tolist(), -1)
        cv2.rectangle(img, (tl[0], tl[1] + r), (br[0], br[1] - r), col.tolist(), -1)
        for px, py in ((tl[0] + r, tl[1] + r), (br[0] - r, tl[1] + r), (tl[0] + r, br[1] - r), (br[0] - r, br[1] - r)):
            cv2.circle(img, (px, py), r, col.tolist(), -1)
        glass = (55, 50, 45) if col.mean() > 90 else (95, 95, 100)
        front = -1 if car.flip else 1
        ws_y = cy - front * int(h * 0.22)
        rw_y = cy + front * int(h * 0.30)
        cv2.rectangle(img, (cx - w // 2 + 6, ws_y - 9), (cx + w // 2 - 6, ws_y + 9), glass, -1)
        cv2.rectangle(img, (cx - w // 2 + 8, rw_y - 6), (cx + w // 2 - 8, rw_y + 6), glass, -1)
        roof = np.clip(col * (1.15 if car.kind == 2 else 0.92) + 8, 0, 255)
        cv2.rectangle(img, (cx - w // 2 + 7, min(ws_y, rw_y) + 10), (cx + w // 2 - 7, max(ws_y, rw_y) - 7),
                      roof.tolist(), -1)
        # mirrors + lights
        my = ws_y + front * 4
        cv2.rectangle(img, (cx - w // 2 - 4, my - 3), (cx - w // 2, my + 3), col.tolist(), -1)
        cv2.rectangle(img, (cx + w // 2, my - 3), (cx + w // 2 + 4, my + 3), col.tolist(), -1)
        ly = cy - front * (h // 2 - 3)
        cv2.circle(img, (cx - w // 2 + 8, ly), 3, (200, 240, 255), -1)
        cv2.circle(img, (cx + w // 2 - 8, ly), 3, (200, 240, 255), -1)
        cv2.rectangle(img, (tl[0], tl[1]), (br[0], br[1]), np.clip(col * 0.6, 0, 255).tolist(), 1)

    def render(self, hour=None, empty=False, noise=True):
        h = self.hour if hour is None else hour
        if self.hour_override is not None and hour is None:
            h = self.hour_override
        img = self._base.copy()
        if not empty:
            for i, c in enumerate(self.cars):
                if c is not None:
                    self._draw_car(img, i, c)
        dl = daylight(h)
        bright = 0.28 + 0.72 * dl
        img *= bright
        if 0 < dl < 0.35:  # dawn / dusk warm tint
            img[..., 2] *= 1.08
            img[..., 0] *= 0.93
        if dl < 0.2:  # streetlights
            glow = np.zeros((self.H, self.W), np.float32)
            for x in (200, 480, 760):
                cv2.circle(glow, (x, 270), 230, 1.0, -1)
            glow = cv2.GaussianBlur(glow, (0, 0), 90) * (0.2 - dl) / 0.2
            img += glow[..., None] * np.array([40, 70, 95], np.float32)
        if noise:
            sigma = 2.5 + 6.0 * (1.0 - dl)
            img += self.rng.normal(0, sigma, img.shape).astype(np.float32)
        out = np.clip(img, 0, 255).astype(np.uint8)
        ex, ey = self.entrance
        cv2.putText(out, "ENTRY", (16, ey - 52), cv2.FONT_HERSHEY_SIMPLEX, 0.5, (40, 200, 240), 1, cv2.LINE_AA)
        return out

    def clock_str(self):
        h = self.hour
        return f"Day {self.day + 1}  {int(h):02d}:{int((h % 1) * 60):02d}"
