-- Pending members role support (reconstructed from live project)

ALTER TABLE public.site_members
  DROP CONSTRAINT IF EXISTS site_members_role_check;

ALTER TABLE public.site_members
  ADD CONSTRAINT site_members_role_check
  CHECK (role IN ('owner', 'staff', 'pending'));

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
