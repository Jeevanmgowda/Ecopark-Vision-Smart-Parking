-- Baseline core schema (reconstructed from live project)

CREATE SCHEMA IF NOT EXISTS private;

CREATE TABLE IF NOT EXISTS public.sites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE,
  name text NOT NULL,
  address text,
  camera text,
  tariff jsonb NOT NULL DEFAULT '{"daily_max": 300, "first_hour": 40, "grace_minutes": 10, "currency_symbol": "₹", "per_additional_hour": 30}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.profiles (
  id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  full_name text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.site_members (
  site_id uuid NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  role text NOT NULL DEFAULT 'staff' CHECK (role IN ('owner', 'staff')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (site_id, user_id)
);

CREATE INDEX IF NOT EXISTS site_members_user_idx ON public.site_members (user_id);

CREATE TABLE IF NOT EXISTS public.camera_layouts (
  site_id uuid NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE,
  source_key text NOT NULL,
  slots jsonb NOT NULL,
  entrance jsonb,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (site_id, source_key)
);

CREATE TABLE IF NOT EXISTS public.occupancy_snapshots (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  site_id uuid NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  source text,
  clock text,
  x_hours double precision,
  method text,
  free integer,
  total integer,
  occupancy real,
  accuracy real,
  forecast30 real,
  co2_saved_kg real,
  co2_unguided_kg real,
  co2_guided_kg real,
  fuel_saved_l real,
  revenue real,
  entries integer
);

CREATE INDEX IF NOT EXISTS occupancy_snapshots_site_time_idx
  ON public.occupancy_snapshots (site_id, recorded_at DESC);

CREATE TABLE IF NOT EXISTS public.parking_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  site_id uuid NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  source text,
  clock text,
  kind text NOT NULL CHECK (kind IN ('arrive', 'depart', 'turned_away', 'source', 'alert')),
  bay text,
  detail text
);

CREATE INDEX IF NOT EXISTS parking_events_site_time_idx
  ON public.parking_events (site_id, recorded_at DESC);

CREATE TABLE IF NOT EXISTS public.parking_sessions (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  site_id uuid NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE,
  ended_at timestamptz NOT NULL DEFAULT now(),
  source text,
  day_key text,
  bay text,
  stay_min real,
  fee numeric(10, 2)
);

CREATE INDEX IF NOT EXISTS parking_sessions_site_time_idx
  ON public.parking_sessions (site_id, ended_at DESC);

CREATE TABLE IF NOT EXISTS public.emission_savings (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  site_id uuid NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  source text,
  clock text,
  bay text,
  search_unguided_s real,
  search_guided_s real,
  fuel_saved_l real,
  co2_saved_kg real
);

CREATE INDEX IF NOT EXISTS emission_savings_site_time_idx
  ON public.emission_savings (site_id, recorded_at DESC);

CREATE TABLE IF NOT EXISTS public.model_runs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now(),
  report jsonb NOT NULL
);

-- Helper functions (security definer, search_path locked)
CREATE OR REPLACE FUNCTION private.is_site_member(sid uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.site_members m
    WHERE m.site_id = sid AND m.user_id = (SELECT auth.uid()) AND m.role IN ('owner', 'staff')
  );
$$;

CREATE OR REPLACE FUNCTION private.is_site_owner(sid uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.site_members m
    WHERE m.site_id = sid AND m.user_id = (SELECT auth.uid()) AND m.role = 'owner'
  );
$$;

CREATE OR REPLACE FUNCTION private.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  INSERT INTO public.profiles (id, full_name)
  VALUES (new.id, coalesce(new.raw_user_meta_data ->> 'full_name', new.email));
  RETURN new;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION private.handle_new_user();

-- RLS
ALTER TABLE public.sites ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.site_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.camera_layouts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.occupancy_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.parking_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.parking_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.emission_savings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.model_runs ENABLE ROW LEVEL SECURITY;

-- Policies
CREATE POLICY "members read their sites" ON public.sites
  FOR SELECT TO authenticated USING ((SELECT private.is_site_member(sites.id)));

CREATE POLICY "owners update tariff" ON public.sites
  FOR UPDATE TO authenticated
  USING ((SELECT private.is_site_owner(sites.id)))
  WITH CHECK ((SELECT private.is_site_owner(sites.id)));

REVOKE UPDATE ON public.sites FROM authenticated;
GRANT UPDATE (tariff) ON public.sites TO authenticated;

CREATE POLICY "read own profile" ON public.profiles
  FOR SELECT TO authenticated USING (id = (SELECT auth.uid()));

CREATE POLICY "update own profile" ON public.profiles
  FOR UPDATE TO authenticated
  USING (id = (SELECT auth.uid()))
  WITH CHECK (id = (SELECT auth.uid()));

CREATE POLICY "read own memberships" ON public.site_members
  FOR SELECT TO authenticated USING (user_id = (SELECT auth.uid()));

CREATE POLICY "members read layouts" ON public.camera_layouts
  FOR SELECT TO authenticated USING ((SELECT private.is_site_member(camera_layouts.site_id)));

CREATE POLICY "members read snapshots" ON public.occupancy_snapshots
  FOR SELECT TO authenticated USING ((SELECT private.is_site_member(occupancy_snapshots.site_id)));

CREATE POLICY "members read events" ON public.parking_events
  FOR SELECT TO authenticated USING ((SELECT private.is_site_member(parking_events.site_id)));

CREATE POLICY "members read sessions" ON public.parking_sessions
  FOR SELECT TO authenticated USING ((SELECT private.is_site_member(parking_sessions.site_id)));

CREATE POLICY "members read savings" ON public.emission_savings
  FOR SELECT TO authenticated USING ((SELECT private.is_site_member(emission_savings.site_id)));

CREATE POLICY "members read model runs" ON public.model_runs
  FOR SELECT TO authenticated USING (
    EXISTS (
      SELECT 1 FROM public.site_members m
      WHERE m.user_id = (SELECT auth.uid()) AND m.role IN ('owner', 'staff')
    )
  );

-- Realtime publication
ALTER PUBLICATION supabase_realtime ADD TABLE public.parking_events;
ALTER PUBLICATION supabase_realtime ADD TABLE public.parking_sessions;
