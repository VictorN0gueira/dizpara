GRANT EXECUTE ON FUNCTION public.get_at_risk_recipient_ids(uuid[], text) TO service_role;
NOTIFY pgrst, 'reload schema';
