'use client';
import * as React from 'react';
import { toast } from 'sonner';
import { KeyRound, LogOut, ShieldCheck, Trash2 } from 'lucide-react';
import { supabase } from '@/lib/supabase/client';
import { errorMessage } from '@/lib/utils';
import { fmtDate } from '@/lib/domain/dates';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/form';
import { Badge, Card, CardHeader, Skeleton } from '@/components/ui/misc';

interface Factor { id: string; friendly_name?: string | null; factor_type: string; status: string; created_at: string }

const codeOk = (c: string) => /^\d{6}$/.test(c.trim());

function CodeInput({ value, onChange, id }: { value: string; onChange: (v: string) => void; id: string }) {
  return <Input id={id} value={value} onChange={(e) => onChange(e.target.value.replace(/\D/g, '').slice(0, 6))} inputMode="numeric" autoComplete="one-time-code" placeholder="123456" className="w-36 text-center font-mono tracking-[0.3em]" />;
}

/** Settings card: turn on two-step sign-in with an authenticator app (TOTP), add a backup device, turn it off. */
export function MfaSettings() {
  const [factors, setFactors] = React.useState<Factor[] | null>(null);
  const [aal, setAal] = React.useState<string | null>(null);
  const [enroll, setEnroll] = React.useState<{ id: string; qr: string; secret: string } | null>(null);
  const [code, setCode] = React.useState('');
  const [busy, setBusy] = React.useState(false);

  const load = React.useCallback(async () => {
    const [{ data, error }, lvl] = await Promise.all([supabase().auth.mfa.listFactors(), supabase().auth.mfa.getAuthenticatorAssuranceLevel()]);
    if (error) { toast.error(errorMessage(error)); setFactors([]); return; }
    setFactors((data?.all ?? []).filter((f) => f.factor_type === 'totp') as Factor[]);
    setAal(lvl.data?.currentLevel ?? null);
  }, []);
  React.useEffect(() => { void load(); }, [load]);

  const verified = factors?.filter((f) => f.status === 'verified') ?? [];

  async function start() {
    setBusy(true);
    // clean up a setup that was never finished, so the name stays unique
    for (const f of factors?.filter((x) => x.status !== 'verified') ?? []) await supabase().auth.mfa.unenroll({ factorId: f.id });
    const { data, error } = await supabase().auth.mfa.enroll({ factorType: 'totp', friendlyName: verified.length ? `Backup device ${verified.length + 1}` : 'Authenticator app' });
    setBusy(false);
    if (error) return toast.error(/disabled|not enabled/i.test(error.message) ? 'Two-step sign-in isn’t enabled for this project yet (Supabase → Authentication → Multi-Factor).' : errorMessage(error));
    setEnroll({ id: data.id, qr: data.totp.qr_code, secret: data.totp.secret });
    setCode('');
  }
  async function confirm(e: React.FormEvent) {
    e.preventDefault();
    if (!enroll || !codeOk(code)) return toast.error('Enter the 6-digit code from the app.');
    setBusy(true);
    const { error } = await supabase().auth.mfa.challengeAndVerify({ factorId: enroll.id, code: code.trim() });
    setBusy(false);
    if (error) return toast.error(/invalid|expired/i.test(error.message) ? 'That code didn’t match. Check the time on your phone and try the next code.' : errorMessage(error));
    toast.success('Two-step sign-in is on');
    setEnroll(null);
    void load();
  }
  async function cancel() {
    if (enroll) await supabase().auth.mfa.unenroll({ factorId: enroll.id });
    setEnroll(null);
    void load();
  }
  async function remove(f: Factor) {
    const last = verified.length === 1;
    if (!window.confirm(last ? 'Turn off two-step sign-in? Your password alone will be enough to sign in again.' : `Remove “${f.friendly_name ?? 'this device'}”?`)) return;
    const { error } = await supabase().auth.mfa.unenroll({ factorId: f.id });
    if (error) return toast.error(/aal2/i.test(error.message) ? 'Sign out and in again with your code, then try once more.' : errorMessage(error));
    await supabase().auth.refreshSession();
    toast.success(last ? 'Two-step sign-in is off' : 'Device removed');
    void load();
  }

  return (
    <Card>
      <CardHeader icon={<ShieldCheck />} title="Two-step sign-in" subtitle="Ask for a code from an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password, Authy…) after your password."
        action={verified.length ? <Badge tone="success">On</Badge> : <Badge tone="outline">Off</Badge>} />
      <div className="grid gap-3 px-4 pb-4 text-sm">
        {!factors ? <Skeleton className="h-10" /> : enroll ? (
          <form onSubmit={confirm} className="grid gap-3">
            <p>1. Scan this code with your authenticator app.</p>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={enroll.qr} alt="QR code for your authenticator app" className="size-44 rounded-lg border bg-white p-2" />
            <p className="text-xs text-muted-foreground">Can’t scan? Enter this key by hand: <code className="select-all break-all rounded bg-muted px-1">{enroll.secret}</code></p>
            <Field label="2. Enter the 6-digit code it shows" htmlFor="mfa-code"><CodeInput id="mfa-code" value={code} onChange={setCode} /></Field>
            <div className="flex gap-2"><Button type="submit" size="sm" loading={busy}>Turn on</Button><Button type="button" size="sm" variant="ghost" onClick={cancel}>Cancel</Button></div>
          </form>
        ) : (
          <>
            {verified.length > 0 && (
              <ul className="divide-y rounded-lg border">
                {verified.map((f) => (
                  <li key={f.id} className="flex items-center gap-2 px-3 py-2">
                    <KeyRound className="size-4 text-muted-foreground" />
                    <span className="flex-1">{f.friendly_name ?? 'Authenticator app'} <span className="text-xs text-muted-foreground">· added {fmtDate(f.created_at)}</span></span>
                    <Button size="icon-sm" variant="ghost" aria-label={`Remove ${f.friendly_name ?? 'device'}`} onClick={() => remove(f)}><Trash2 /></Button>
                  </li>
                ))}
              </ul>
            )}
            {verified.length > 0 && aal !== 'aal2' && <p className="text-xs text-warning">Sign out and back in with a code to change these settings.</p>}
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" variant={verified.length ? 'outline' : 'default'} loading={busy} onClick={start} disabled={verified.length > 0 && aal !== 'aal2'}>{verified.length ? 'Add a backup device' : 'Turn on'}</Button>
              <p className="text-xs text-muted-foreground">{verified.length ? 'There are no recovery codes — a second device (or a password manager) keeps you from being locked out.' : 'Once on, every device needs the code once per sign-in. Your data stays locked to sessions without it.'}</p>
            </div>
          </>
        )}
      </div>
    </Card>
  );
}

