'use client';
import * as React from 'react';
import { Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { EmptyState, PageHeader } from '@/components/ui/misc';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { OverviewTab } from '@/components/business/overview';
import { PipelineTab } from '@/components/business/pipeline';
import { CustomersTab } from '@/components/business/customers';
import { ReportsTab } from '@/components/business/reports';
import { isEnabled } from '@/lib/features';

const TABS = ['overview', 'pipeline', 'customers', 'reports'] as const;

export default function BusinessPage() {
  return <Suspense><Business /></Suspense>;
}

function Business() {
  const params = useSearchParams();
  const router = useRouter();
  const tab = (TABS as readonly string[]).includes(params.get('tab') ?? '') ? params.get('tab')! : 'overview';
  const openId = params.get('open');
  const go = (t: string, open?: string | null) => router.replace(`/business?tab=${t}${open ? `&open=${open}` : ''}`, { scroll: false });
  if (!isEnabled('business')) return <EmptyState title="Business is switched off" body="This module is disabled with NEXT_PUBLIC_DISABLED_FEATURES." />;
  return (
    <div>
      <PageHeader title="Business" subtitle="Customers, suppliers and deals, your numbers against targets, and one report across all workspaces in the switcher." />
      <Tabs value={tab} onValueChange={(t) => go(t)}>
        <TabsList className="w-full justify-start overflow-x-auto sm:w-auto print:hidden">
          <TabsTrigger value="overview">KPIs & targets</TabsTrigger>
          <TabsTrigger value="pipeline">Pipeline</TabsTrigger>
          <TabsTrigger value="customers">Customers & suppliers</TabsTrigger>
          <TabsTrigger value="reports">Reports</TabsTrigger>
        </TabsList>
        <TabsContent value="overview"><OverviewTab /></TabsContent>
        <TabsContent value="pipeline"><PipelineTab /></TabsContent>
        <TabsContent value="customers"><CustomersTab openId={openId} onOpen={(id) => go('customers', id)} /></TabsContent>
        <TabsContent value="reports"><ReportsTab /></TabsContent>
      </Tabs>
    </div>
  );
}
