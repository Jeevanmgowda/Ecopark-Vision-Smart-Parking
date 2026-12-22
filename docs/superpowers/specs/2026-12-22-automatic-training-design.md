# Automatic training and a stronger occupancy model

Approved 2026-12-22. Work goes to `claude/gifted-shannon-ookls6`; `main` deploys to production, so it is merged separately.

## Why
An audit of every recording and PKLot photo found known cameras accurate (97-100%), but dusk, fog and night-rain clips at 75-88%, and cameras without their own model showing about 18% of free bays as taken. Adding a camera needed several manual tools.

## Goals
- One command, or a Train button in the laptop version, turns labelled data into a tested camera model.
- A stronger generic network, still run by OpenCV on one hosted CPU.
- Before and after scores measured on data the models never trained on.
- Library predictions brought up to date. 160 PKLot photos have no labels in the published dataset; the library says so.

## Not goals
Training on the hosted site (short-lived container, 4 MB uploads), automatic labelling, a promise of 100% accuracy.

## Approaches
1. **Shared generic model plus a fine-tuned model per camera (chosen).** Builds on `calibration.json`, which the engine already matches by bay outline.
2. One larger model for everything: simpler, but the audit shows camera-specific models are far more accurate on fixed cameras.
3. A detector such as YOLO: finds cars rather than bays, needs different labels and is too slow for the hosted CPU.

## Parts
- `ecopark/parknet.py`: residual network with squeeze-and-excitation attention. It sees each crop raw and contrast-normalised. Augmentation covers night, fog, rain, glare and shadow.
- `tools/train_camera.py`: trains the generic model on the same training cameras as before; UFPR05 and CNR-EXT 9 stay unseen.
- `tools/auto_train.py`: checks input, splits by day (or time block), fine-tunes, picks a cutoff on selection days, scores once on test days, then installs only if accuracy improves and no more taken bays are shown free.
- Input: photos with PKLot-style XML, or videos with a `.truth.json`.
- `/local/train`: admin only, starts the same command as a subprocess, refused on the hosted app.

## Constraints
Models are regular Git files, not LFS: the Docker build resolves LFS pointers from one pinned commit.
