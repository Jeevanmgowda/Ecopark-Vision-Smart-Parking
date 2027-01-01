# EcoPark Vision

How many spaces are free in a parking lot right now? EcoPark Vision uses camera images to classify individual spaces and shares the occupancy count with drivers, entrance displays and staff.

[Open EcoPark Vision](https://ecopark-vision-smart-parking-2.vercel.app/) · [Local setup](docs/LOCAL.md) · [Contribute](CONTRIBUTING.md)

## Try a recording

1. Open the [camera dashboard](https://ecopark-vision-smart-parking-2.vercel.app/admin?lot=demo#Camera) and choose **Recording**.
2. Select a clip and connect the source. Watch the occupancy count as cars enter or leave.
3. Choose **Camera replay** on another dashboard to follow the same lot. **Demo lot** runs the simulator independently.

## Data and deployment

**[Browse the hosted camera library](https://ecopark-vision-smart-parking-2.vercel.app/?library=1)** · Explore 25 recordings, 3,985 PKLot photographs and 104,239 labeled parking crops. Web copies are compressed. The gallery distinguishes the model splits from excluded samples. Rebuild from the original local data and trained models with `python -m tools.export_web_replays`, `python -m tools.export_library videos` and `python -m tools.export_library` before building the frontend.

For still images, choose **PKLot photos** in Camera. See [deployment notes](docs/CONTAINER.md). In Settings, use Team to invite an administrator. The recipient can use the invitation on the administrator login screen. Under Security, generate a recovery key and save it privately before you need to reset a forgotten password.

**[Start the local prototype](docs/LOCAL.md)** · Run `Start-EcoPark.cmd` on Windows. For a fresh install use `Start-EcoPark.cmd -Build`. Open [Driver](http://127.0.0.1:8077/driver), [Admin](http://127.0.0.1:8077/admin) and [Entrance](http://127.0.0.1:8077/display). The local system uses SQLite, trained camera models and a shared simulator. It works without Supabase credentials.

**[Open day guide](docs/OPEN_DAY.md)** · Exhibit the project with a USB camera, a model car park and toy cars.

**[Use Neon PostgreSQL](docs/POSTGRES.md)** · Configure the direct server URL in `backend/.env` and run `Start-Postgres.cmd` for all four dashboards on port 8078. The offline demo remains separate on 8077.

[Security review and hosting checklist](docs/SECURITY-REVIEW.md) · Read the network camera policy and display sign-in requirements before enabling network access.

[Running it in production](docs/OPERATIONS.md) · Environment variables, release checklist, health checks, backups and rollback. The findings behind them are in the [production audit](docs/PRODUCTION-AUDIT.md).

## Original ParkSense AI cloud application

**EVS Project #38**  ·  PO2, PO3, PO5, PO10  ·  **SDG 11** (Sustainable Cities) · **SDG 13** (Climate Action)

A stationary camera watches a parking bay, and a Raspberry Pi (or any PC) runs a
local image-processing pipeline to find the **empty slots**. The result goes to an
**electronic entry display**, so drivers drive straight to a free bay instead of
idling around the lot looking for one. A live web dashboard shows the detections,
AI forecasts, and the **fuel and CO₂ saved**.

```
 Camera / Video / Simulation / PKLot replay
            │
            ▼
 ┌──────────── Slot layout ────────────┐   config, Hough-transform auto-calibration, or slot editor
 │  perspective-crop each bay (64×64)  │
 └─────────────────┬───────────────────┘
                   ▼
 Pixel-intensity thresholding ─┐
 AI Model A: HOG + SVM ────────┼─► weighted ensemble ─► N-frame debounce ─► free / occupied
 AI Model B: CNN (ONNX) ───────┘
                   │
   ┌───────────────┼──────────────────────┬──────────────────────┐
   ▼               ▼                      ▼                      ▼
 Entry LED sign   Guidance: nearest       Emissions model:        AI occupancy forecast
 "12 FREE →B4"    free bay to entrance    search time vs. CO₂     (+15/30/60 min)
                   │
                   ▼
 Supabase Postgres (snapshots, events, sessions, savings, layouts, tariff, model runs; RLS + Realtime)
                   │
 FastAPI (REST + WebSocket + MJPEG) ─► React dashboard (Supabase Auth) · public entry display · CSV reports
```

## Architecture

| Layer | Tech | Folder |
|---|---|---|
| Database + Auth | **Supabase**: Postgres with row-level security, Auth (email/password), Realtime | migration applied to project `rhtsrqnteawlxbvuythh` |
| Backend | **FastAPI**: CV engine thread, REST API, `/ws/state` WebSocket, MJPEG stream, batched Supabase writer | `backend/`, `ecopark/` |
| Frontend | **React + Vite + TypeScript**: owner dashboard, Supabase-js for auth and stored data, live state over WebSocket | `frontend/` |

Tables: `sites`, `site_members` (owner / staff), `profiles`, `camera_layouts`, `occupancy_snapshots`,
`parking_events`, `parking_sessions`, `emission_savings`, `model_runs`. Every table has RLS: members read only
their own site's rows, only owners can change the tariff, and only the backend (secret key) writes data.

```mermaid
flowchart LR
  C[Camera / video / simulator] --> E[OpenCV engine]
  E --> A[FastAPI · port 8010]
  A --> DB[(Supabase · RLS)]
  A --> W[React dashboard · Vite]
  A --> S[Public entry sign]
  W -->|Auth, analytics, reports| DB
  E -->|SQLite outbox when disconnected| Q[(Local data)]
```

## Quick start

### Windows (PowerShell)

```powershell
# 1. Python backend
python -m venv .venv
.\.venv\Scripts\pip install -r requirements.txt -r backend\requirements.txt
.\.venv\Scripts\pip install -r requirements-train.txt   # optional: training models
# 2. Paste the Supabase *secret* key into backend\.env  (Dashboard > Project Settings > API Keys)
# 3. Create the owner login (password is saved to backend\initial_owner_password.txt if you leave it blank)
.\.venv\Scripts\python -m backend.manage create-user owner@yourlot.com --name "Lot Owner" --role owner
# 4. Run the API (port 8010) and the web app (port 5173)
.\.venv\Scripts\python -m uvicorn backend.main:app --port 8010
cd frontend; npm install; npm run dev
```

### Linux / macOS

```bash
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt -r backend/requirements.txt
.venv/bin/uvicorn backend.main:app --port 8010
cd frontend && npm ci && npm run dev
```

### API reference

Interactive OpenAPI documentation is served at `http://localhost:8010/api/docs` (schema at `/api/openapi.json`).

Open **http://localhost:5173/** and sign in. The entry sign at **/display** is public.
The API reference is at **http://localhost:8010/api/docs**.
For production, run `npm run build` in `frontend/`; FastAPI then serves `frontend/dist` itself on port 8010.

* Staff accounts: `python -m backend.manage create-user staff@yourlot.com --role staff` (read-only console).
* Push training results to the Models page: `python -m backend.manage push-metrics`.
* If `SUPABASE_SECRET_KEY` is empty the backend still runs and logs to local SQLite (`data/ecopark.db`).
* If Supabase becomes unavailable after startup, queued writes are persisted in `data/supabase-outbox.db` and replayed in order when connectivity returns. `/api/health` reports the pending count.
* In the Supabase dashboard:
  1. Turn off **Authentication > Sign In / Providers > Allow new users to sign up**, so that only accounts created through `/api/register` (or `backend.manage create-user`) can sign in. Access needs a `site_members` row in any case.
  2. Turn on **Authentication > Providers / Password Security > Leaked Password Protection** (HaveIBeenPwned check) to block compromised passwords.
* The original Flask console is retained under `legacy/` for reference. The supported dashboard is the React app served by Vite or the production container.

On the first run the app trains the AI models on simulated data, which takes about 1 to 3 minutes.

## Three input modes

| Mode | What it is | Ground truth for live accuracy |
|---|---|---|
| **Simulation** | A synthetic overhead CCTV view with a day/night cycle, shadows, noise, dark cars, and Poisson arrivals that follow a daily demand curve. You can change demand, time speed and lighting. | ✔ exact |
| **Video** | Upload MP4/AVI/MOV in the dashboard, or connect an RTSP/HTTP stream or a webcam. Bays come from automatic calibration or the bay editor. | ✔ for the bundled sample (`*.truth.json` sidecar) |
| **Dataset replay** | PKLot lot images replayed as a video stream, with bays and occupancy taken from the XML annotations. | ✔ real-world labels |

A demo video from an angled camera is included: `uploads/sample_parking_lot.mp4`. To regenerate it, run `python tools/make_sample_video.py`.

## Train on your own camera

1. Install the training tools once: `pip install -r requirements-train.txt`.
2. Make a folder inside `training_data`, named after the camera (letters, digits, `-`, `_`). Put in either or both:
   * photos with PKLot-style labels: `2026-01-31_08_00_00.jpg` beside `2026-01-31_08_00_00.xml`
   * recordings with labels: `clip.mp4` beside `clip.truth.json`, which holds `{"polys": [[[x, y], ...4 corners], ...], "truth": [[0, 1, null, ...], ...]}`: one row per frame and one value per bay (0 free, 1 taken, null unknown)
3. In the desktop app, sign in as administrator, open **Camera**, pick the folder and press **Train**. Or run `python -m tools.auto_train training_data/gate_camera`. Add `--dry-run` to score without installing.

The trainer checks the files, skips duplicates and unlabelled bays, and splits the data by day. It fine-tunes the generic network on some days, picks the cutoff on others and scores once on test days it never used. The new model is installed only if it is more accurate than the one in use **and** shows no more taken bays as free. The files it replaces are kept in `data/model_backups`.

Use at least three days, with both a full and an empty lot, from the camera's fixed position. With fewer days the split is by time, the same parked car can be in training and test, and the score is only a rough guide. Data without labels cannot be used, and no score guarantees every bay will be right. The hosted site cannot train: train on the desktop app, commit `models/camera_real`, and deploy.

## Training on real datasets

```powershell
python datasets/download.py                       # lists datasets and sizes; downloads nothing
python datasets/download.py cnrpark cnrpark-ext cnr-splits --yes  # about 515 MB
python datasets/download.py pklot --yes --pklot-max-mb 1500        # streams part of the 4.9 GB archive
python datasets/prepare.py --per-group 8000       # -> data/patches.npz
python train.py --epochs 8                        # -> models/*.joblib, models/cnn.onnx, reports/metrics.json
```

## Dataset attribution

* **PKLot** (licensed under **CC BY 4.0**): de Almeida, P. R. L., Oliveira, L. S., Britto, A. S., Silva, E. J., & Koerich, A. L. (2015), *PKLot – A robust dataset for parking lot classification*, *Expert Systems with Applications*, 42(11), 4937–4949. 12,416 images from 3 lots (PUCPR, UFPR04, UFPR05) in sunny, cloudy, and rainy weather.
* **CNRPark+EXT**: Amato, G., Carrara, F., Falchi, F., Gennaro, C., Meghini, C., & Vairo, C. (2017), *Deep learning for decentralized parking lot occupancy detection*, *Expert Systems with Applications*, 72, 327–334. ~150k patches from 9 cameras.
* The test split **holds out an entire parking lot** (UFPR05, or CNRPark-B), which shows how well the models generalise to a camera they have never seen.
* **Generic camera network (ParkNet).** `python -m tools.train_camera` trains a small residual network with squeeze-and-excitation attention that sees each bay both raw and contrast-normalised. Training adds simulated night, fog, rain, glare and shadow. UFPR04 and CNR-EXT 8 choose the epoch and blend; UFPR05 and CNR-EXT 9 are only scored. The blend is 65% network / 35% HOG-SVM at a 0.61 cutoff. On the same 23,580 test crops:

  | Cameras never seen in training | Previous ensemble | Current ensemble |
  |---|---|---|
  | Accuracy | 92.2% | 96.2% |
  | Free bays shown taken | 12.7% | 5.9% |
  | Taken bays shown free | 3.1% | 1.8% |
  | UFPR05 only: accuracy / free shown taken / taken shown free | 89.4% / 20.0% / 1.3% | 94.6% / 8.6% / 2.3% |

  The shipped network is then refitted on every camera (`python -m tools.train_camera --final`), leaving out each camera's test days. No unseen camera is left to test that version, so the table is the estimate for a new camera.
* **Per-camera models (UFPR05, UFPR04, PUCPR).** `python -m tools.auto_train <data>/PKLot/PKLot/PKLot/UFPR05 --name UFPR05` fine-tunes the generic network for one camera. The test days below, which include every day the bundled recordings come from, were not used to train or choose the current model.

  | Unseen days: accuracy / free shown taken / taken shown free | Previous camera model | Current camera model |
  |---|---|---|
  | UFPR05 (14 days) | 99.22% / 0.88% / 0.67% | 99.62% / 0.34% / 0.42% |
  | UFPR04 (14 days) | 98.93% / 1.56% / 0.18% | 99.80% / 0.27% / 0.07% |
  | PUCPR (19 days) | 99.73% / 0.21% / 0.33% | 99.85% / 0.12% / 0.18% |

  These are same-camera, unseen-day results. The app uses a camera model only when at least half of a layout's bays match one of that camera's views, so other cameras are unaffected.
* **Simulated dusk, fog and night rain.** The bundled synthetic clips rose from 88.0% to 99.7% (cam4, dusk and night), 86.6% to 99.8% (cam5, fog) and 74.7% to 99.7% (cam6, night rain). Training used other camera angles, times and random seeds, but the same renderer, so this does not measure real night or fog.
* After changing models, run `python -m tools.export_web_replays` to refresh the library's stored predictions, and copy `models/camera_real/cnn.onnx` to `frontend/public/replays/cnn.onnx` for the phone capture page.
* **Flicker filter.** A bay's shown state changes at once on a confident reading, and after 3 frames in a row on an unsure one. The old exponential average with hysteresis delayed every change and held bays that scored just under the cutoff as occupied indefinitely. On the synthetic recordings (one simulated minute per frame) empty bays shown occupied fell from 2.9-14.7% to 0.1-0.8% on the clear clips, 14.3% to 6.3% on cam3 (rain) and 40.2% to 9.0% on cam6 (night rain). These figures are from the earlier network.
* **No smoothing across photos.** PKLot recordings and the photo replay show a different photo, taken minutes later, on every frame. The flicker smoother used to carry each bay over for one or two photos, which showed cars that had left as still parked (up to 13% of empty PUCPR bays) and hid new arrivals. Those sources now show each photo's own result; live video is still smoothed.
* **Crop fix.** Bays turned about 45 degrees used to collapse to a sliver when cropped, so 35% of UFPR04 crops were flat squares; no other PKLot camera was affected.
* To keep multi-GB datasets out of a cloud-synced folder, set `ECOPARK_DATA=D:\ecopark-data` before running these scripts and the app.
* To download the bundled sample videos from a GitHub Release without cloning large LFS objects, run `python tools/fetch_assets.py`.

The **AI Models** tab in the dashboard shows accuracy, precision, recall, F1, speed, and accuracy for each lot and each weather condition from `reports/metrics.json`.

## Detection methods

1. **Pixel-intensity thresholding (classic)**: grayscale → Gaussian blur → adaptive Gaussian threshold → median filter → dilate → foreground-pixel ratio compared against a threshold. You can tune the sensitivity live.
2. **Bay calibration**: painted stripes → perspective-aware rows → one polygon per bay, with a confidence. See [Bay calibration and datasets](#bay-calibration-and-datasets).
3. **HOG + SVM**: 1764-D HOG plus colour histograms plus the classic features, fed to a calibrated linear SVM.
4. **CNN**: a compact network (ParkNet for cameras, mAlexNet-style for the simulator) trained in PyTorch, exported to ONNX and run with `cv2.dnn`, so the Pi does not need PyTorch.
5. **Ensemble**: a weighted average of the probabilities (`config/lot.json → ensemble_weights`), with N-frame debouncing.
6. **Forecasting**: gradient-boosted regressors that use time-of-day harmonics, current occupancy and its trend to predict occupancy at +15, +30 and +60 minutes.

## Bay calibration and datasets

Admin → **Camera** → upload a video. New videos go straight to calibration:

1. The app picks 12 sharp, well-lit frames, lines them up and blends their paint evidence, so passing cars wash out.
2. Detected bays appear over the picture. Orange bays need review: approve, drag corners, move, rename, add or delete them. Corners snap to painted lines.
3. **Save layout** starts occupancy detection. Drivers are never sent to a bay that nobody approved.
4. **Generate Parking Dataset** cuts every approved bay out of the video every few seconds. Confirm the labels, then export a ZIP (CSV and JSON, optionally COCO or YOLO polygons).

A saved layout belongs to one source. It is rescaled when the resolution changes and ignored when the picture has another shape. If the camera shifts a little, bays follow it; if the view changes, occupancy pauses until you recalibrate.

Thresholds are in `config/lot.json`: `calibration` (`high`, `medium`, `max_hidden`, `frames`) and `detector` (`confirm_seconds`, `uncertain_band`, `camera_check_seconds`).

### Measured results

`python tools/evaluate_bays.py` matches bays one to one.

| Scene | Before: P / R | Now: P / R | Now: P counting every detection | Mean IoU |
|---|---|---|---|---|
| 11 synthetic clips (tuned on) | 88% / 51% | 100% / 100% | 99% | 0.90 |
| Aerial video, hand-drawn reference (tuned on) | 10% / 5% | 97% / 83% | 97% | 0.89 |
| PUCPR 20-bay clips (tuned on) | 0% / 0% | 97% / 95% | 33% | 0.68 |
| PKLot PUCPR, full scene | 0% / 0% | 66% / 27% | 38% | 0.64 |
| PKLot UFPR04 | 0% / 0% | 3% / 1% | 3% | 0.56 |
| PKLot UFPR05 | 4% / 1% | 34% / 18% | 28% | 0.63 |

P / R is precision / recall at IoU 0.5 with 12 frames, the app's setting. Precision counts false bays inside the annotated area. PKLot and the 20-bay clips leave many real bays outside it unlabelled, so the stricter column counts those as errors too. PKLot rows are days not used for tuning, except that the zebra-crossing rule was added after viewing one of them. On full PUCPR scenes a single frame does better (75% / 45%) than blending photos taken hours apart.

The 95% / 0.85 targets are met only on the synthetic clips. On busy or worn real lots, treat detection as a draft to correct in the editor. At UFPR only the front part of each bay is painted, so outlines that follow the paint cannot match the full-depth annotations. Step-by-step sheets with before/after are in [reports/bay_detection](reports/bay_detection).

Occupancy, replaying the 22 labelled clips in the repository: 99.3% accuracy (precision 99.6%, recall 99.1%, F1 99.3%), leaving out the 0.6% shown as uncertain. Most of that comes from PKLot cameras the shipped networks were trained on. The nine synthetic clips score 96.6% (recall 93.3%). On the first frame of the aerial video, read by eye, 33 of 41 bays are right; all eight errors are empty red bays shown as taken. A YOLO vehicle detector was not evaluated.

### Retraining

```powershell
python -m tools.train_generated                     # verified samples only; writes models/candidates/<time>/
python -m tools.train_generated --promote <folder>  # make it live; the old model is kept
```

Whole recordings go to one split, so label several recordings. The report compares the candidate with the live model on recordings the candidate never saw and on the original benchmark cameras, as a regression check. For one fixed camera with labels from several days, `tools/auto_train.py` is the better choice.

There is no trained bay *segmentation* model. PKLot has thousands of annotated photos but only three viewpoints, too few to generalise. To train one, export datasets from many different lots with the YOLO option and run any YOLO segmentation trainer on `yolo/data.yaml`.

Hosted containers support single-frame detection and the editor. Video calibration and datasets need the desktop app.

## Emissions model (`ecopark/emissions.py`)

The admin **Emissions** page charts CO₂, fuel, cost and search time avoided over 24 hours, 7 days or 30 days, by hour and by how full the lot was, with a yearly planner and CSV export. It derives arrivals from the saved occupancy readings: each rise in occupied bays counts as an arrival, and changes across a gap of more than 60 seconds are skipped.

* Search time without guidance: `t = t₀ / (1 − occupancy)` with t₀ = 45 s, capped at 15 minutes (Shoup, 2006, *Cruising for parking*).
* With guidance: drive time from the entrance to the recommended bay at 3 m/s. If the detector made a mistake, a 60 s re-search penalty is added, so detection accuracy directly affects the emissions saved.
* When the lot is full, the sign says **LOT FULL**, so the car never enters. A full futile search is avoided.
* Fuel while crawling is 1.5 L/h (US DOE: 0.6 to 1.9 L/h). CO₂ is 2.31 kg/L for petrol and 2.68 kg/L for diesel, with a 70/30 mix. All constants are in `config/lot.json`.

## Raspberry Pi deployment

```bash
sudo apt install python3-opencv python3-picamera2
pip install flask scikit-learn scikit-image joblib luma.led_matrix   # no torch needed: the CNN runs through cv2.dnn
# copy models/ from your PC, then follow deploy/pi/README.md for the FastAPI service and kiosk
```

The optional Pi camera source uses `picamera2`; `ecopark/display.py` can drive a MAX7219 LED matrix over SPI.
An HDMI screen running Chromium in kiosk mode can show the public `/display` entry sign.

## Project layout

```
backend/main.py        FastAPI: REST, /ws/state WebSocket, MJPEG, public sign SSE, serves frontend/dist
backend/supa.py        Supabase PostgREST client + batched non-blocking writer
backend/auth.py        Supabase JWT verification + site membership / owner checks
backend/manage.py      create-user, push-metrics (needs the secret key)
frontend/src/          React app: pages/, components/ (SVG charts, bay editor), lib/ (auth, live, data)
legacy/                archived Flask console and templates
train.py               model training CLI
ecopark/simulator.py   synthetic camera + traffic model
ecopark/camera.py      video / webcam / RTSP / Pi camera / PKLot replay sources
ecopark/markings.py    painted stripes and L/T/X junctions (ridge filter, LSD, Hough)
ecopark/calibrate.py   rows, homography, bay polygons and confidence
ecopark/motion.py      frame registration and camera-movement guard
ecopark/crops.py       perspective-corrected bay cutouts
ecopark/video.py       frame sampling
ecopark/dataset.py     dataset generation, labels, ZIP / COCO / YOLO export
ecopark/jobs.py        one background worker with progress and cancel
backend/bays.py        routes shared by both dashboards
ecopark/detector.py    pixel-intensity thresholding + debouncer
ecopark/features.py    HOG + colour features, CNN preprocessing
ecopark/ai_model.py    SVM/CNN inference, occupancy forecaster, guidance
ecopark/training.py    dataset loading, training, ONNX export, evaluation
ecopark/emissions.py   cruising-for-parking emissions model
ecopark/engine.py      real-time pipeline thread
ecopark/storage.py     SQLite logging
ecopark/display.py     entry sign (console / MAX7219)
datasets/              download + prepare scripts
tests/                 pytest suite
deploy/pi/              Raspberry Pi systemd and kiosk guide
```

## Testing

* **Backend (pytest)**: `python -m pytest -q` (includes local Supabase RLS tests when `SUPABASE_LOCAL_URL` / `SUPABASE_LOCAL_ANON_KEY` / `SUPABASE_LOCAL_SERVICE_KEY` are set)
* **Frontend unit tests (Vitest)**: `cd frontend && npm test`
* **Frontend E2E (Playwright)**: `cd frontend && npx playwright test`
* **Typecheck & lint**: `cd frontend && npx tsc -b && npx oxlint src && npm run build`

## Screenshots & demo

Capture dashboard screenshots (Overview, Live, Analytics heatmap, Impact PDF, Display kiosk) and a short walkthrough GIF in `docs/screenshots/` for your EVS project report.

## Programme outcomes

* **PO2 Problem analysis**: a model of cruising for parking and of the emissions it causes.
* **PO3 Design of solutions**: a low-cost edge-AI system (Raspberry Pi + camera + LED sign).
* **PO5 Modern tools**: OpenCV, the Hough transform, scikit-learn, PyTorch → ONNX, FastAPI, React, Supabase (Postgres, RLS, Auth, Realtime).
* **PO10 Communication**: the live dashboard, CSV reports and the public entry display.
