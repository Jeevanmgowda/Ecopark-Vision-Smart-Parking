import os
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from ecopark import load_config  # noqa: E402
from ecopark.emissions import EmissionsModel  # noqa: E402
from ecopark.display import sign_message  # noqa: E402


@pytest.fixture
def em():
    return EmissionsModel(load_config())


def test_search_time_grows_with_occupancy(em):
    assert em.unguided_seconds(0.0) == pytest.approx(45)
    assert em.unguided_seconds(0.5) == pytest.approx(90)
    assert em.unguided_seconds(0.9) == pytest.approx(450)
    assert em.unguided_seconds(1.0) == 900


def test_fuel_and_co2(em):
    litres = em.litres(3600)  # one hour of crawling
    assert litres == pytest.approx(1.5)
    co2 = em.co2_kg(1.0)
    assert co2 == pytest.approx(0.7 * 2.31 + 0.3 * 2.68)


def test_guidance_saves_emissions_and_errors_cost(em):
    em.record_arrival(0.8, distance_px=200, correct=True)
    s1 = em.summary()
    assert s1["co2_kg_saved"] > 0 and s1["reduction_pct"] > 50
    em.reset()
    em.record_arrival(0.0, distance_px=200, correct=False)
    s2 = em.summary()
    assert s2["search_min_guided"] * 60 > 60  # re-search penalty applied


def test_turned_away_counts_full_search(em):
    em.record_turned_away()
    s = em.summary()
    assert s["turned_away_saved"] == 1
    assert s["search_min_unguided"] == pytest.approx(15)
    assert s["search_min_guided"] == 0


def test_sign_messages():
    assert sign_message(0, 20)["line1"] == "LOT FULL"
    m = sign_message(5, 20, "B4", "RIGHT")
    assert m["line1"] == "5 FREE / 20" and "B4" in m["line2"]


def test_history_groups_arrivals_by_hour_and_occupancy(em):
    rows = [
        {"hour": 7, "before": 5, "capacity": 10, "arrivals": 2, "observed": 600},
        {"hour": 7, "before": 9, "capacity": 10, "arrivals": 1, "observed": 60},
        {"hour": 6, "before": 10, "capacity": 10, "arrivals": 0, "observed": 30},
    ]
    out = em.history(rows, metres=30)
    assert [h["hour"] for h in out["hours"]] == [6, 7]
    busy = out["hours"][1]
    assert busy["arrivals"] == 3 and busy["observed"] == 660
    assert busy["unguided"] == pytest.approx(2 * 90 + 450)
    assert busy["guided"] == pytest.approx(3 * 10)
    assert [b["arrivals"] for b in out["bands"]] == [0, 0, 2, 0, 1]
