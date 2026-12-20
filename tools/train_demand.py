"""Time-ordered PKLot forecasting, independent of the image classifier."""

import datetime as dt
import json
import xml.etree.ElementTree as et
from pathlib import Path

import joblib
import numpy as np
from sklearn.ensemble import GradientBoostingRegressor

from ecopark import data_root

OUT = Path("models/camera_real")


def daily(root):
    days = {}
    for file in sorted(root.glob("*/*/*.xml")):
        if not file.with_suffix(".jpg").is_file():
            continue
        try:
            ts = dt.datetime.strptime(file.stem, "%Y-%m-%d_%H_%M_%S")
        except ValueError:
            continue
        labels = [x.get("occupied") for x in et.parse(file).iter("space")]
        if labels and all(x in ("0", "1") for x in labels):
            days.setdefault(ts.date(), {})[ts] = labels.count("0")
    return days


def pairs(days, dates, minutes):
    for day in dates:
        series = days[day]
        for ts, count in series.items():
            target = ts + dt.timedelta(minutes=minutes)
            match = min(series, key=lambda d: abs(d - target))
            if abs(match - target).total_seconds() <= 90:
                yield [ts.hour + ts.minute / 60, ts.weekday(), count], series[match]


def train():
    models, report = {}, {}
    for root in sorted((Path(data_root()) / "PKLot/PKLot/PKLot").iterdir()):
        if not root.is_dir():
            continue
        days = daily(root)
        dates = sorted(days)
        a, b = int(0.6 * len(dates)), int(0.8 * len(dates))
        if a < 3:
            continue
        report[root.name] = {}
        for hz in (15, 30, 60):
            parts = [
                list(pairs(days, d, hz)) for d in (dates[:a], dates[a:b], dates[b:])
            ]
            if min(map(len, parts)) < 5 or len(parts[0]) < 40:
                continue
            (x, y), (v, z), (t, u) = [
                (np.array(x), np.array(y)) for x, y in (zip(*p) for p in parts)
            ]
            model = GradientBoostingRegressor(
                random_state=42, max_depth=2, n_estimators=60, loss="absolute_error"
            ).fit(x, y)

            def compare(f, l, model=model):
                return [
                    round(float(np.mean(abs(l - est))), 3)
                    for est in (f[:, 2], model.predict(f).round())
                ]

            baseline, learned = compare(v, z)
            selected = learned < baseline
            if selected:
                models[(root.name, hz)] = model
            report[root.name][str(hz)] = {
                "samples": list(map(len, parts)),
                "validation": [baseline, learned],
                "test": compare(t, u),
                "choice": "boosting" if selected else "persistence",
                "validation_start": str(dates[a]),
                "test_start": str(dates[b]),
            }
    print(report)
    joblib.dump(models, OUT / "demand.joblib")
    (OUT / "forecast.json").write_text(json.dumps(report, indent=2))


if __name__ == "__main__":
    train()
