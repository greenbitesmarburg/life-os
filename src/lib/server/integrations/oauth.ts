import 'server-only';
import { NextResponse, type NextRequest } from 'next/server';
import { supabaseServer } from '@/lib/supabase/server';
import type { Feature, Provider } from '@/lib/domain/integrations';

export const OAUTH_COOKIE = 'lifeos_oauth';
export const MIGRATION_FILE = '20261209000010_integrations.sql';

/** The app's public origin. NEXT_PUBLIC_SITE_URL must match the redirect URI registered at Google / Microsoft. */
export function siteUrl(req: NextRequest): string {
  return (process.env.NEXT_PUBLIC_SITE_URL || req.nextUrl.origin).replace(/\/+$/, '');
}
export const redirectUri = (req: NextRequest, p: Provider) => `${siteUrl(req)}/api/integrations/${p}/callback`;

export interface OAuthCookie { state: string; verifier: string; provider: Provider; features: Feature[]; ws: string; uid: string; at: number }

export function backToSettings(req: NextRequest, params: Record<string, string>) {
  const u = new URL('/settings', siteUrl(req));
  u.search = new URLSearchParams({ tab: 'integrations', ...params }).toString();
  const res = NextResponse.redirect(u);
  res.cookies.set(OAUTH_COOKIE, '', { path: '/api/integrations', maxAge: 0 });
  return res;
}

export async function currentUser() {
  const db = await supabaseServer();
  const { data: { user } } = await db.auth.getUser();
  return { db, user };
}

export const isMissing = (e: { code?: string; message?: string } | null | undefined) =>
  Boolean(e && (e.code === '42P01' || e.code === 'PGRST205' || /does not exist|schema cache/i.test(e.message ?? '')));

/** Small in-memory limiter per user (per server instance — good enough against double clicks and loops). */
const hits = new Map<string, number[]>();
export function allowed(key: string, max: number, windowMs = 60_000) {
  const now = Date.now();
  const list = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
  if (list.length >= max) return false;
  list.push(now); hits.set(key, list);
  return true;
}
