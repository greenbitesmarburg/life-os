import { redirect } from 'next/navigation';
import { supabaseServer } from '@/lib/supabase/server';
import { AppProvider } from '@/lib/data';
import { Shell } from '@/components/shell/shell';
import type { Profile } from '@/lib/types';
import { MfaGate } from '@/components/experience/mfa';

export const dynamic = 'force-dynamic';

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const db = await supabaseServer();
  const { data: { user } } = await db.auth.getUser();
  if (!user) redirect('/login');
  // two-step sign-in: until the code is entered the database returns nothing, so ask for it first
  const { data: aal } = await db.auth.mfa.getAuthenticatorAssuranceLevel();
  if (aal && aal.nextLevel === 'aal2' && aal.currentLevel !== 'aal2') return <MfaGate />;
  const { data: profile } = await db.from('profiles').select('*').eq('id', user.id).single();
  if (!profile) {
    return (
      <main className="grid min-h-dvh place-items-center p-6 text-center">
        <div className="max-w-sm">
          <p className="font-medium">Your profile could not be loaded.</p>
          <p className="mt-1 text-sm text-muted-foreground">Check that all database migrations in supabase/migrations were applied, then reload.</p>
        </div>
      </main>
    );
  }
  return (
    <AppProvider user={user} initialProfile={profile as Profile}>
      <Shell>{children}</Shell>
    </AppProvider>
  );
}
