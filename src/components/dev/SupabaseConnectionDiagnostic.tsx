import { useRef, useState } from 'react';
import { Activity, Loader2, Wifi, WifiOff } from 'lucide-react';
import {
  checkSupabaseConnection,
  type SupabaseConnectionDiagnostic as DiagnosticResult,
} from '../../services/supabase';
import { Badge, Button, Card } from '../ui';
import { getConnectionCategoryDisplay, sanitizeDiagnosticMessage } from './diagnosticLabels';

export interface SupabaseConnectionDiagnosticProps {
  runCheck?: () => Promise<DiagnosticResult>;
}

/**
 * Temporary Sprint 3A.1 developer-only diagnostic control for verifying live HTTP
 * connectivity to the configured Supabase Auth API without mutating backend state.
 */
export function SupabaseConnectionDiagnostic({
  runCheck = () => checkSupabaseConnection(),
}: SupabaseConnectionDiagnosticProps) {
  const [isChecking, setIsChecking] = useState(false);
  const [result, setResult] = useState<DiagnosticResult | null>(null);
  const inFlightRef = useRef(false);

  if (!import.meta.env.DEV) {
    return null;
  }

  const handleRunDiagnostic = async () => {
    if (inFlightRef.current) {
      return;
    }

    inFlightRef.current = true;
    setIsChecking(true);

    try {
      const diagnostic = await runCheck();
      setResult(diagnostic);
    } catch {
      setResult({
        ok: false,
        category: 'network_error',
        databaseSchemaAssumed: false,
        configStatus: {
          isConfigured: false,
          hasUrl: false,
          hasAnonKey: false,
          reason: 'missing_env',
          message: 'Diagnostic check failed unexpectedly.',
        },
        message: 'Diagnostic check failed unexpectedly before receiving a response.',
        checkedAt: new Date().toISOString(),
      });
    } finally {
      inFlightRef.current = false;
      setIsChecking(false);
    }
  };

  const categoryDisplay = result ? getConnectionCategoryDisplay(result.category) : null;

  return (
    <Card
      accent="blue"
      className="border-dashed border-[#93c5fd] bg-[#f8fbff] p-4 sm:p-5 space-y-3"
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone="yellow">Temporary Developer Diagnostic</Badge>
            <span className="text-xs font-bold text-[#1e3a8a]">
              Sprint 3A.1 Runtime Connectivity Check
            </span>
          </div>
          <p className="text-xs text-[#4b5563]">
            Performs a read-only HTTP probe to verify live Supabase API reachability. Does not
            create tables, write data, or display credentials.
          </p>
        </div>

        <Button
          variant="blue"
          size="sm"
          onClick={handleRunDiagnostic}
          disabled={isChecking}
          aria-busy={isChecking}
          className="shrink-0"
        >
          {isChecking ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              Checking Connection...
            </>
          ) : (
            <>
              <Activity className="h-4 w-4" aria-hidden="true" />
              Test Supabase Connection
            </>
          )}
        </Button>
      </div>

      {result && categoryDisplay ? (
        <div
          className="rounded-2xl border border-[#dbeafe] bg-white px-4 py-3 space-y-1.5"
          role="status"
          aria-live="polite"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone={categoryDisplay.tone}>
                {result.ok ? (
                  <Wifi className="h-3.5 w-3.5" aria-hidden="true" />
                ) : (
                  <WifiOff className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                {categoryDisplay.label}
              </Badge>
              {typeof result.httpStatus === 'number' ? (
                <span className="text-xs font-mono font-bold text-[#1e1b4b]">
                  HTTP {result.httpStatus}
                </span>
              ) : null}
              {typeof result.anonymousAuthEnabled === 'boolean' ? (
                <Badge tone={result.anonymousAuthEnabled ? 'success' : 'yellow'}>
                  Anonymous Auth: {result.anonymousAuthEnabled ? 'Enabled' : 'Disabled'}
                </Badge>
              ) : null}
            </div>
            <span className="text-[11px] font-medium text-[#4b5563]">
              Checked {new Date(result.checkedAt).toLocaleTimeString()}
            </span>
          </div>

          <p className="text-xs sm:text-sm font-medium text-[#1e1b4b]">
            {sanitizeDiagnosticMessage(result.message)}
          </p>
        </div>
      ) : null}
    </Card>
  );
}
