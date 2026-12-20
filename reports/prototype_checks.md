# EcoPark local prototype checks

## Run the demo

Launch [EcoPark](http://127.0.0.1:8077/) with Start-EcoPark.cmd. Use different browser profiles for the driver and administrator. See [the operating guide](../docs/LOCAL.md) for Wi-Fi, setup and limitations.

## Evidence and repeatable checks

| Feature | Check | Evidence |
| --- | --- | --- |
| Dashboard selector | The four role cards link to the same selected lot. | [Edge preview](dashboards.png) |
| Guest booking | Reserve a free space. The pass and countdown appear, and the bay disappears from general guidance. | Edge mobile viewport and test_local_service |
| Driver account | Register, book and sign out. Another guest cannot see the pass. | test_local_service |
| Staff permissions | Promote a driver, scan a pass, and reject access to cameras, timers and simulator reset. | test_separate_dashboards and [desk preview](attendant.png) |
| Entrance display | Retrieve the rotating code, reject a wrong code and reject a second check-in. | test_local_service and manual code in Edge |
| Queue | Fill remaining spaces, release one, accept the offer, verify the original deadline, then simulate feed loss. | test_priority |
| Shared simulation | Trigger a conflict on the reserved space. Accept another bay, check in, park and leave. | test_simulated_conflict_and_departure |
| Camera | Start the labeled UFPR05 video and verify 40 mapped spaces, ensemble inference and JPEG output. | test_local_service |
| ML | Held-out real images, separate forecasts by capture date, model export agreement. | [Training report](camera_training.md) and [forecast metrics](../models/camera_real/forecast.json) |
| Fuel and emissions | Verify calculations, occupancy dependence and guidance cost. | tests/test_emissions.py |
| Layout | Check Hough detection, mapping and smoothing. | tests/test_detector.py |
| Original cloud integration | Exercise mocked authorization, upload, team, outbox, stream and model endpoints. | tests/test_api_hardening.py, tests/test_phase1.py, tests/test_phase2.py and tests/test_outbox.py |

## Checks still requiring the intended environment

- Test a physical webcam, network stream and Pi hardware where available. Confirm the angle, bay polygons, latency and actual misclassifications before relying on a live feed.
- On a second device test the local Wi-Fi link, QR camera permissions and display readability. LAN mode uses HTTP and assumes a trusted network.
- In an isolated Supabase environment run the live row-level security test. The local demonstration uses SQLite.
- Review any new real lot with labeled frames. Historical image scores do not establish installation accuracy. An occupied space does not establish vehicle identity.


## Settings checks

The isolated database test in tests/test_settings.py checks role restrictions, credential replacement, recovery code rejection and single use, session revocation, operational settings, integrity and backup contents. It also restarts the service and checks the saved facility name and timers. No existing account password is changed by this test.
