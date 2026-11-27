import { describe, expect, it } from 'vitest';
import { getConnectionCategoryDisplay, sanitizeDiagnosticMessage } from './diagnosticLabels';

describe('SupabaseConnectionDiagnostic helpers', () => {
  it('maps every connection check category to its user-facing status label', () => {
    expect(getConnectionCategoryDisplay('connected').label).toBe('Connected');
    expect(getConnectionCategoryDisplay('configuration_error').label).toBe('Configuration error');
    expect(getConnectionCategoryDisplay('initialization_error').label).toBe('Initialization error');
    expect(getConnectionCategoryDisplay('network_error').label).toBe('Network error');
    expect(getConnectionCategoryDisplay('api_error').label).toBe('API error');
  });

  it('redacts URLs, keys, headers, and JWT session tokens from diagnostic messages', () => {
    const raw =
      'Failed calling https://abcxyz.supabase.co/auth/v1/settings with apikey: sb_publishable_secret123 and Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoiYW5vbiJ9.sig123';
    const sanitized = sanitizeDiagnosticMessage(raw);

    expect(sanitized).not.toContain('abcxyz.supabase.co');
    expect(sanitized).not.toContain('sb_publishable_secret123');
    expect(sanitized).not.toContain('eyJhbGciOiJIUzI1NiJ9');
    expect(sanitized).not.toContain('sig123');
  });
});
