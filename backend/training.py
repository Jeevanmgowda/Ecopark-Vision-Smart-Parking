"""Runs tools.auto_train for the desktop app, one training at a time."""

import json
import os
import subprocess
import sys
import threading
from collections import deque
from pathlib import Path

from .parking import require


class Trainer:
    def __init__(self, root, data):
        self.root, self.folder, self.report = Path(root), Path(root) / "training_data", Path(data) / "training.json"
        self.lock, self.job, self.name, self.lines = threading.Lock(), None, "", deque(maxlen=60)

    def folders(self):
        return sorted(p.name for p in self.folder.iterdir() if p.is_dir()) if self.folder.is_dir() else []

    @property
    def running(self):
        return self.job is not None and self.job.poll() is None

    def start(self, folder):
        with self.lock:
            require(not self.running, "A training is already running.")
            require(folder in self.folders(), "Folder not found in training_data.", 404)
            self.report.unlink(missing_ok=True)
            self.lines.clear()
            self.name = folder
            # Training never needs the database or account settings.
            env = {k: v for k, v in os.environ.items() if not k.startswith("ECOPARK_") or k == "ECOPARK_DATA"}
            self.job = subprocess.Popen(
                [sys.executable, "-u", "-m", "tools.auto_train", str(self.folder / folder),
                 "--name", folder, "--report", str(self.report)],
                cwd=self.root, env=env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT, text=True, encoding="utf8", errors="replace",
            )
            threading.Thread(target=self._read, args=(self.job,), daemon=True).start()

    def _read(self, job):
        for line in job.stdout:
            self.lines.append(line.rstrip()[:300])

    def status(self):
        report = None
        if self.job and not self.running and self.job.returncode == 0 and self.report.exists():
            report = json.loads(self.report.read_text(encoding="utf8"))
        return {
            "folders": self.folders(),
            "running": self.running,
            "name": self.name,
            "failed": bool(self.job and not self.running and self.job.returncode),
            "log": list(self.lines),
            "report": report and {k: report[k] for k in ("installed", "before", "after", "tested_on_unseen_days")},
        }

    def stop(self):
        if self.running:
            self.job.terminate()
