'use client';
import * as React from 'react';
import { use } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { supabase } from '@/lib/supabase/client';
import { useApp } from '@/lib/data';
import { errorMessage } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Card, PageHeader } from '@/components/ui/misc';

const REASON: Record<string, string> = {
  'invitation not found': 'This link is not valid (any more). The owner may have revoked it — ask for a new one.',
  'invitation already used': 'This link has already been used by someone else.',
  'invitation expired': 'This link has expired. Ask the owner for a new one.',
  'this invitation is for another e-mail address': 'This invitation was sent to a different e-mail address. Sign in with that address, or ask the owner to invite this one.',
};

/** Accepts a workspace invitation link. The signed-out case is handled by the middleware (login, then back here). */
export default function InvitePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = use(params);
  const router = useRouter();
  const { refreshMeta, setSelected } = useApp();
  const [state, setState] = React.useState<{ busy: boolean; error?: string }>({ busy: false });

  async function accept() {
    setState({ busy: true });
    const { data, error } = await supabase().rpc('accept_invite', { token });
    if (error) {
      const msg = errorMessage(error);
      return setState({ busy: false, error: Object.entries(REASON).find(([k]) => msg.includes(k))?.[1] ?? msg });
    }
    await refreshMeta();
    if (typeof data === 'string') setSelected(data);
    router.replace('/');
  }

  return (
    <div className="mx-auto max-w-md">
      <PageHeader title="Workspace invitation" />
      <Card className="grid gap-3 p-4 text-sm">
        <p>You’ve been invited to join a shared workspace. Once you accept, its members can see your name and e-mail address, and you’ll see the parts of the workspace the owner gave you access to.</p>
        {state.error && <p className="text-destructive">{state.error}</p>}
        <div className="flex gap-2">
          <Button onClick={accept} loading={state.busy}>Accept invitation</Button>
          <Link href="/" className="inline-flex items-center px-3 text-sm text-muted-foreground hover:underline">Not now</Link>
        </div>
      </Card>
    </div>
  );
}
