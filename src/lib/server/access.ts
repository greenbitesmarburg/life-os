import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import { level, type Access, type Area, type BaseRole, type Level } from '@/lib/domain/business';

export interface Membership { workspace_id: string; role: BaseRole; access: Access; archived: boolean }

/**
 * A user's memberships with their per-area limits (migration 011). Server jobs that run with the service-role key
 * bypass row-level security, so they must apply the limits themselves. Before migration 011 there are no limits.
 */
export async function memberships(db: SupabaseClient, userId: string) {
  let rows: Membership[] = [];
  const full = await db.from('workspace_members').select('workspace_id, role, access, workspaces!inner(archived)').eq('user_id', userId);
  const res = full.error ? await db.from('workspace_members').select('workspace_id, role, workspaces!inner(archived)').eq('user_id', userId) : full;
  rows = ((res.data ?? []) as unknown as { workspace_id: string; role: BaseRole; access?: Access | null; workspaces: { archived: boolean } }[])
    .map((m) => ({ workspace_id: m.workspace_id, role: m.role, access: m.access ?? {}, archived: m.workspaces.archived }));
  const active = rows.filter((m) => !m.archived);
  return {
    rows: active,
    all: active.map((m) => m.workspace_id),
    /** Workspaces where the user has at least `need` in `area`. */
    can: (area: Area, need: Exclude<Level, 'none'> = 'read') => active.filter((m) => {
      const l = level(m.role, m.access, area);
      return need === 'read' ? l !== 'none' : l === 'write';
    }).map((m) => m.workspace_id),
  };
}

/** One member's level in one area of one workspace ('none' when not a member). */
export async function areaLevel(db: SupabaseClient, userId: string, ws: string, area: Area): Promise<Level> {
  const full = await db.from('workspace_members').select('role, access').eq('workspace_id', ws).eq('user_id', userId).maybeSingle();
  const res = full.error ? await db.from('workspace_members').select('role').eq('workspace_id', ws).eq('user_id', userId).maybeSingle() : full;
  if (!res.data) return 'none';
  const m = res.data as { role: BaseRole; access?: Access | null };
  return level(m.role, m.access ?? {}, area);
}
