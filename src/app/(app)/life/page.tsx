'use client';
import * as React from 'react';
import { Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { PageHeader, EmptyState } from '@/components/ui/misc';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { GoalsTab } from '@/components/life/goals';
import { HabitsTab } from '@/components/life/habits';
import { PeopleTab } from '@/components/life/people';
import { ThingsTab } from '@/components/life/things';
import { FocusTab } from '@/components/life/focus';
import { isEnabled } from '@/lib/features';

const TABS = ['habits', 'goals', 'people', 'things', 'focus'] as const;

export default function LifePage() {
  return <Suspense><Life /></Suspense>;
}

function Life() {
  const params = useSearchParams();
  const router = useRouter();
  const tab = (TABS as readonly string[]).includes(params.get('tab') ?? '') ? params.get('tab')! : 'habits';
  const openId = params.get('open');
  const setTab = (t: string) => router.replace(`/life?tab=${t}`, { scroll: false });
  const setOpen = (id: string | null) => router.replace(`/life?tab=${tab}${id ? `&open=${id}` : ''}`, { scroll: false });

  if (!isEnabled('life')) return <EmptyState title="Life is switched off" body="This module is disabled with NEXT_PUBLIC_DISABLED_FEATURES." />;
  return (
    <div>
      <PageHeader title="Life" subtitle="Habits, goals, the people who matter, the things you own — and time to focus." />
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className="w-full justify-start overflow-x-auto sm:w-auto">
          <TabsTrigger value="habits">Habits & routines</TabsTrigger>
          <TabsTrigger value="goals">Goals</TabsTrigger>
          <TabsTrigger value="people">People</TabsTrigger>
          <TabsTrigger value="things">Things</TabsTrigger>
          <TabsTrigger value="focus">Focus</TabsTrigger>
        </TabsList>
        <TabsContent value="habits"><HabitsTab /></TabsContent>
        <TabsContent value="goals"><GoalsTab openId={tab === 'goals' ? openId : null} onOpen={setOpen} /></TabsContent>
        <TabsContent value="people"><PeopleTab openId={tab === 'people' ? openId : null} onOpen={setOpen} /></TabsContent>
        <TabsContent value="things"><ThingsTab openId={tab === 'things' ? openId : null} onOpen={setOpen} /></TabsContent>
        <TabsContent value="focus"><FocusTab /></TabsContent>
      </Tabs>
    </div>
  );
}
