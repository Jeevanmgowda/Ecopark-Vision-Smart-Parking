"""Emissions model: cruising-for-parking vs. guided parking.

Unguided search time grows with occupancy (Shoup, 2006):  t = t0 / (1 - occ),
capped at max_search (driver gives up and leaves - fully wasted trip).
Guided: driver reads the entry display and drives straight to the free slot;
if the lot is full the sign says so and the car never enters (0 s wasted).
If the detector was wrong (sent to an occupied bay) a re-search penalty applies.
"""


class EmissionsModel:
    def __init__(self, cfg):
        e = cfg["emissions"]
        self.e = e
        self.reset()

    def reset(self):
        self.cars = 0
        self.turned_away_saved = 0
        self.seconds_unguided = 0.0
        self.seconds_guided = 0.0
        self.wrong_guidance = 0

    # ---------------------------------------------------------------- physics
    def unguided_seconds(self, occ):
        e = self.e
        if occ >= 0.999:
            return float(e["max_search_seconds"])
        return float(min(e["max_search_seconds"], e["base_search_seconds"] / max(1e-3, 1.0 - occ)))

    def guided_seconds(self, distance_px, correct=True):
        e = self.e
        t = (distance_px or 0) * e["metres_per_pixel"] / e["guided_speed_mps"]
        if not correct:
            t += e["wrong_guidance_penalty_seconds"]
        return float(t)

    def litres(self, seconds):
        return seconds / 3600.0 * self.e["crawl_fuel_lph"]

    def co2_kg(self, litres):
        e = self.e
        f = e["petrol_share"] * e["co2_kg_per_l_petrol"] + (1 - e["petrol_share"]) * e["co2_kg_per_l_diesel"]
        return litres * f

    # ---------------------------------------------------------------- accounting
    def record_arrival(self, occ_before, distance_px, correct=True):
        u = self.unguided_seconds(occ_before)
        g = self.guided_seconds(distance_px, correct)
        self.cars += 1
        self.seconds_unguided += u
        self.seconds_guided += g
        if not correct:
            self.wrong_guidance += 1
        return u, g

    def record_turned_away(self):
        """Lot full: sign says FULL so the driver never enters (saves a full futile search)."""
        u = float(self.e["max_search_seconds"])
        self.turned_away_saved += 1
        self.seconds_unguided += u
        return u, 0.0

    def history(self, rows, metres):
        """Search time per hour and per 20% occupancy band, from grouped occupancy readings.

        rows: {hour, before, capacity, arrivals, observed}; `before` is the occupied count each
        arrival found. metres is the average drive from the entrance to a bay.
        """
        guided = metres / self.e["guided_speed_mps"]
        hours, bands = {}, [{"from": 20 * i, "arrivals": 0, "unguided": 0.0, "guided": 0.0} for i in range(5)]
        for r in rows:
            occ, n = r["before"] / r["capacity"], int(r["arrivals"])
            hour = hours.setdefault(
                int(r["hour"]), {"hour": int(r["hour"]), "observed": 0, "arrivals": 0, "unguided": 0.0, "guided": 0.0}
            )
            hour["observed"] += int(r["observed"])
            for part in (hour, bands[min(4, int(occ * 5))]):
                part["arrivals"] += n
                part["unguided"] += n * self.unguided_seconds(occ)
                part["guided"] += n * guided
        return {"hours": [hours[h] for h in sorted(hours)], "bands": bands}

    def summary(self):
        lu, lg = self.litres(self.seconds_unguided), self.litres(self.seconds_guided)
        cu, cg = self.co2_kg(lu), self.co2_kg(lg)
        saved_l = max(0.0, lu - lg)
        saved_co2 = max(0.0, cu - cg)
        n = max(1, self.cars + self.turned_away_saved)
        return {
            "cars": self.cars,
            "turned_away_saved": self.turned_away_saved,
            "wrong_guidance": self.wrong_guidance,
            "search_min_unguided": self.seconds_unguided / 60.0,
            "search_min_guided": self.seconds_guided / 60.0,
            "avg_search_s_unguided": self.seconds_unguided / n,
            "avg_search_s_guided": self.seconds_guided / n,
            "fuel_l_unguided": lu,
            "fuel_l_guided": lg,
            "fuel_l_saved": saved_l,
            "co2_kg_unguided": cu,
            "co2_kg_guided": cg,
            "co2_kg_saved": saved_co2,
            "money_saved": saved_l * self.e["fuel_price_per_l"],
            "currency": self.e["currency"],
            "tree_days_equiv": saved_co2 / self.e["tree_kg_co2_per_year"] * 365.0,
            "reduction_pct": (100.0 * (1 - cg / cu)) if cu > 0 else 0.0,
        }