/** Shown instead of the app when the session still needs the second factor. */
export function MfaGate() {
  const [code, setCode] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!codeOk(code)) return setError('Enter the 6-digit code from your authenticator app.');
    setBusy(true); setError(null);
    const { data } = await supabase().auth.mfa.listFactors();
    const factors = (data?.totp ?? []).filter((f) => f.status === 'verified');
    for (const f of factors) {
      const { error: err } = await supabase().auth.mfa.challengeAndVerify({ factorId: f.id, code: code.trim() });
      if (!err) { window.location.reload(); return; }
    }
    setBusy(false);
    setError('That code didn’t match. Wait for the next code and try again.');
  }
  async function signOut() {
    await supabase().auth.signOut();
    window.location.href = '/login';
  }
  return (
    <main className="grid min-h-dvh place-items-center p-6">
      <form onSubmit={submit} className="grid w-full max-w-sm gap-4 rounded-2xl border bg-card p-6 shadow-sm">
        <div>
          <ShieldCheck className="mb-2 size-8 text-primary" />
          <h1 className="text-lg font-semibold">Enter your code</h1>
          <p className="text-sm text-muted-foreground">Open your authenticator app and enter the 6-digit code for Life OS.</p>
        </div>
        <CodeInput id="gate-code" value={code} onChange={setCode} />
        {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
        <div className="flex items-center gap-2">
          <Button type="submit" loading={busy}>Continue</Button>
          <Button type="button" variant="ghost" onClick={signOut}><LogOut />Sign out</Button>
        </div>
      </form>
    </main>
  );
}
