# Raspberry Pi deployment

This guide runs the FastAPI engine as a service and opens the React entry sign in Chromium kiosk mode. Use Raspberry Pi OS 64-bit. The API listens on port 8010; the frontend must be built or served by the deployment's web container.

## Install

```bash
sudo apt update
sudo apt install -y python3-venv python3-pip python3-opencv python3-picamera2 chromium
sudo mkdir -p /opt/ecopark
sudo chown "$USER":"$USER" /opt/ecopark
# Copy or clone the project into /opt/ecopark, then:
cd /opt/ecopark
python3 -m venv --system-site-packages .venv
.venv/bin/pip install -r requirements.txt -r backend/requirements.txt
```

Add the server credentials to `/opt/ecopark/backend/.env` (never to the frontend): `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`, and `SITE_CODE`. Keep the secret key readable only by the service account. For a fully local demo, omit the Supabase keys; local SQLite logging still works, while account registration and cloud data sync require Supabase.

Build the web client with `cd frontend && npm ci && npm run build`, or run the included Docker Compose deployment. The sign is available at `http://127.0.0.1:8010/display` when FastAPI serves `frontend/dist`.

## API service

Create `/etc/systemd/system/ecopark-api.service`:

```ini
[Unit]
Description=EcoPark Vision parking engine
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=ecopark
Group=ecopark
WorkingDirectory=/opt/ecopark
Environment=PYTHONUNBUFFERED=1
ExecStart=/opt/ecopark/.venv/bin/uvicorn backend.main:app --host 0.0.0.0 --port 8010
Restart=always
RestartSec=5
NoNewPrivileges=true
ProtectSystem=strict
ReadWritePaths=/opt/ecopark/data /opt/ecopark/uploads /opt/ecopark/models

[Install]
WantedBy=multi-user.target
```

Create the `ecopark` system user, ensure it owns the writable directories, then enable the unit:

```bash
sudo useradd --system --home /opt/ecopark --shell /usr/sbin/nologin ecopark
sudo chown -R ecopark:ecopark /opt/ecopark
sudo systemctl daemon-reload
sudo systemctl enable --now ecopark-api
sudo journalctl -u ecopark-api -f
```

The `picamera2` source is selected from the Live page as a webcam/camera source. If the camera is not detected, check `rpicam-hello` and the OS camera configuration first. OpenCV needs the system camera libraries; the `--system-site-packages` virtual environment makes Debian's `python3-opencv` and `python3-picamera2` visible to Python.

## Chromium display kiosk

For a desktop session running as the kiosk user, create `~/.config/autostart/ecopark-display.desktop`:

```ini
[Desktop Entry]
Type=Application
Name=EcoPark entry display
Exec=chromium --kiosk --noerrdialogs --disable-infobars http://127.0.0.1:8010/display
X-GNOME-Autostart-enabled=true
```

For a MAX7219 sign, install the SPI display library supported by your board and enable SPI in `raspi-config`. The Python display adapter is `ecopark/display.py`; verify the matrix wiring and permissions before enabling it at boot.

## Offline behavior

Without Supabase credentials, local engine records go to `data/ecopark.db`. If Supabase was configured and its network connection drops, new cloud writes are persisted to `data/supabase-outbox.db` and replayed in enqueue order after reconnection. Keep `/opt/ecopark/data` on persistent storage and monitor `/api/health` for `pending_writes` and `last_error`.
