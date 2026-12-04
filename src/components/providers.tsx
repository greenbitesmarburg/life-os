'use client';
import { ThemeProvider } from 'next-themes';
import { MotionConfig } from 'framer-motion';
import { Toaster } from 'sonner';
import { SWRConfig } from 'swr';
import { TipProvider } from '@/components/ui/menu';

export function Providers({ children }: { children: React.ReactNode }) {
  return (
    <ThemeProvider attribute="class" defaultTheme="system" enableSystem disableTransitionOnChange>
      {/* "user" = follow the OS reduced-motion setting */}
      <MotionConfig reducedMotion="user">
        <SWRConfig value={{ revalidateOnFocus: true, dedupingInterval: 1500, errorRetryCount: 2 }}>
          <TipProvider>{children}</TipProvider>
          <Toaster position="top-center" richColors closeButton toastOptions={{ className: 'font-sans' }} />
        </SWRConfig>
      </MotionConfig>
    </ThemeProvider>
  );
}
