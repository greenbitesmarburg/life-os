'use client';
import * as React from 'react';
import { Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { EmptyState, PageHeader } from '@/components/ui/misc';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { RulesTab } from '@/components/automations/rules';
import { RunsTab } from '@/components/automations/runs';
import { DraftsTab } from '@/components/automations/drafts';
import { isEnabled } from '@/lib/features';

const TABS = ['rules', 'runs', 'drafts'] as const;

export default function AutomationsPage() {
  return <Suspense><Automations /></Suspense>;
}

function Automations() {
  const params = useSearchParams();
  const router = useRouter();
  const tab = (TABS as readonly string[]).includes(params.get('tab') ?? '') ? params.get('tab')! : 'rules';
  if (!isEnabled('automations')) return <EmptyState title="Automations are switched off" body="This module is disabled with NEXT_PUBLIC_DISABLED_FEATURES." />;
  return (
    <div>
      <PageHeader title="Automations" subtitle="Let Life OS remind, create tasks, prepare letters and talk to n8n — you stay in control of what is sent." />
      <Tabs value={tab} onValueChange={(t) => router.replace(`/automations?tab=${t}`, { scroll: false })}>
        <TabsList className="w-full justify-start sm:w-auto">
          <TabsTrigger value="rules">Rules</TabsTrigger>
          <TabsTrigger value="runs">Run log</TabsTrigger>
          <TabsTrigger value="drafts">Drafts</TabsTrigger>
        </TabsList>
        <TabsContent value="rules"><RulesTab /></TabsContent>
        <TabsContent value="runs"><RunsTab /></TabsContent>
        <TabsContent value="drafts"><DraftsTab /></TabsContent>
      </Tabs>
    </div>
  );
}
