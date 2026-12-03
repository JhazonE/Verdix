import { NextRequest, NextResponse } from 'next/server';
import { parseLogoDataUrl } from '@/lib/app-logo';
import { readLogo, writeLogo } from '../../../lib/app-logo-db';

/**
 * The custom system logo (Developer Options → System Name & Logo). Which
 * version is current is reported by GET /api/app-name.
 */

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  try {
    const logo = await readLogo();
    if (!logo) return new NextResponse(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });

    // Only a URL naming this exact version may be cached for good.
    const exact = new URL(request.url).searchParams.get('v') === logo.version;
    return new NextResponse(new Uint8Array(Buffer.from(logo.data, 'base64')), {
      headers: {
        'Content-Type': 'image/png',
        'Cache-Control': exact ? 'public, max-age=31536000, immutable' : 'no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch (error) {
    console.error('Error fetching app logo:', error);
    return NextResponse.json({ success: false, error: 'Failed to fetch logo' }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => ({}));
    // null removes the custom logo; anything else must be a PNG data URL.
    const base64 = body?.logo === null ? null : parseLogoDataUrl(body?.logo);
    if (body?.logo !== null && !base64) {
      return NextResponse.json({ success: false, error: 'Logo must be a PNG image of reasonable size' }, { status: 400 });
    }
    return NextResponse.json({ success: true, version: await writeLogo(base64) });
  } catch (error) {
    console.error('Error updating app logo:', error);
    return NextResponse.json({ success: false, error: 'Failed to update logo' }, { status: 500 });
  }
}
