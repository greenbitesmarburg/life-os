'use client';
import * as React from 'react';
import useSWR from 'swr';
import { Sparkles, ShieldCheck } from 'lucide-react';
import { toast } from 'sonner';
import { supabase } from '@/lib/supabase/client';
import { useApp } from '@/lib/data';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog';
import { Switch } from '@/components/ui/misc';

export interface AiProviderInfo { id: string; label: string; model: string; configured: boolean; dailyLimit: number; external: boolean }
export interface AiUsageRow { provider: string; feature: string; requests: number; failures: number; cached: number; input_tokens: number; output_tokens: number }
export interface AiStatus { configured: boolean; model: string | null; consent: boolean; providers?: AiProviderInfo[]; userDailyLimit?: number; usageToday?: AiUsageRow[] }

export function useAiStatus() {
  return useSWR<AiStatus>('ai-status', async () => {
    const r = await fetch('/api/ai');
    if (!r.ok) throw new Error('status');
    return r.json();
  }, { revalidateOnFocus: false });
}

export async function analyze<T>(mode: 'invoice' | 'document' | 'translate' | 'inbox' | 'explain' | 'compare', text: string, opts: { useAi: boolean; target?: 'en' | 'de'; workspaceId?: string | null; lang?: 'en' | 'de'; textB?: string }): Promise<{ result: T | null; provider: string; warning?: string | null }> {
  const r = await fetch('/api/ai', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mode, text, ...opts }) });
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error ?? 'Analysis failed');
  return r.json();
}

/** Explains exactly what is sent and stores the user's consent on their profile. */
export function AiConsentDialog({ open, onOpenChange, onGranted }: { open: boolean; onOpenChange: (o: boolean) => void; onGranted?: () => void }) {
  const { user, refreshProfile } = useApp();
  const status = useAiStatus();
  const [busy, setBusy] = React.useState(false);
  async function grant() {
    setBusy(true);
    const { error } = await supabase().from('profiles').update({ ai_consent: true, ai_consent_at: new Date().toISOString() }).eq('id', user.id);
    setBusy(false);
    if (error) return toast.error(error.message);
    await Promise.all([refreshProfile(), status.mutate()]);
    toast.success('AI assistant enabled');
    onOpenChange(false);
    onGranted?.();
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="Use the AI assistant?" description="Optional. Everything also works without AI using built-in rules.">
        <div className="space-y-3 text-sm">
          <p className="flex gap-2"><ShieldCheck className="mt-0.5 size-4 shrink-0 text-primary" />Text recognition (OCR) always runs on your device. Your original files are never sent to the AI.</p>
          <p className="flex gap-2"><Sparkles className="mt-0.5 size-4 shrink-0 text-lavender" />When you choose “Analyse with AI”, only the extracted <strong>text</strong> of that item is sent from the server to the configured AI provider — <strong>{status.data?.model ?? 'none configured yet'}</strong> — to suggest fields, summaries, translations and to-dos. If one provider is unavailable, the next one in this list is used.</p>
          <p className="text-muted-foreground">Free tiers of cloud AI providers (e.g. Google, Groq, OpenRouter) may use submitted content to improve their products; a self-hosted Ollama server keeps it with you. Don’t use the AI for documents you consider highly sensitive (health, ID). You can withdraw consent at any time in Settings → Privacy & AI.</p>
          {!status.data?.configured && <p className="rounded-md bg-warning/10 px-3 py-2 text-warning">No AI provider is configured on the server yet (e.g. GEMINI_API_KEY), so the AI won’t run until one is added.</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Not now</Button>
          <Button onClick={grant} loading={busy}><Sparkles />I agree</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Per-action switch: "Analyse with AI". Asks for consent the first time. */
export function AiToggle({ value, onChange }: { value: boolean; onChange: (v: boolean) => void }) {
  const { profile } = useApp();
  const status = useAiStatus();
  const [consentOpen, setConsentOpen] = React.useState(false);
  const available = status.data?.configured;
  return (
    <>
      <label className={`flex items-center gap-2 text-sm ${available ? '' : 'opacity-60'}`} title={available ? undefined : 'Add an AI provider key (e.g. GEMINI_API_KEY) to enable'}>
        <Switch
          checked={value && Boolean(available) && profile.ai_consent}
          disabled={!available}
          onCheckedChange={(v) => { if (v && !profile.ai_consent) setConsentOpen(true); else onChange(v); }}
          aria-label="Analyse with AI"
        />
        <Sparkles className="size-4 text-lavender" />Analyse with AI
        {!available && <span className="text-xs text-muted-foreground">(not configured)</span>}
      </label>
      <AiConsentDialog open={consentOpen} onOpenChange={setConsentOpen} onGranted={() => onChange(true)} />
    </>
  );
}

/** Settings → Privacy & AI: configured providers, their daily budgets and today's usage of this user. */
export function AiUsagePanel({ status }: { status: AiStatus | undefined }) {
  if (!status?.providers) return null;
  const usage = status.usageToday ?? [];
  const sum = (k: keyof AiUsageRow, provider?: string) => usage.filter((u) => !provider || u.provider === provider).reduce((s, u) => s + Number(u[k] ?? 0), 0);
  const used = sum('requests');
  const limit = status.userDailyLimit ?? 0;
  return (
    <div className="rounded-lg border">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b px-3 py-2">
        <p className="font-medium">Today’s AI use</p>
        <p className="text-xs text-muted-foreground tabular-nums">{used} of {limit} requests · {sum('cached')} from cache · {sum('failures')} failed (fell back)</p>
      </div>
      <ul className="divide-y text-xs">
        {status.providers.map((p, i) => (
          <li key={p.id} className="flex flex-wrap items-center gap-2 px-3 py-2">
            <span className="w-4 text-muted-foreground">{i + 1}.</span>
            <span className={p.configured ? 'font-medium' : 'text-muted-foreground'}>{p.label}</span>
            <span className="text-muted-foreground">{p.model}</span>
            {!p.external && <span className="rounded bg-muted px-1.5">stays on your server</span>}
            <span className="ml-auto tabular-nums text-muted-foreground">{p.configured ? `${sum('requests', p.id)} today · app budget ${p.dailyLimit}/day` : 'not configured'}</span>
          </li>
        ))}
      </ul>
      <p className="border-t px-3 py-2 text-[11px] text-muted-foreground">Free tiers are limited. When one provider’s quota or the daily budget runs out, the next configured one is used; when none is left, built-in rules take over. Repeated requests are answered from a private cache.</p>
    </div>
  );
}
