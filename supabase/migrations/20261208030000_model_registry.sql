-- Phase 2: Model registry (Storage bucket + model_runs artifact links)

ALTER TABLE public.model_runs
  ADD COLUMN IF NOT EXISTS artifacts jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT false;

INSERT INTO storage.buckets (id, name, public)
VALUES ('models', 'models', false)
ON CONFLICT (id) DO NOTHING;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'storage' AND tablename = 'objects' AND policyname = 'owners read models bucket'
  ) THEN
    CREATE POLICY "owners read models bucket" ON storage.objects
      FOR SELECT TO authenticated
      USING (
        bucket_id = 'models'
        AND EXISTS (
          SELECT 1 FROM public.site_members m
          WHERE m.user_id = (SELECT auth.uid()) AND m.role = 'owner'
        )
      );
  END IF;
END $$;
