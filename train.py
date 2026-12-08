"""Train the slot classifiers on real datasets (+ simulator augmentation).

    python train.py                      # uses data/patches.npz if present, plus simulator patches
    python train.py --no-sim --epochs 8  # real data only
    python train.py --test-groups UFPR05 CNR-EXT-camera9

Outputs: models/hog_svm.joblib, models/cnn.onnx, reports/metrics.json
(restart the app, or press "Reload models" on the Model Performance tab).
"""
import argparse

from ecopark.ai_model import OccupancyForecaster
from ecopark import load_config
from ecopark.training import run_training


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--no-sim", action="store_true", help="do not add simulator patches")
    ap.add_argument("--sim-frames", type=int, default=400)
    ap.add_argument("--epochs", type=int, default=6)
    ap.add_argument("--test-groups", nargs="*", default=None, help="lots/cameras held out for testing")
    ap.add_argument("--no-cnn", action="store_true")
    ap.add_argument("--max-train-svm", type=int, default=20000)
    ap.add_argument("--forecaster", action="store_true", help="also retrain the occupancy forecaster")
    a = ap.parse_args()
    rep = run_training(include_sim=not a.no_sim, sim_frames=a.sim_frames, epochs=a.epochs,
                       test_groups=a.test_groups, cnn=not a.no_cnn, max_train_svm=a.max_train_svm)
    print("\n=== Test-set results (held-out lots:", rep["dataset"]["test_groups"], ") ===")
    for m, r in rep["models"].items():
        print(f"  {m:<10} acc {r['accuracy']:.4f}  P {r['precision']:.3f}  R {r['recall']:.3f}  F1 {r['f1']:.3f}")
    if a.forecaster:
        OccupancyForecaster().train_on_simulation(load_config())
        print("forecaster retrained")


if __name__ == "__main__":
    main()
