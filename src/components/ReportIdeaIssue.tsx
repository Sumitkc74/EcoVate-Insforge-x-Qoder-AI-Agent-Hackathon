'use client';

import { useState } from 'react';
import { authedFetch, readApiJson } from '@/lib/auth/client-auth';
import {
  REPORT_REASONS,
  reportReasonLabel,
  type ReportReason,
} from '@/lib/diy-idea-reports';

/**
 * Small per-idea "Report issue" action. The three choices are the
 * concrete failure modes worth turning into regression tests:
 * a missing supply, a project that does not fit the packaging, or
 * an unclear step. Details are optional.
 */
export default function ReportIdeaIssue({
  scanId,
  ideaTitle,
  initialReportedReasons = [],
}: {
  scanId: string;
  ideaTitle: string;
  initialReportedReasons?: ReportReason[];
}) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState<ReportReason | null>(null);
  const [details, setDetails] = useState('');
  const [sending, setSending] = useState(false);
  const [savedReasons, setSavedReasons] = useState<ReportReason[]>(initialReportedReasons);
  const [error, setError] = useState<string | null>(null);

  if (!scanId || scanId.startsWith('temp_')) return null;

  const send = async () => {
    if (!reason || sending) return;
    setSending(true);
    setError(null);
    try {
      const response = await authedFetch('/api/diy-idea-report', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scanId, ideaTitle, reason, details }),
      });
      const result = await readApiJson(response);
      if (!response.ok || !result.success) {
        throw new Error(result.error || 'Could not save your report');
      }
      setSavedReasons((current) =>
        current.includes(reason) ? current : [...current, reason],
      );
      setOpen(false);
      setReason(null);
      setDetails('');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="mt-3 border-t border-gray-100 pt-3">
      {savedReasons.length > 0 && !open && (
        <p className="text-xs text-green-700 mb-2">
          Report saved: {savedReasons.map(reportReasonLabel).join(', ')}. Thanks — this helps improve ideas.
        </p>
      )}
      {!open ? (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="text-xs font-medium text-gray-500 underline hover:text-gray-700"
        >
          {savedReasons.length > 0 ? 'Report another issue' : 'Report issue'}
        </button>
      ) : (
        <div className="space-y-3">
          <p className="text-sm font-medium text-gray-900">What is wrong with this idea?</p>
          <div className="space-y-2" role="radiogroup" aria-label="Report reason">
            {REPORT_REASONS.map((option) => (
              <label key={option.value} className="flex items-center gap-2 text-sm text-gray-700">
                <input
                  type="radio"
                  name={`report-reason-${ideaTitle}`}
                  value={option.value}
                  checked={reason === option.value}
                  onChange={() => setReason(option.value)}
                  className="w-4 h-4 accent-green-700"
                />
                {option.label}
              </label>
            ))}
          </div>
          <textarea
            value={details}
            onChange={(e) => setDetails(e.target.value)}
            maxLength={500}
            rows={2}
            placeholder="Anything else? (optional)"
            aria-label="Report details"
            className="w-full rounded-xl border border-gray-300 px-3 py-2 text-sm text-gray-900 placeholder:text-gray-500"
          />
          {error && <p className="text-sm text-red-600">{error}</p>}
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => void send()}
              disabled={!reason || sending}
              className="inline-flex items-center justify-center rounded-xl bg-green-700 px-4 py-2 text-sm font-semibold text-white hover:bg-green-800 transition-colors disabled:opacity-50"
            >
              {sending ? 'Saving report…' : 'Send report'}
            </button>
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                setError(null);
              }}
              disabled={sending}
              className="inline-flex items-center justify-center rounded-xl border border-gray-200 bg-white px-4 py-2 text-sm font-medium text-gray-700 hover:border-gray-300 transition-colors disabled:opacity-50"
            >
              Cancel
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
