# EcoPark camera training and replay

This run uses the existing data/patches.npz cache. Of 104,239 entries, 80,277 were real crops from PKLot, CNRPark and CNR-EXT. The loader excluded simulated video crops and removed 16 exact duplicates or conflicts. Hashing checks identical pixels, not visually similar images. This is a camera-group split, not a guarantee of geographic independence.

| Partition | Groups | Patches |
|---|---|---:|
| Train | PUCPR, CNRPark A and B, CNR-EXT 1 through 7 | 56,275 |
| Validation | UFPR04 and CNR-EXT 8 | 11,996 |
| Test | UFPR05 and CNR-EXT 9 | 11,990 |

The compact CNN trained for eight epochs on CPU. Validation selected epoch 1 based on mean accuracy and occupied F1. Later epochs did not improve that score. The calibrated HOG-SVM used 20,000 sampled training crops. Validation selected a blend of 45% CNN and 55% SVM with an occupied cutoff above 0.45. The ONNX export matched PyTorch within tolerance on 64 validation examples.

## Frozen test results

Occupied is the positive class. Counts cover individual observations of spaces, not distinct vehicles.

| Model | Accuracy | Precision | Recall | F1 | Occupied called free | Free called occupied |
|---|---:|---:|---:|---:|---:|---:|
| CNN | 89.36% | 84.47% | 96.47% | 90.07% | 212 | 1064 |
| HOG-SVM | 86.31% | 81.39% | 94.17% | 87.31% | 350 | 1292 |
| Blend | 88.11% | 81.86% | 97.93% | 89.18% | 124 | 1302 |

The blend reached 94.47% accuracy on CNR-EXT 9 and 81.75% on UFPR05. Test on the intended camera before using it to guide real drivers. The CNN is stronger on overall accuracy and precision. The blend is more conservative when advertising a free space. Existing live defaults are unchanged.

The blend in this table is the original 45/55 choice. It was later retuned to 65% CNN and 35% SVM at a 0.55 cutoff, which scores 91.12% on the same test cameras. See reports/camera_evaluation.json and `python -m tools.retune_ensemble`.

## Replay

The six clean clips contain 278 original photographs. Each image appears four times at 8 fps. The manifest gives original capture times and frame offsets. The labeled clips share source material with the existing dataset. Avoid adding the same images twice or treating the demo as an independent benchmark.

The prediction video uses the blend on 93 distinct UFPR05 images with 40 annotated spaces each. It skips three unknown labels in evaluation. The two days were mostly occupied, so their replay accuracy is higher than the balanced test score. Predictions can miss empty spaces. The camera is fixed and time is compressed.

## Reproduce from the repository root in PowerShell

Use the existing project environment with PyTorch, ONNX and the original data cache. The video scripts use imageio-ffmpeg 0.8.2. Re-running replaces the generated camera outputs.

    .venv/Scripts/python.exe -m pip install imageio-ffmpeg==0.8.2
    .venv/Scripts/python.exe -m tools.make_camera_clips
    .venv/Scripts/python.exe -m tools.train_camera
    .venv/Scripts/python.exe -m tools.render_camera_demo

See models/camera_real/metrics.json for epoch and subgroup results, split.npz for row indices, and reports/camera_demo.json for replay evaluation. The replay is an offline demonstration.
