import { NextResponse } from 'next/server';
import { ADAPTERS } from '@/lib/server/integrations/providers';
import { encryptionReady } from '@/lib/server/integrations/crypto';

export const runtime = 'nodejs';

/** Which providers the server is set up for (no secrets, just yes/no). */
export async function GET() {
  return NextResponse.json({
    google: ADAPTERS.google.configured(), microsoft: ADAPTERS.microsoft.configured(), encryption: encryptionReady(),
    serviceRole: Boolean(process.env.SUPABASE_SERVICE_ROLE_KEY),
  });
}
