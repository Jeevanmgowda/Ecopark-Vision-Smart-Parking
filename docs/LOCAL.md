# EcoPark Vision • Windows prototype

## Run it

From the repository root use **Start-EcoPark.cmd**. On a fresh checkout use **Start-EcoPark.cmd -Build** with Python 3.12 or 3.13, Node 24+, Git LFS model files and internet for dependency installation. After setup the local app runs offline. Use -Build after editing the frontend. Keep the console open. Stop with Ctrl+C.

- [Dashboard selector](http://127.0.0.1:8077/) opens the four separate workspaces.
- [Attendant desk](http://127.0.0.1:8077/staff) is restricted to staff and administrators. Register a driver account and promote it under Admin → Settings. Use the Check-in, Exceptions and Activity tabs for shift work.
- [Driver](http://127.0.0.1:8077/driver) supports guest passes. Drivers sign in or register at [/driver/login](http://127.0.0.1:8077/driver/login).
- [Admin](http://127.0.0.1:8077/admin) uses username **admin** with the generated password in **data/local-admin.txt** on this laptop. Keep this ignored file private. In Settings, promote a registered driver to staff for attendant check-in.
- [Entrance](http://127.0.0.1:8077/display) shows the next eligible space, a rotating QR code and manual fallback. Staff can also scan the driver's pass in Reservations.
- All tabs in one browser profile share an account. Use an InPrivate window or phone for a separate guest. Select the same lot in all views. The two-minute demo clock keeps running when traffic pauses.

For a phone on trusted private Wi-Fi start **Start-EcoPark.cmd -Lan** instead. Use the printed LAN address on every device, including the gate screen. If the network adapter is incorrect, specify **-Lan -Address 192.168.1.10** with the laptop's own Wi-Fi address. Allow Python on private networks if Windows requests it. Do not expose the HTTP prototype to the public internet. Use test credentials. A phone browser may require HTTPS for live scanning. Use the native camera, photo upload or six-digit fallback. The current code and a valid pass are required, and a code alone does not establish physical presence.

## Five-minute evaluation

1. Open Simulator in Admin, select Guided tour and leave automatic traffic off for predictable results. Select rain, shadows and night. Compare threshold errors. The animated vehicles, scores and effects are illustrative.
2. Reserve a free space in Driver. Check that the entrance count falls and the sign stops recommending it.
3. Dispatch a vehicle by clicking the held bay on the simulator. Wait for it to park. Request a replacement from the driver view, then accept the new bay. If full, priority follows original booking order until expiry.
4. Scan the gate code or type it on the phone. Dispatch a car into the new space. After the pass becomes Parked, click the car again to leave. Confirm completion in history.
5. In Admin open Camera, select a camera_demo recording and connect. Switch the other views to Camera replay. Review scores and occupancy in Reports and export CSV. Crosses on the camera overlay mark disagreement with annotations. Empty refers to physical detections. The reservable count excludes active passes and restricted spaces.
6. Use Reset demo only if you intend to clear demo records. Replay and live records are separate. One active camera source runs at a time. Finish active sessions before switching. Use Disconnect on the active camera page to stop decoding. For a new webcam, stream or upload, use Edit camera layout and mark four corners per space around its perimeter. Inspect auto-detected shapes before saving. The map is schematic and the nearest camera bay uses image distance to the entrance. Only the virtual lot has an aisle route.

## Data and verification

The local server uses one Uvicorn worker and one Node process. Keep the trained files in models/camera_real. The original Supabase app remains a separate optional entry point at backend.main:app. Its users and records do not synchronize with SQLite. A Pi can display the local entrance URL in kiosk mode. See deploy/pi for the original deployment notes. Standalone hardware operation needs physical verification.

- Run **.venv/Scripts/python.exe -m pytest -q**, **npm test --prefix frontend** and **npm run build --prefix frontend**.
- See [the camera report](../reports/camera_training.md) for retraining and replay commands. Training requires PyTorch and ONNX. The simulator reference folder stays unchanged.
- **.venv/Scripts/python.exe -m tools.train_demand** uses dated PKLot annotations, ignores unlabeled spaces and compares gradient boosting against carrying the last count forward. The split follows capture dates (60/20/20). The two error columns in models/camera_real/forecast.json are baseline and model mean absolute errors in spaces. Use a learned forecast only when validation improves. On the later test dates the 60-minute error changed from 14.833 to 10.760 at PUCPR and 5.629 to 5.719 at UFPR05. Interpret predictions cautiously. Any unsupported lot or horizon falls back to current availability.
- Ten-second occupancy samples are stored while feeds are fresh. CSV covers the selected lot. Live and replay groups each cover successive sources. Environmental savings are model estimates, not measured emissions.
- [Camera training clips](../reports/camera_clips.zip) include source timestamps, polygons and occupancy labels. [Prediction demo](../reports/camera_demo.mp4) uses pretrained local weights.


## Settings and recovery

Open [Admin settings](http://127.0.0.1:8077/admin#Settings) after signing in. Six sections control the local facility.

- **General** sets the facility name and device motion preference.
- **Reservations** sets the default and demo timers, entrance code lifetime (a scanned code still works for 2 minutes after the display moves on), guest access and whether new reservations are accepted. Existing deadlines remain unchanged.
- **Alerts & camera** sets the low-space warning, no-show review delay and stale camera timeout.
- **Team** manages attendant privileges and one-time recovery codes. Verify the account holder, select Reset password and confirm your admin password. Give the driver or attendant the displayed code privately. It expires after ten minutes and is consumed on successful reset. No email provider is required.
- **Security** changes the administrator password and signs out other sessions. All signed-in users also have Password & sessions in My account. The password in data/local-admin.txt is for initial setup only. The file is not updated when passwords change.
- **Database** checks SQLite integrity, shows record counts and saves a verified backup in data/backups. The backup includes personal records and password hashes. Store it privately. It excludes session tokens and recovery codes. This covers local.sqlite only, not video files, models, camera layouts or separate observations databases.

For a forgotten driver or staff password, select Forgot password on the sign-in form. Enter the account email, one-time code and new password. To recover the local administrator account, the laptop owner can run Reset-Admin.cmd from the project directory. Password input stays hidden. The command changes only the admin password and revokes existing admin sessions.

To restore a backup, stop the local service, preserve a copy of data/local.sqlite, and copy the verified backup to data/local.sqlite before restarting. The backup reflects the saved time. Records added later remain only in the preserved copy.
