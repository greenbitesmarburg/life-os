'use client';
import { EmptyState, PageHeader } from '@/components/ui/misc';
import { ReviewPage } from '@/components/experience/review';
import { isEnabled } from '@/lib/features';

export default function Review() {
  if (!isEnabled('reviews')) return <EmptyState title="Daily review is switched off" body="This module is disabled with NEXT_PUBLIC_DISABLED_FEATURES." />;
  return (
    <div>
      <PageHeader title="Daily review" subtitle="Two minutes in the morning to plan, two in the evening to close the day. Private to you, across all workspaces." />
      <ReviewPage />
    </div>
  );
}
