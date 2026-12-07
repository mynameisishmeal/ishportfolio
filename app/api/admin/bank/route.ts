import { NextResponse } from 'next/server';
import { isAdminAuthenticated } from '@/lib/auth';
import { getStoredBankTransferConfig, updateBankTransferConfig } from '@/lib/store';
import { resolveBankTransferConfigWithEnv } from '@/lib/data';
import { safeErrorMessage, verifySameOrigin } from '@/lib/security';

export const dynamic = 'force-dynamic';

function toBankResponse(stored: Awaited<ReturnType<typeof getStoredBankTransferConfig>>) {
  const resolved = resolveBankTransferConfigWithEnv(stored);
  return {
    enabled: Boolean(stored.enabled),
    bankName: stored.bankName || '',
    accountName: stored.accountName || '',
    accountNumber: stored.accountNumber || '',
    instructions: stored.instructions || '',
    fromEnv: resolved.fromEnv,
    activeEnabled: Boolean(
      resolved.config.enabled &&
        resolved.config.bankName &&
        resolved.config.accountName &&
        resolved.config.accountNumber
    ),
  };
}

export async function GET() {
  try {
    if (!(await isAdminAuthenticated())) {
      return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
    }
    const stored = await getStoredBankTransferConfig();
    return NextResponse.json({ success: true, bank: toBankResponse(stored) });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: safeErrorMessage(err, 'Failed to load bank transfer settings') },
      { status: 500 }
    );
  }
}

export async function PUT(request: Request) {
  try {
    const csrfError = verifySameOrigin(request);
    if (csrfError) {
      return NextResponse.json({ success: false, error: csrfError }, { status: 403 });
    }

    if (!(await isAdminAuthenticated())) {
      return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
    }

    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    const current = await getStoredBankTransferConfig();

    const nextEnabled =
      typeof body?.enabled === 'boolean' ? body.enabled : current.enabled;
    const nextBankName =
      typeof body?.bankName === 'string'
        ? body.bankName.trim().slice(0, 100)
        : current.bankName;
    const nextAccountName =
      typeof body?.accountName === 'string'
        ? body.accountName.trim().slice(0, 120)
        : current.accountName;
    const nextAccountNumber =
      typeof body?.accountNumber === 'string'
        ? body.accountNumber.trim().slice(0, 40)
        : current.accountNumber;
    const nextInstructions =
      typeof body?.instructions === 'string'
        ? body.instructions.trim().slice(0, 500)
        : current.instructions;

    if (nextEnabled && (!nextBankName || !nextAccountName || !nextAccountNumber)) {
      return NextResponse.json(
        {
          success: false,
          error:
            'Bank Name, Account Name, and Account Number are required to enable Direct Bank Transfer.',
        },
        { status: 400 }
      );
    }

    const saved = await updateBankTransferConfig({
      enabled: nextEnabled,
      bankName: nextBankName,
      accountName: nextAccountName,
      accountNumber: nextAccountNumber,
      instructions: nextInstructions,
    });

    return NextResponse.json({
      success: true,
      bank: toBankResponse(saved),
    });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: safeErrorMessage(err, 'Failed to save bank transfer settings') },
      { status: 500 }
    );
  }
}
