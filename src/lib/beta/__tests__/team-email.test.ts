import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const { send } = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock('resend', () => ({
  Resend: class {
    emails = { send };
  },
}));

import { sendBetaUploadEmail } from '@/lib/resend';

const upload = {
  documentTypeName: 'US Visa',
  result: 'rejected',
  reason: 'Both eyes must be open.',
  at: new Date('2026-12-24T21:08:09Z'),
} as const;

beforeEach(() => {
  send.mockReset().mockResolvedValue({ data: { id: 'email-1' }, error: null });
  vi.stubEnv('ADMIN_EMAIL', 'team@example.com');
  vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://example.com');
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('sendBetaUploadEmail', () => {
  it('tells the team the document, result, reason and time with its timezone', async () => {
    await sendBetaUploadEmail(upload);
    expect(send).toHaveBeenCalledTimes(1);
    const email = send.mock.calls[0][0];
    expect(email.to).toBe('team@example.com');
    expect(email.subject).toBe('Free photo: Rejected by the photo check — US Visa');
    const text = email.html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    expect(text).toContain('Result Rejected by the photo check Reason Both eyes must be open. Document US Visa');
    expect(text).toMatch(/Time Dec 24, 2026, 9:08:09\sPM UTC/);
    expect(email).not.toHaveProperty('attachments');
    expect(email.html).not.toContain('<img');
  });

  it('leaves the reason out when there is none', async () => {
    await sendBetaUploadEmail({ ...upload, result: 'downloaded', reason: undefined });
    expect(send.mock.calls[0][0].html).not.toContain('Reason');
  });

  it('escapes everything it shows', async () => {
    const attack = `"><img src=x onerror="alert('hi')">&`;
    await sendBetaUploadEmail({ ...upload, documentTypeName: attack, reason: attack });
    const { html } = send.mock.calls[0][0];
    expect(html).not.toContain('<img');
    expect(html.split('&quot;&gt;&lt;img src=x onerror=&quot;alert(')).toHaveLength(3);
  });

  it('skips with a warning when ADMIN_EMAIL is missing', async () => {
    vi.stubEnv('ADMIN_EMAIL', '');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(sendBetaUploadEmail(upload)).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('ADMIN_EMAIL'));
    expect(send).not.toHaveBeenCalled();
  });

  it('throws when Resend refuses it, which its client only reports in the result', async () => {
    send.mockResolvedValue({ data: null, error: { name: 'rate_limit_exceeded', message: 'Too many requests' } });
    await expect(sendBetaUploadEmail(upload)).rejects.toThrow('Too many requests');
  });
});
