'use client';
import * as React from 'react';
import { Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { motion } from 'framer-motion';
import { Mail, KeyRound } from 'lucide-react';
import { toast } from 'sonner';
import { supabase } from '@/lib/supabase/client';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/form';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';

export default function LoginPage() {
  return (
    <Suspense>
      <Login />
    </Suspense>
  );
}

function Login() {
  const router = useRouter();
  const params = useSearchParams();
  const next = params.get('next') ?? '/';
  const [email, setEmail] = React.useState('');
  const [password, setPassword] = React.useState('');
  const [name, setName] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [sent, setSent] = React.useState(false);
  const deleted = params.get('deleted') === '1';
  const [error, setError] = React.useState<string | null>(params.get('error') === 'link' ? 'That sign-in link is invalid or expired. Request a new one.' : null);
  const site = typeof window !== 'undefined' ? window.location.origin : '';

  async function signIn(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setError(null);
    const { error } = await supabase().auth.signInWithPassword({ email, password });
    setBusy(false);
    if (error) return setError(error.message === 'Invalid login credentials' ? 'E-mail or password is wrong.' : error.message);
    router.replace(next);
    router.refresh();
  }

  async function signUp(e: React.FormEvent) {
    e.preventDefault();
    if (password.length < 8) return setError('Use at least 8 characters for your password.');
    setBusy(true); setError(null);
    const { data, error } = await supabase().auth.signUp({ email, password, options: { data: { display_name: name || undefined }, emailRedirectTo: `${site}/auth/callback` } });
    setBusy(false);
    if (error) return setError(error.message);
    if (data.session) { router.replace('/'); router.refresh(); }
    else { setSent(true); toast.success('Check your inbox to confirm your e-mail.'); }
  }

  async function magic(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setError(null);
    const { error } = await supabase().auth.signInWithOtp({ email, options: { emailRedirectTo: `${site}/auth/callback?next=${encodeURIComponent(next)}`, shouldCreateUser: false } });
    setBusy(false);
    if (error) return setError(error.message);
    setSent(true);
  }

  return (
    <main className="grid min-h-dvh place-items-center bg-[radial-gradient(ellipse_at_top_left,color-mix(in_oklab,var(--c-sage)_22%,transparent),transparent_55%),radial-gradient(ellipse_at_bottom_right,color-mix(in_oklab,var(--c-lavender)_22%,transparent),transparent_55%)] px-4 py-10">
      <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.35 }} className="w-full max-w-sm">
        <div className="mb-6 flex items-center gap-3">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/icon.svg" alt="" className="size-10" />
          <div>
            <h1 className="text-xl font-semibold">Life OS</h1>
            <p className="text-sm text-muted-foreground">Life and business, calmly organised.</p>
          </div>
        </div>
        <div className="rounded-2xl border bg-card p-5 shadow-sm">
          {sent ? (
            <div className="py-6 text-center">
              <Mail className="mx-auto mb-3 size-8 text-primary" />
              <p className="font-medium">Check your e-mail</p>
              <p className="mt-1 text-sm text-muted-foreground">We sent a link to {email}. Open it on this device to continue.</p>
              <Button variant="link" className="mt-3" onClick={() => setSent(false)}>Use another method</Button>
            </div>
          ) : (
            <Tabs defaultValue="signin" onValueChange={() => setError(null)}>
              <TabsList className="grid w-full grid-cols-3">
                <TabsTrigger value="signin">Sign in</TabsTrigger>
                <TabsTrigger value="magic">E-mail link</TabsTrigger>
                <TabsTrigger value="signup">Create</TabsTrigger>
              </TabsList>
              <TabsContent value="signin">
                <form onSubmit={signIn} className="grid gap-3">
                  <Field label="E-mail" htmlFor="email"><Input id="email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
                  <Field label="Password" htmlFor="pw"><Input id="pw" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
                  <Button type="submit" loading={busy} className="mt-1"><KeyRound />Sign in</Button>
                </form>
              </TabsContent>
              <TabsContent value="magic">
                <form onSubmit={magic} className="grid gap-3">
                  <Field label="E-mail" htmlFor="email2" hint="We'll e-mail you a one-time sign-in link."><Input id="email2" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
                  <Button type="submit" loading={busy}><Mail />Send link</Button>
                </form>
              </TabsContent>
              <TabsContent value="signup">
                <form onSubmit={signUp} className="grid gap-3">
                  <Field label="Your name" htmlFor="name"><Input id="name" autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} /></Field>
                  <Field label="E-mail" htmlFor="email3"><Input id="email3" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
                  <Field label="Password" htmlFor="pw3" hint="At least 8 characters."><Input id="pw3" type="password" autoComplete="new-password" required minLength={8} value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
                  <Button type="submit" loading={busy}>Create account</Button>
                  <p className="text-xs text-muted-foreground">Your data stays in your own Supabase project. See <a className="underline" href="/privacy">privacy</a>.</p>
                </form>
              </TabsContent>
            </Tabs>
          )}
          {deleted && !error && <p role="status" className="mt-3 rounded-md bg-success/10 px-3 py-2 text-sm text-success">Your account and all its data were deleted.</p>}
          {error && <p role="alert" className="mt-3 rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</p>}
        </div>
      </motion.div>
    </main>
  );
}
