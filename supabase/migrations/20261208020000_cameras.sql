-- Phase 1: multi-camera support per site

CREATE TABLE IF NOT EXISTS public.cameras (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id uuid NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE,
  name text NOT NULL,
  source_spec jsonb NOT NULL DEFAULT '{"kind": "sim"}'::jsonb,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (site_id, name)
);

CREATE INDEX IF NOT EXISTS cameras_site_active_idx
  ON public.cameras (site_id, active);

ALTER TABLE public.cameras ENABLE ROW LEVEL SECURITY;

CREATE POLICY "members read cameras" ON public.cameras
  FOR SELECT TO authenticated
  USING ((SELECT private.is_site_member(cameras.site_id)));
