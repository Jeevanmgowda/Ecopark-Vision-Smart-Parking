"""Feature extraction shared by training and live inference."""
import cv2
import numpy as np
from skimage.feature import hog as _sk_hog

from .detector import classic_features


def _hog(gray):
    # 9 orientations, 8x8 cells, 2x2 blocks -> 1764-D descriptor (Dalal & Triggs, 2005)
    return _sk_hog(gray, orientations=9, pixels_per_cell=(8, 8), cells_per_block=(2, 2),
                   block_norm="L2-Hys", feature_vector=True)


_CLAHE = cv2.createCLAHE(clipLimit=2.0, tileGridSize=(4, 4))


def hog_color_features(patch_bgr):
    p = patch_bgr if patch_bgr.shape[:2] == (64, 64) else cv2.resize(patch_bgr, (64, 64))
    gray = cv2.cvtColor(p, cv2.COLOR_BGR2GRAY)
    gray = _CLAHE.apply(gray)  # contrast-limited equalization avoids amplifying empty-asphalt noise
    hog = _hog(gray)
    hsv = cv2.cvtColor(p, cv2.COLOR_BGR2HSV)
    hs = cv2.calcHist([hsv], [1], None, [8], [0, 256]).ravel()
    hv = cv2.calcHist([hsv], [2], None, [8], [0, 256]).ravel()
    hist = np.concatenate([hs, hv]) / (64 * 64)
    fg, ed, sd = classic_features(p)
    return np.concatenate([hog, hist, [fg, ed, sd]]).astype(np.float32)


def batch_features(patches):
    return np.stack([hog_color_features(p) for p in patches]) if len(patches) else np.zeros((0, 1783), np.float32)


def cnn_blob(patches):
    """NCHW float32 in [0,1], BGR channel order - identical in training and in cv2.dnn."""
    arr = np.stack([p if p.shape[:2] == (64, 64) else cv2.resize(p, (64, 64)) for p in patches]).astype(np.float32) / 255.0
    return np.ascontiguousarray(arr.transpose(0, 3, 1, 2))
