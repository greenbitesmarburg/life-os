import { Briefcase, CalendarDays, Sunrise, CheckSquare, FileText, Inbox, LayoutDashboard, ScrollText, Settings, Sprout, Wallet, Bell, Workflow } from 'lucide-react';
import { isEnabled } from '@/lib/features';

export const NAV: readonly { href: string; label: string; icon: typeof Bell }[] = [
  { href: '/', label: 'Dashboard', icon: LayoutDashboard },
  { href: '/inbox', label: 'Smart Inbox', icon: Inbox },
  ...(isEnabled('reviews') ? [{ href: '/review', label: 'Daily review', icon: Sunrise }] : []),
  { href: '/tasks', label: 'Tasks', icon: CheckSquare },
  { href: '/calendar', label: 'Calendar', icon: CalendarDays },
  { href: '/finance', label: 'Finance', icon: Wallet },
  { href: '/contracts', label: 'Contracts', icon: ScrollText },
  { href: '/documents', label: 'Documents', icon: FileText },
  ...(isEnabled('business') ? [{ href: '/business', label: 'Business', icon: Briefcase }] : []),
  ...(isEnabled('life') ? [{ href: '/life', label: 'Life', icon: Sprout }] : []),
  ...(isEnabled('automations') ? [{ href: '/automations', label: 'Automations', icon: Workflow }] : []),
];

export const SECONDARY = [
  { href: '/notifications', label: 'Notifications', icon: Bell },
  { href: '/settings', label: 'Settings', icon: Settings },
] as const;

export const MOBILE = ['/', '/tasks', '/calendar', '/finance'] as const;
