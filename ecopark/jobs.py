"""One background worker for calibration and dataset jobs, so the dashboard never waits on them."""
import queue
import secrets
import threading
import time
import traceback
from collections import OrderedDict


class Cancelled(Exception):
    pass


class Job:
    def __init__(self, kind, work):
        self.id, self.kind, self.work = secrets.token_hex(8), kind, work
        self.state, self.progress, self.message = "queued", 0.0, "Waiting to start"
        self.result = self.error = None
        self.stop = threading.Event()

    def step(self, progress, message):
        """Report progress; raises when the user cancelled."""
        if self.stop.is_set():
            raise Cancelled
        self.progress, self.message = round(float(progress), 3), message

    def view(self):
        return {k: getattr(self, k) for k in ("id", "kind", "state", "progress", "message", "result", "error")}


class Jobs:
    # shortcut: jobs live in this process only; move them to PostgreSQL before running several desktop instances.
    def __init__(self, waiting=4, remember=20):
        self.queue, self.all = queue.Queue(waiting), OrderedDict()
        self.remember, self.lock, self.worker = remember, threading.Lock(), None

    def submit(self, kind, work):
        """work(job) -> JSON result. Raises queue.Full when too many jobs are waiting."""
        job = Job(kind, work)
        with self.lock:
            self.queue.put_nowait(job)
            self.all[job.id] = job
            for key in [k for k, j in self.all.items() if j.state not in ("queued", "running")][:-self.remember]:
                del self.all[key]
            if not self.worker or not self.worker.is_alive():
                self.worker = threading.Thread(target=self._run, daemon=True)
                self.worker.start()
        return job

    def _run(self):
        while True:
            job = self.queue.get()
            try:
                job.state = "running"
                started = time.time()
                job.step(0, "Starting")
                job.result = job.work(job)
                job.state, job.progress, job.message = "done", 1.0, f"Finished in {time.time() - started:.1f} s"
            except Cancelled:
                job.state, job.message = "cancelled", "Cancelled"
            except Exception as exc:  # the worker must outlive any single job
                traceback.print_exc()
                job.state, job.message = "failed", "Failed"
                job.error = str(exc) if isinstance(exc, ValueError) else "Processing failed. See the server log."
