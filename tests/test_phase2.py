import os
import sys
from unittest.mock import patch

import cv2
from fastapi.testclient import TestClient
import numpy as np
import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from backend import main, settings  # noqa: E402
from ecopark.detector import TemporalSmoother  # noqa: E402
from ecopark.training import build_mobilenetv3_small, export_onnx, split_train_val_test, tune_ensemble  # noqa: E402


def _fake_member(token):
    if token == "valid-owner-token":
        return {"id": "u1", "email": "owner@example.com", "name": "Owner", "role": "owner", "site_id": "s1", "token": token}
    return None


def test_split_train_val_test_disjoint():
    groups = np.array(["PUCPR"] * 20 + ["CNRPark-B"] * 20 + ["UFPR04"] * 20 + ["UFPR05"] * 20 + ["SIM"] * 20)
    tr, va, te = split_train_val_test(groups)
    assert len(set(tr) & set(va)) == 0
    assert len(set(tr) & set(te)) == 0
    assert len(set(va) & set(te)) == 0
    assert "UFPR05" in set(groups[te])
    assert "CNRPark-B" in set(groups[va])


def test_tune_ensemble_on_val():
    rng = np.random.default_rng(7)
    y_val = rng.integers(0, 2, size=100)
    probs_val = {
        "threshold": rng.uniform(0, 1, size=100),
        "hog_svm": np.where(y_val == 1, 0.7, 0.3),
        "cnn": np.where(y_val == 1, 0.9, 0.1),
    }
    w, thr, acc = tune_ensemble(probs_val, y_val)
    assert acc == 1.0
    assert abs(sum(w.values()) - 1.0) < 1e-3
    assert 0.35 <= thr <= 0.65


def test_mobilenetv3_small_exports_to_cv2_dnn(tmp_path):
    pytest.importorskip("torch")
    pytest.importorskip("onnx")
    net = build_mobilenetv3_small()
    net.eval()
    onnx_fp = str(tmp_path / "mbv3.onnx")
    export_onnx(net, onnx_fp)
    dnn = cv2.dnn.readNetFromONNX(onnx_fp)
    dnn.setInput(np.zeros((2, 3, 64, 64), np.float32))
    out = dnn.forward()
    assert out.shape == (2, 2)


def test_temporal_smoother_reduces_flicker():
    sm = TemporalSmoother(low_thresh=0.35, high_thresh=0.65, frames=3)
    assert sm.update([0.1, 0.9]) == [0, 1]
    # Single-frame noisy spike should not flip state
    assert sm.update([0.55, 0.45]) == [0, 1]
    assert sm.update([0.15, 0.85]) == [0, 1]
    assert sm.flicker_rate["raw"] > sm.flicker_rate["smoothed"]
    # A confident change shows at once.
    assert sm.update([0.9, 0.1]) == [1, 0]
    # An unsure reading held on the other side of the cutoff shows after 3 frames, never sticks.
    assert sm.update([0.4, 0.1]) == [1, 0]
    assert sm.update([0.4, 0.1]) == [1, 0]
    assert sm.update([0.4, 0.1]) == [0, 0]


def test_activate_model_run_downloads_and_reloads(tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "SUPABASE_SECRET_KEY", "")
    monkeypatch.setattr(main, "path", lambda *parts: str(tmp_path.joinpath(*parts)))

    class FakeSB:
        def __init__(self):
            self.updated = []

        def select(self, table, params):
            return [{"id": 7, "artifacts": {"cnn.onnx": "runs/r7/cnn.onnx"}}]

        def storage_download(self, bucket, obj_path):
            assert bucket == "models"
            assert obj_path == "runs/r7/cnn.onnx"
            return b"fake-onnx-bytes"

        def update(self, table, match, values):
            self.updated.append((match, values))
            return []

    fake_sb = FakeSB()
    reloaded = {"n": 0}
    with patch("backend.auth.member_for", side_effect=_fake_member):
        with patch.object(main.Engine, "start", lambda self: None):
            with TestClient(main.app) as client:
                monkeypatch.setattr(main, "sb", fake_sb)

                class FakeClf:
                    available = ["cnn"]

                    def reload(self):
                        reloaded["n"] += 1

                main.engine.clf = FakeClf()
                r = client.post("/api/models/7/activate", headers={"Authorization": "Bearer valid-owner-token"})
                assert r.status_code == 200
                assert r.json()["downloaded"] == ["cnn.onnx"]
                assert (tmp_path / "models" / "cnn.onnx").read_bytes() == b"fake-onnx-bytes"
                assert reloaded["n"] >= 1


def test_blend_choice_penalises_sending_drivers_to_taken_bays():
    from tools.retune_ensemble import choose

    # One in ten of each class is ambiguous: only the cutoff decides which mistake is made.
    y = np.array([0] * 10 + [1] * 10)
    p = np.array([0.1] * 9 + [0.52] + [0.9] * 9 + [0.48])
    cost, _, cutoff = choose(p, p, y, np.array(["A"] * 20))
    assert cutoff < 0.48 and cost == pytest.approx(0.1)
    # A camera with many more crops does not outvote the others.
    big = np.concatenate([np.repeat(y, 50), y])
    clean = np.concatenate([np.repeat(np.where(y, 0.9, 0.1), 50), p])
    cost, _, _ = choose(clean, clean, big, np.array(["B"] * 1000 + ["A"] * 20))
    assert cost == pytest.approx(0.05)
