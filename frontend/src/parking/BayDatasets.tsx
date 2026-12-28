import { useCallback, useEffect, useState } from "react";
import { download, follow, Progress, type BayClient } from "./BayStudio";

type Counts = Record<"available" | "occupied" | "uncertain" | "unlabelled" | "total" | "trusted", number>;
type Entry = { id: string; created: string; source: string; crop_size: number; counts: Counts };
type Sample = {
  sample_id: string;
  bay_id: string;
  label: string;
  label_source: string;
  prediction: string | null;
  prediction_confidence: number | null;
};
const LABELS = ["unlabelled", "uncertain", "available", "occupied"] as const;
const PAGE = 48;

function Picture({ client, path, alt }: { client: BayClient; path: string; alt: string }) {
  const [url, set] = useState("");
  useEffect(() => {
    let on = true;
    let made = "";
    client
      .file(path)
      .then((u) => {
        made = u;
        if (on) set(u);
        else if (u.startsWith("blob:")) URL.revokeObjectURL(u);
      })
      .catch(() => {});
    return () => {
      on = false;
      if (made.startsWith("blob:")) URL.revokeObjectURL(made);
    };
  }, [client, path]);
  return url ? <img src={url} alt={alt} loading="lazy" /> : <span>…</span>;
}

/** Build training sets from approved bays, confirm their labels and export them. */
export default function BayDatasets({ client, ready }: { client: BayClient; ready: boolean }) {
  const [open, show] = useState(false);
  const [every, setEvery] = useState(2);
  const [size, setSize] = useState(64);
  const [list, setList] = useState<Entry[]>([]);
  const [job, tell] = useState<any>(null);
  const [note, say] = useState("");
  const [current, view] = useState("");
  const [label, filter] = useState<string>("unlabelled");
  const [offset, page] = useState(0);
  const [data, setData] = useState<{ samples: Sample[]; total: number; counts: Counts } | null>(null);
  const [picked, pick] = useState<Set<string>>(new Set());
  const [formats, setFormats] = useState("");

  const refresh = useCallback(async () => setList(await client.call("/datasets")), [client]);
  const load = useCallback(async () => {
    pick(new Set());
    if (current) setData(await client.call(`/datasets/${current}?label=${label}&offset=${offset}&limit=${PAGE}`));
  }, [client, current, label, offset]);
  useEffect(() => {
    if (open) refresh().catch((e) => say(e.message));
  }, [open, refresh]);
  useEffect(() => {
    load().catch((e) => say(e.message));
  }, [load]);

  const act = async (work: () => Promise<unknown>) => {
    say("");
    try {
      await work();
    } catch (e) {
      say((e as Error).message);
    }
  };
  const build = async (collection = "") => {
    const done = await follow(client, "/datasets", { every, size, collection }, tell);
    if (done.state === "cancelled") return say("Cancelled. Nothing was kept.");
    const r = done.result;
    say(`${r.counts.total} bay images from ${r.frames} frames. ${r.skipped} near-duplicates were skipped.`);
    await refresh();
    filter("unlabelled");
    page(0);
    view(r.id);
  };
  const relabel = (value: string) =>
    act(async () => {
      await client.call(`/datasets/${current}/labels`, { samples: [...picked], label: value });
      await Promise.all([load(), refresh()]);
    });

  return (
    <details className="bs-data" onToggle={(e) => show(e.currentTarget.open)}>
      <summary>Generate Parking Dataset</summary>
      {open && (
        <>
          <p>
            Cuts every approved bay out of the connected recording. Model predictions stay unlabelled until you confirm them; only confirmed
            and ground-truth images are used for training.
          </p>
          <div className="bs-tools">
            <label>
              Seconds between frames
              <input className="input" type="number" min={0.1} max={3600} step={0.5} value={every} onChange={(e) => setEvery(+e.target.value)} />
            </label>
            <label>
              Crop size
              <select className="select" value={size} onChange={(e) => setSize(+e.target.value)}>
                {[64, 128, 224, 256].map((s) => (
                  <option key={s} value={s}>
                    {s} × {s}
                  </option>
                ))}
              </select>
            </label>
            <button className="btn" disabled={!ready || !!job} title={ready ? "" : "Save an approved layout first"} onClick={() => act(() => build())}>
              Generate dataset
            </button>
            <label className="btn btn-ghost soft button bs-file">
              Upload dataset (images or ZIP)
              <input
                type="file"
                multiple
                accept="image/*,.zip"
                disabled={!!job}
                onChange={(e) => {
                  const files = [...(e.target.files ?? [])];
                  e.target.value = "";
                  if (!files.length) return;
                  act(async () => {
                    say("Uploading…");
                    const form = new FormData();
                    files.forEach((f) => form.append("files", f));
                    const r = await client.call("/collection", form);
                    await build(r.collection);
                  });
                }}
              />
            </label>
          </div>
          <Progress job={job} client={client} />
          <p role="status">{note}</p>
          {!!list.length && (
            <div className="bs-tools">
              <label>
                Dataset
                <select className="select"
                  value={current}
                  onChange={(e) => {
                    page(0);
                    setData(null);
                    view(e.target.value);
                  }}
                >
                  <option value="">Choose…</option>
                  {list.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.source} · {d.created.slice(0, 16).replace("T", " ")} · {d.counts.total} images
                    </option>
                  ))}
                </select>
              </label>
              {current && (
                <>
                  <label>
                    Also include
                    <select className="select" value={formats} onChange={(e) => setFormats(e.target.value)}>
                      <option value="">CSV and JSON only</option>
                      <option value="coco">COCO polygons</option>
                      <option value="yolo">YOLO segmentation</option>
                      <option value="coco,yolo">COCO and YOLO</option>
                    </select>
                  </label>
                  <button
                    className="btn btn-ghost"
                    onClick={() => act(async () => download(await client.file(`/datasets/${current}/export?formats=${formats}`), current + ".zip"))}
                  >
                    Export dataset
                  </button>
                </>
              )}
            </div>
          )}
          {current && data && (
            <>
              <div className="bs-tools" role="group" aria-label="Label group">
                {LABELS.map((l) => (
                  <button
                    key={l}
                    className="btn btn-ghost"
                    aria-pressed={l === label}
                    onClick={() => {
                      page(0);
                      filter(l);
                    }}
                  >
                    {l} ({data.counts[l]})
                  </button>
                ))}
                <span>{data.counts.trusted} ready for training</span>
              </div>
              <div className="bs-grid small">
                {data.samples.map((s) => (
                  <label key={s.sample_id} className={"bs-card" + (picked.has(s.sample_id) ? " chosen" : "")}>
                    <Picture client={client} path={`/datasets/${current}/images/${s.sample_id}?corrected=${s.bay_id ? "true" : "false"}`} alt={`Bay ${s.bay_id || s.sample_id}`} />
                    <span>
                      <input
                        type="checkbox"
                        checked={picked.has(s.sample_id)}
                        onChange={() => {
                          const next = new Set(picked);
                          if (!next.delete(s.sample_id)) next.add(s.sample_id);
                          pick(next);
                        }}
                      />{" "}
                      {s.bay_id || s.sample_id}
                    </span>
                    <small>
                      {s.label_source === "human_verified"
                        ? "Confirmed by you"
                        : s.label_source === "ground_truth"
                          ? "Ground truth"
                          : s.prediction
                            ? `Model: ${s.prediction} ${Math.round((s.prediction_confidence ?? 0) * 100)}%`
                            : "No prediction"}
                    </small>
                  </label>
                ))}
              </div>
              <div className="bs-tools">
                <button className="btn btn-ghost" onClick={() => pick(new Set(data.samples.map((s) => s.sample_id)))}>
                  Select page
                </button>
                {(["available", "occupied"] as const).map((g) => (
                  <button
                    key={g}
                    className="btn btn-ghost"
                    onClick={() => pick(new Set(data.samples.filter((s) => s.prediction === g).map((s) => s.sample_id)))}
                  >
                    Select predicted {g}
                  </button>
                ))}
                <span className="bs-space" />
                <span>Mark {picked.size} as</span>
                {LABELS.slice(2).concat("uncertain").map((l) => (
                  <button key={l} className="btn" disabled={!picked.size} onClick={() => relabel(l)}>
                    {l}
                  </button>
                ))}
                <button className="btn btn-ghost" disabled={!offset} onClick={() => page(Math.max(0, offset - PAGE))}>
                  Previous
                </button>
                <button className="btn btn-ghost" disabled={offset + PAGE >= data.total} onClick={() => page(offset + PAGE)}>
                  Next
                </button>
              </div>
            </>
          )}
        </>
      )}
    </details>
  );
}
