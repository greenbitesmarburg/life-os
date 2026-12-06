import { NextResponse, type NextRequest } from 'next/server';
import { scopesFor, type Feature } from '@/lib/domain/integrations';
import { ADAPTERS, FEATURES, isProvider } from '@/lib/server/integrations/providers';
import { encryptionReady, pkce, randomState } from '@/lib/server/integrations/crypto';
import { allowed, backToSettings, currentUser, OAUTH_COOKIE, redirectUri, type OAuthCookie } from '@/lib/server/integrations/oauth';

export const runtime = 'nodejs';

/** Starts the OAuth flow: /api/integrations/google/connect?features=calendar,mail&ws=<workspace id> */
export async function GET(req: NextRequest, { params }: { params: Promise<{ provider: string }> }) {
  const { provider } = await params;
  if (!isProvider(provider)) return NextResponse.json({ error: 'Unknown provider' }, { status: 404 });
  const { db, user } = await currentUser();
  if (!user) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });
  const a = ADAPTERS[provider];
  if (!a.configured() || !encryptionReady() || !process.env.SUPABASE_SERVICE_ROLE_KEY) return backToSettings(req, { error: 'not_configured', provider });
  if (!allowed(`connect:${user.id}`, 10)) return backToSettings(req, { error: 'too_many', provider });

  const features = [...new Set((req.nextUrl.searchParams.get('features') ?? 'calendar').split(',').filter((f): f is Feature => (FEATURES as string[]).includes(f)))];
  if (!features.length) return backToSettings(req, { error: 'no_feature', provider });
  const ws = req.nextUrl.searchParams.get('ws') ?? '';
  const { data: mem } = await db.from('workspace_members').select('role').eq('workspace_id', ws).eq('user_id', user.id).maybeSingle();
  if (!mem || mem.role === 'viewer') return backToSettings(req, { error: 'workspace', provider });

  const { verifier, challenge } = pkce();
  const state = randomState();
  const cookie: OAuthCookie = { state, verifier, provider, features, ws, uid: user.id, at: Date.now() };
  const res = NextResponse.redirect(a.authUrl({ state, challenge, redirectUri: redirectUri(req, provider), scopes: scopesFor(provider, features) }));
  res.cookies.set(OAUTH_COOKIE, Buffer.from(JSON.stringify(cookie)).toString('base64url'), {
    httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax', path: '/api/integrations', maxAge: 600,
  });
  return res;
}
