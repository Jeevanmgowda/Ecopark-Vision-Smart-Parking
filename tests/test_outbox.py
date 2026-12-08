from backend import supa


class FlakySupabase:
    def __init__(self):
        self.available = False
        self.written = []

    def insert(self, table, rows):
        if not self.available:
            raise OSError("network unavailable")
        self.written.extend((table, row) for row in rows)


def test_failed_supabase_writes_are_persisted_and_replayed_in_order(tmp_path, monkeypatch):
    monkeypatch.setattr(supa, "path", lambda *parts: str(tmp_path.joinpath(*parts)))
    remote = FlakySupabase()
    store = supa.SupabaseStore(remote, "site-1")
    store.close()
    store._put("parking_events", {"kind": "arrive"})
    store._put("occupancy_snapshots", {"occupancy": 0.5})
    store._put("parking_events", {"kind": "depart"})

    store._persist_queued()
    store._flush_outbox()
    assert store.pending == 3
    assert store.last_error

    remote.available = True
    for _ in range(3):
        store._flush_outbox()

    assert store.pending == 0
    assert [row[0] for row in remote.written] == [
        "parking_events", "occupancy_snapshots", "parking_events",
    ]
    assert [row[1]["site_id"] for row in remote.written] == ["site-1"] * 3
