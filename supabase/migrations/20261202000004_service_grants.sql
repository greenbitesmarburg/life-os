-- account deletion (server, service role) lists the user's stored files before removing them
grant execute on function public.owned_storage_paths(uuid) to service_role;
