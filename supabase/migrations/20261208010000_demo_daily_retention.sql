-- Phase 1: is_demo separation, daily_stats rollups, retention, and query indexes

ALTER TABLE public.occupancy_snapshots
  ADD COLUMN IF NOT EXISTS is_demo boolean NOT NULL DEFAULT false;

ALTER TABLE public.parking_events
  ADD COLUMN IF NOT EXISTS is_demo boolean NOT NULL DEFAULT false;

ALTER TABLE public.parking_sessions
  ADD COLUMN IF NOT EXISTS is_demo boolean NOT NULL DEFAULT false;

ALTER TABLE public.emission_savings
  ADD COLUMN IF NOT EXISTS is_demo boolean NOT NULL DEFAULT false;

-- Indexes for filtered live/demo queries and source pagination
CREATE INDEX IF NOT EXISTS occupancy_snapshots_site_demo_time_idx
  ON public.occupancy_snapshots (site_id, is_demo, recorded_at DESC);

CREATE INDEX IF NOT EXISTS occupancy_snapshots_site_src_id_idx
  ON public.occupancy_snapshots (site_id, source, id DESC);

CREATE INDEX IF NOT EXISTS parking_events_site_demo_time_idx
  ON public.parking_events (site_id, is_demo, recorded_at DESC);

CREATE INDEX IF NOT EXISTS parking_sessions_site_demo_time_idx
  ON public.parking_sessions (site_id, is_demo, ended_at DESC);

CREATE INDEX IF NOT EXISTS emission_savings_site_demo_time_idx
  ON public.emission_savings (site_id, is_demo, recorded_at DESC);

-- Daily aggregated stats for 14/30/90-day charts
CREATE TABLE IF NOT EXISTS public.daily_stats (
  site_id uuid NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE,
  day date NOT NULL,
  source text NOT NULL DEFAULT '',
  is_demo boolean NOT NULL DEFAULT false,
  avg_occupancy real,
  peak_occupancy real,
  revenue numeric(12, 2) NOT NULL DEFAULT 0,
  sessions integer NOT NULL DEFAULT 0,
  entries integer NOT NULL DEFAULT 0,
  co2_saved_kg real NOT NULL DEFAULT 0,
  fuel_saved_l real NOT NULL DEFAULT 0,
  PRIMARY KEY (site_id, day, source, is_demo)
);

CREATE INDEX IF NOT EXISTS daily_stats_site_day_idx
  ON public.daily_stats (site_id, day DESC);

ALTER TABLE public.daily_stats ENABLE ROW LEVEL SECURITY;

CREATE POLICY "members read daily_stats" ON public.daily_stats
  FOR SELECT TO authenticated
  USING ((SELECT private.is_site_member(daily_stats.site_id)));

-- Nightly rollup helper
CREATE OR REPLACE FUNCTION private.rollup_daily_stats(target_day date DEFAULT (current_date - 1))
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  INSERT INTO public.daily_stats (
    site_id, day, source, is_demo,
    avg_occupancy, peak_occupancy, revenue, sessions, entries, co2_saved_kg, fuel_saved_l
  )
  SELECT
    k.site_id,
    target_day,
    k.source,
    k.is_demo,
    o.avg_occupancy,
    o.peak_occupancy,
    coalesce(s.revenue, 0),
    coalesce(s.sessions, 0),
    coalesce(o.entries, 0),
    coalesce(e.co2_saved_kg, 0),
    coalesce(e.fuel_saved_l, 0)
  FROM (
    SELECT site_id, coalesce(source, '') AS source, is_demo
    FROM public.occupancy_snapshots
    WHERE recorded_at >= target_day::timestamptz
      AND recorded_at < (target_day + 1)::timestamptz
    UNION
    SELECT site_id, coalesce(source, '') AS source, is_demo
    FROM public.parking_sessions
    WHERE ended_at >= target_day::timestamptz
      AND ended_at < (target_day + 1)::timestamptz
    UNION
    SELECT site_id, coalesce(source, '') AS source, is_demo
    FROM public.emission_savings
    WHERE recorded_at >= target_day::timestamptz
      AND recorded_at < (target_day + 1)::timestamptz
  ) k
  LEFT JOIN (
    SELECT
      site_id,
      coalesce(source, '') AS source,
      is_demo,
      avg(occupancy)::real AS avg_occupancy,
      max(occupancy)::real AS peak_occupancy,
      max(coalesce(entries, 0))::integer AS entries
    FROM public.occupancy_snapshots
    WHERE recorded_at >= target_day::timestamptz
      AND recorded_at < (target_day + 1)::timestamptz
    GROUP BY site_id, coalesce(source, ''), is_demo
  ) o USING (site_id, source, is_demo)
  LEFT JOIN (
    SELECT
      site_id,
      coalesce(source, '') AS source,
      is_demo,
      coalesce(sum(fee), 0)::numeric(12, 2) AS revenue,
      count(*)::integer AS sessions
    FROM public.parking_sessions
    WHERE ended_at >= target_day::timestamptz
      AND ended_at < (target_day + 1)::timestamptz
    GROUP BY site_id, coalesce(source, ''), is_demo
  ) s USING (site_id, source, is_demo)
  LEFT JOIN (
    SELECT
      site_id,
      coalesce(source, '') AS source,
      is_demo,
      coalesce(sum(co2_saved_kg), 0)::real AS co2_saved_kg,
      coalesce(sum(fuel_saved_l), 0)::real AS fuel_saved_l
    FROM public.emission_savings
    WHERE recorded_at >= target_day::timestamptz
      AND recorded_at < (target_day + 1)::timestamptz
    GROUP BY site_id, coalesce(source, ''), is_demo
  ) e USING (site_id, source, is_demo)
  ON CONFLICT (site_id, day, source, is_demo) DO UPDATE SET
    avg_occupancy = EXCLUDED.avg_occupancy,
    peak_occupancy = EXCLUDED.peak_occupancy,
    revenue = EXCLUDED.revenue,
    sessions = EXCLUDED.sessions,
    entries = EXCLUDED.entries,
    co2_saved_kg = EXCLUDED.co2_saved_kg,
    fuel_saved_l = EXCLUDED.fuel_saved_l;
END;
$$;

-- Retention cleanup: 7 days for demo rows, 90 days for live rows
CREATE OR REPLACE FUNCTION private.purge_old_raw_data()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  DELETE FROM public.occupancy_snapshots
  WHERE (is_demo = true AND recorded_at < now() - interval '7 days')
     OR (is_demo = false AND recorded_at < now() - interval '90 days');

  DELETE FROM public.parking_events
  WHERE (is_demo = true AND recorded_at < now() - interval '7 days')
     OR (is_demo = false AND recorded_at < now() - interval '90 days');

  DELETE FROM public.parking_sessions
  WHERE (is_demo = true AND ended_at < now() - interval '7 days')
     OR (is_demo = false AND ended_at < now() - interval '90 days');

  DELETE FROM public.emission_savings
  WHERE (is_demo = true AND recorded_at < now() - interval '7 days')
     OR (is_demo = false AND recorded_at < now() - interval '90 days');
END;
$$;

-- Schedule nightly pg_cron jobs
CREATE EXTENSION IF NOT EXISTS pg_cron;

SELECT cron.schedule(
  'parksense-daily-rollup',
  '5 0 * * *',
  $$SELECT private.rollup_daily_stats(current_date - 1);$$
);

SELECT cron.schedule(
  'parksense-retention-purge',
  '15 0 * * *',
  $$SELECT private.purge_old_raw_data();$$
);
