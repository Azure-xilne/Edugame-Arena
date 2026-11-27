import type { BadgeTone } from '../ui';
import type { ConnectionCheckCategory } from '../../services/supabase';

export interface DiagnosticCategoryDisplay {
  label: string;
  tone: BadgeTone;
}

const CATEGORY_DISPLAY_MAP: Record<ConnectionCheckCategory, DiagnosticCategoryDisplay> = {
  connected: { label: 'Connected', tone: 'success' },
  configuration_error: { label: 'Configuration error', tone: 'yellow' },
  initialization_error: { label: 'Initialization error', tone: 'coral' },
  network_error: { label: 'Network error', tone: 'coral' },
  api_error: { label: 'API error', tone: 'coral' },
};

export function getConnectionCategoryDisplay(
  category: ConnectionCheckCategory,
): DiagnosticCategoryDisplay {
  return CATEGORY_DISPLAY_MAP[category];
}

/**
 * Defense-in-depth sanitizer ensuring diagnostic text shown in UI never leaks
 * URLs, publishable/secret keys, Authorization headers, or JWT session tokens.
 */
export function sanitizeDiagnosticMessage(rawMessage: string): string {
  return rawMessage
    .replace(/https?:\/\/[^\s/$.?#].[^\s]*/gi, '[redacted-url]')
    .replace(/sb_(publishable|secret)_[a-zA-Z0-9_-]+/g, '[redacted-key]')
    .replace(/eyJ[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+/g, '[redacted-token]')
    .replace(/bearer\s+[a-zA-Z0-9._-]+/gi, 'Bearer [redacted-token]')
    .replace(/(authorization|apikey)\s*:\s*[^\s,;]+/gi, '$1: [redacted]');
}
