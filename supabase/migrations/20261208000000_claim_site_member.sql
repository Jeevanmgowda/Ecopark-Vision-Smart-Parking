-- Atomic site member claim RPC to prevent concurrent first-owner registration race

CREATE OR REPLACE FUNCTION public.claim_site_member(p_site_id uuid, p_user_id uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_role text;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(p_site_id::text, 0));

  IF EXISTS (
    SELECT 1 FROM public.site_members
    WHERE site_id = p_site_id AND role = 'owner'
  ) THEN
    v_role := 'pending';
  ELSE
    v_role := 'owner';
  END IF;

  INSERT INTO public.site_members (site_id, user_id, role)
  VALUES (p_site_id, p_user_id, v_role)
  ON CONFLICT (site_id, user_id) DO NOTHING;

  RETURN v_role;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_site_member(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_site_member(uuid, uuid) TO service_role;
