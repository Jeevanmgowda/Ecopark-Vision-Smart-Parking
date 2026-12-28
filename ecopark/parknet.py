"""ParkNet: the occupancy network, its augmentation and its training loop (needs PyTorch).

A small residual network with squeeze-and-excitation attention. Each crop is seen twice, raw
and contrast-normalised, so a dark or foggy bay still shows its edges. It exports to plain
ONNX and runs through cv2.dnn, so the app itself never needs PyTorch.
"""

import copy
import math
import time

import numpy as np
import torch
import torch.nn.functional as F
from torch import nn

WIDTHS = (24, 32, 56, 96)
MISS_COST = 2.0  # showing a taken bay as free costs twice as much as hiding a free one


def conv(a, b, k=3, stride=1):
    return nn.Sequential(nn.Conv2d(a, b, k, stride, k // 2, bias=False), nn.BatchNorm2d(b))


class Attention(nn.Module):
    """Squeeze-and-excitation: reweights channels from their average over the crop."""

    def __init__(self, width):
        super().__init__()
        self.down, self.up = nn.Conv2d(width, width // 4, 1), nn.Conv2d(width // 4, width, 1)

    def forward(self, x):
        k = F.avg_pool2d(x, x.shape[-1])
        return x * torch.sigmoid(self.up(F.relu(self.down(k))))


class Block(nn.Module):
    def __init__(self, a, b, stride):
        super().__init__()
        self.body = nn.Sequential(conv(a, b, stride=stride), nn.ReLU(), conv(b, b), Attention(b))
        self.skip = nn.Identity() if a == b and stride == 1 else conv(a, b, 1, stride)

    def forward(self, x):
        return F.relu(self.body(x) + self.skip(x))


class ParkNet(nn.Module):
    def __init__(self, widths=WIDTHS):
        super().__init__()
        a, b, c, d = widths
        self.level = nn.InstanceNorm2d(3)
        self.stem = nn.Sequential(conv(6, a, stride=2), nn.ReLU())
        self.blocks = nn.Sequential(Block(a, b, 2), Block(b, c, 2), Block(c, c, 1), Block(c, d, 2))
        self.drop, self.head = nn.Dropout(0.2), nn.Linear(d, 2)

    def forward(self, x):
        x = self.stem(torch.cat([x, 0.25 * self.level(x)], 1))
        x = self.blocks(x)
        return self.head(self.drop(torch.flatten(F.avg_pool2d(x, 4), 1)))


# ------------------------------------------------------------------ augmentation
def _streaks(n, rng):
    """Rain masks: short slanted lines, as a camera sees them after a bay is cropped."""
    import cv2

    out = np.zeros((n, 64, 64), np.float32)
    for m in out:
        dx = int(rng.integers(-6, 7))
        for _ in range(int(rng.integers(2, 14))):
            x, y, ln = int(rng.integers(0, 64)), int(rng.integers(-10, 60)), int(rng.integers(6, 34))
            cv2.line(m, (x, y), (x + dx, y + ln), 1.0, 1)
    return torch.from_numpy(out)[:, None]


class Augment:
    def __init__(self, seed):
        self.rng = np.random.default_rng(seed)
        self.rain = _streaks(512, self.rng)
        axis = torch.linspace(-1, 1, 64)
        self.yy, self.xx = torch.meshgrid(axis, axis, indexing="ij")

    def __call__(self, x):
        n = len(x)

        def u(lo, hi, *shape):
            return torch.empty(n, *(shape or (1, 1, 1))).uniform_(lo, hi)

        def some(p):
            return (torch.rand(n, 1, 1, 1) < p).float()

        flip = some(0.5)
        x = flip * x.flip(3) + (1 - flip) * x
        flip = some(0.5)
        x = flip * x.flip(2) + (1 - flip) * x
        # Outlines are never drawn perfectly: shift, scale and turn the crop slightly.
        a, s = u(-0.12, 0.12)[:, 0, 0, 0], u(0.88, 1.1)[:, 0, 0, 0]
        t = torch.empty(n, 2).uniform_(-0.1, 0.1)
        m = torch.stack([s * a.cos(), -s * a.sin(), t[:, 0], s * a.sin(), s * a.cos(), t[:, 1]], 1)
        x = F.grid_sample(x, F.affine_grid(m.view(n, 2, 3), x.shape, align_corners=False),
                          padding_mode="reflection", align_corners=False)
        # A cast shadow with a soft straight edge.
        ang = u(0, 2 * math.pi)
        side = torch.sigmoid((self.xx * ang.cos() + self.yy * ang.sin() - u(-0.8, 0.8)) * u(4, 25))
        x = x * (1 - some(0.3) * side * u(0.25, 0.65))
        x = x * u(0.7, 1.3) + torch.empty(n, 3, 1, 1).uniform_(-0.06, 0.06)
        haze = some(0.15) * u(0.2, 0.75)
        x = x * (1 - haze) + haze * u(0.5, 0.85)
        x = x.clamp(0, 1)
        dark = some(0.2)
        x = dark * (x * u(0.1, 0.55)) + (1 - dark) * x
        pick = torch.from_numpy(self.rng.integers(0, len(self.rain), n))
        x = x + some(0.15) * self.rain[pick] * u(0.08, 0.4)
        x = x + some(0.4) * u(0.005, 0.03) * torch.randn_like(x)
        soft = some(0.15)
        x = soft * F.avg_pool2d(x, 3, 1, 1, count_include_pad=False) + (1 - soft) * x
        return x.clamp_(0, 1)


# ------------------------------------------------------------------ training
def tensor(X):
    return torch.from_numpy(np.ascontiguousarray(X)).permute(0, 3, 1, 2).float().div_(255)


@torch.no_grad()
def predict(net, X, batch=512):
    net.eval()
    return np.concatenate([net(tensor(X[i : i + batch])).softmax(1)[:, 1].numpy() for i in range(0, len(X), batch)])


def cost(y, busy):
    """Share of free bays hidden, plus MISS_COST times the share of taken bays shown free."""
    free, taken = y == 0, y == 1
    return (float(np.mean(busy[free])) if free.any() else 0.0) + MISS_COST * (
        float(np.mean(~busy[taken])) if taken.any() else 0.0
    )


def best_cutoff(y, p, grid=np.arange(0.1, 0.91, 0.01)):
    return float(min(grid, key=lambda c: (round(cost(y, p > c), 6), abs(c - 0.5))))


def fit(X, y, train, select, epochs, lr, init=None, weight=None, seed=42, batch=256, log=print):
    """Train on `train`, keep the epoch that does best on `select` (the last one if None). Returns (net, history).

    weight: relative chance of drawing each training row (default: classes balanced).
    init: a state_dict to fine-tune from.
    """
    torch.manual_seed(seed)
    rng = np.random.default_rng(seed)
    net = ParkNet()
    if init is not None:
        net.load_state_dict(init)
    if weight is None:
        weight = 1 / np.bincount(y[train], minlength=2)[y[train]]
    weight = weight / weight.sum()
    ema = copy.deepcopy(net)
    augment = Augment(seed)
    opt = torch.optim.AdamW(net.parameters(), lr, weight_decay=0.02)
    steps = math.ceil(len(train) / batch)
    sched = torch.optim.lr_scheduler.OneCycleLR(opt, lr, epochs=epochs, steps_per_epoch=steps, pct_start=0.2)
    history, best, kept, start = [], None, None, time.time()
    for epoch in range(epochs):
        net.train()
        order = rng.choice(train, len(train), p=weight)
        total = 0.0
        for k in range(steps):
            idx = order[k * batch : (k + 1) * batch]
            if len(idx) < 2:
                continue
            loss = F.cross_entropy(net(augment(tensor(X[idx]))), torch.from_numpy(y[idx]).long(), label_smoothing=0.03)
            opt.zero_grad(set_to_none=True)
            loss.backward()
            nn.utils.clip_grad_norm_(net.parameters(), 2.0)
            opt.step()
            sched.step()
            total += float(loss.detach())
            with torch.no_grad():
                # Averaged weights are steadier than the last step's.
                d = min(0.995, (epoch * steps + k + 1) / (epoch * steps + k + 10))
                for a, b in zip(ema.state_dict().values(), net.state_dict().values()):
                    a.copy_(a * d + b * (1 - d)) if a.is_floating_point() else a.copy_(b)
        row = {"epoch": epoch + 1, "loss": total / steps}
        note = ""
        if select is not None:
            p = predict(ema, X[select])
            cutoff = best_cutoff(y[select], p)
            row |= {"cutoff": cutoff, "accuracy": float(np.mean((p > cutoff) == y[select])), "cost": cost(y[select], p > cutoff)}
            note = f"  selection accuracy {100 * row['accuracy']:.2f}%  cost {row['cost']:.4f}"
        history.append(row)
        log(f"epoch {epoch + 1}/{epochs}  loss {row['loss']:.4f}{note}  {time.time() - start:.0f}s")
        if select is None or best is None or row["cost"] < best:
            best, kept = row.get("cost"), copy.deepcopy(ema.state_dict())
    net.load_state_dict(kept)
    return net.eval(), history


def export(net, path, check):
    """Write ONNX and confirm OpenCV, which runs it in the app, gives the same answers."""
    from .training import export_onnx, predict_cnn_onnx

    export_onnx(net.eval(), str(path))
    np.testing.assert_allclose(predict(net, check), predict_cnn_onnx(str(path), check), atol=2e-3)
