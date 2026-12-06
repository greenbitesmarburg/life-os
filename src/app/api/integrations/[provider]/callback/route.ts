import { NextResponse, type NextRequest } from 'next/server';
import { timingSafeEqual } from 'node:crypto';
import { supabaseAdmin } from '@/lib/supabase/server';
import { grantedFeatures, scopesFor, validTimeZone, type IntegrationSettings } from '@/lib/domain/integrations';
import { ADAPTERS, isProvider } from '@/lib/server/integrations/providers';
import { saveTokens } from '@/lib/server/integrations/sync';
import { backToSettings, currentUser, isMissing, OAUTH_COOKIE, redirectUri, type OAuthCookie } from '@/lib/server/integrations/oauth';

export const runtime = 'nodejs';

const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** Google / Microsoft send the user back here with a one-time code; we swap it for tokens and store them encrypted. */
export async function GET(req: NextRequest, { params }: { params: Promise<{ provider: string }> }) {
  const { provider } = await params;
  if (!isProvider(provider)) return NextResponse.json({ error: 'Unknown provider' }, { status: 404 });
  const { user } = await currentUser();
  if (!user) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });

  let c: OAuthCookie;
  try { c = JSON.parse(Buffer.from(req.cookies.get(OAUTH_COOKIE)?.value ?? '', 'base64url').toString('utf8')); } catch { return backToSettings(req, { error: 'expired', provider }); }
  const sp = req.nextUrl.searchParams;
  if (!c?.state || c.provider !== provider || c.uid !== user.id || Date.now() - c.at > 600_000 || !same(c.state, sp.get('state') ?? '')) return backToSettings(req, { error: 'expired', provider });
  if (sp.get('error')) return backToSettings(req, { error: sp.get('error') === 'access_denied' ? 'denied' : 'provider', provider });
  const code = sp.get('code');
  if (!code) return backToSettings(req, { error: 'provider', provider });

  const a = ADAPTERS[provider];
  const requested = scopesFor(provider, c.features);
  try {
    const tokens = await a.exchange(code, c.verifier, redirectUri(req, provider), requested);
    const granted = tokens.scope ? tokens.scope.split(/\s+/).filter(Boolean) : requested;
    const features = grantedFeatures(provider, c.features, granted);
    if (!features.length) return backToSettings(req, { error: 'no_permission', provider });
    if (!tokens.refresh_token) return backToSettings(req, { error: 'no_refresh', provider });
    const email = await a.email(tokens.access_token);

    const db = supabaseAdmin();
    const { data: prof } = await db.from('profiles').select('timezone').eq('id', user.id).maybeSingle();
    const existing = await db.from('integrations').select('id, features, settings').eq('user_id', user.id).eq('provider', provider).eq('account_email', email).maybeSingle();
    if (existing.error) return backToSettings(req, { error: isMissing(existing.error) ? 'migration' : 'save', provider });
    const now = new Date();
    const old = (existing.data?.settings ?? {}) as IntegrationSettings;
    const had = (existing.data?.features ?? []) as string[];
    const settings: IntegrationSettings = {
      calendar_id: a.defaultCalendar, calendar_name: provider === 'google' ? 'Primary calendar' : 'Calendar', two_way: true, push_new: false,
      push_since: now.toISOString(), mail_filter: '', time_zone: validTimeZone(prof?.timezone), ...old,
      ...(features.includes('calendar') && !had.includes('calendar') ? { sync_calendar: true } : {}),
      ...(features.includes('mail') && !had.includes('mail') ? { import_mail: true, mail_since: new Date(now.getTime() - 14 * 86_400_000).toISOString() } : {}),
    };
    const row = { user_id: user.id, workspace_id: c.ws, provider, account_email: email, features, scopes: granted, status: 'active', last_error: null, settings };
    const saved = existing.data
      ? await db.from('integrations').update(row).eq('id', existing.data.id).select('id').single()
      : await db.from('integrations').insert(row).select('id').single();
    if (saved.error) return backToSettings(req, { error: 'save', provider });
    await saveTokens(db, saved.data.id, tokens, true);
    return backToSettings(req, { connected: saved.data.id });
  } catch (e) {
    console.error('integration callback', provider, e instanceof Error ? e.message : e);
    return backToSettings(req, { error: 'provider', provider });
  }
}
