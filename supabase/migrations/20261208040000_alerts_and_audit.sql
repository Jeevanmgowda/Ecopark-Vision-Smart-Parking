-- Phase 3: Alerts, alert preferences, and owner audit log

ALTER TABLE public.sites
  ADD COLUMN IF NOT EXISTS alert_prefs jsonb NOT NULL
  DEFAULT '{"lot_full": true, "camera_offline": true, "low_accuracy": true, "email_enabled": false}'::jsonb;

CREATE TABLE IF NOT EXISTS public.alerts (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  site_id uuid NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE,
  camera_id text,
  kind text NOT NULL CHECK (kind IN ('lot_full', 'camera_offline', 'low_accuracy')),
  level text NOT NULL CHECK (level IN ('info', 'warning', 'critical')),
  message text NOT NULL,
  acknowledged boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS alerts_site_created_idx
  ON public.alerts (site_id, created_at DESC);

ALTER TABLE public.alerts ENABLE ROW LEVEL SECURITY;

CREATE POLICY "members read alerts" ON public.alerts
  FOR SELECT TO authenticated
  USING ((SELECT private.is_site_member(alerts.site_id)));

CREATE POLICY "owners update alerts" ON public.alerts
  FOR UPDATE TO authenticated
  USING ((SELECT private.is_site_owner(alerts.site_id)))
  WITH CHECK ((SELECT private.is_site_owner(alerts.site_id)));

CREATE TABLE IF NOT EXISTS public.audit_logs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  site_id uuid NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE,
  actor_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  actor_email text,
  action text NOT NULL,
  detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS audit_logs_site_created_idx
  ON public.audit_logs (site_id, created_at DESC);

ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;

CREATE POLICY "owners read audit_logs" ON public.audit_logs
  FOR SELECT TO authenticated
  USING ((SELECT private.is_site_owner(audit_logs.site_id)));
