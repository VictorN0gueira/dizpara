-- Migration 163: Security — remove duplicate insecure storage policies + fix notifications WITH CHECK
--
-- PROBLEM 1: Two permissive storage policies override the secure org-scoped ones:
--   • "campaign_media_upload" (INSERT) — no org restriction: any authenticated user can upload
--     to ANY org's campaign-media folder, not just their own.
--   • "campaign_media_read" (SELECT) — no org restriction: any authenticated user can list
--     ALL orgs' media files, leaking file names and potentially content.
-- Both policies create an "OR" bypass path around the restrictive, org-scoped policies.
-- FIX: DROP the insecure policies. The secure org-scoped policies remain untouched.

DROP POLICY IF EXISTS "campaign_media_upload" ON storage.objects;
DROP POLICY IF EXISTS "campaign_media_read"   ON storage.objects;

-- PROBLEM 2: The notifications UPDATE policy has no WITH CHECK clause.
-- Without WITH CHECK, any authenticated user can UPDATE a notification's org_id to point
-- to a different org — silently moving their notification into another org's feed.
-- FIX: Add WITH CHECK that mirrors the USING clause, binding org_id to the user's own org.

DROP POLICY IF EXISTS "Users can update their own notifications" ON public.notifications;

CREATE POLICY "Users can update their own notifications"
  ON public.notifications
  FOR UPDATE
  USING (
    org_id = my_org_id()
    AND (user_id IS NULL OR user_id = auth.uid())
  )
  WITH CHECK (
    org_id = my_org_id()
    AND (user_id IS NULL OR user_id = auth.uid())
  );
