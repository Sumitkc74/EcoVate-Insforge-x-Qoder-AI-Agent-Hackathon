/**
 * Per-idea issue reports.
 *
 * A report is stored on the idea inside the scan's diy_ideas
 * JSONB, so no new table or migration is needed and the weekly
 * database backup (which includes scans) carries the concrete
 * examples with the packaging context on the same row. When ideas
 * are refreshed, reported ideas are preserved as hidden
 * reported_example snapshots instead of being shown again or lost.
 * Deleting the scan or guest account deletes its reports with it.
 */

import type { DIYIdea } from './data/supabase';

export const REPORT_REASONS = [
  { value: 'missing_supply', label: 'Missing supply' },
  { value: 'doesnt_fit_packaging', label: "Doesn't fit my packaging" },
  { value: 'unclear_step', label: 'Unclear step' },
] as const;

export type ReportReason = (typeof REPORT_REASONS)[number]['value'];

export type IdeaIssueReport = NonNullable<DIYIdea['issue_reports']>[number];

export function isReportReason(value: unknown): value is ReportReason {
  return REPORT_REASONS.some((reason) => reason.value === value);
}

export function reportReasonLabel(reason: ReportReason): string {
  return REPORT_REASONS.find((item) => item.value === reason)?.label || reason;
}

export function cleanReportDetails(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 500);
}

function cleanReports(value: unknown): IdeaIssueReport[] {
  if (!Array.isArray(value)) return [];
  const byReason = new Map<ReportReason, IdeaIssueReport>();
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const report = item as Partial<IdeaIssueReport>;
    if (!isReportReason(report.reason)) continue;
    const details = cleanReportDetails(report.details);
    byReason.set(report.reason, {
      reason: report.reason,
      ...(details ? { details } : {}),
      reported_at:
        typeof report.reported_at === 'string' && report.reported_at
          ? report.reported_at
          : new Date(0).toISOString(),
    });
  }
  return [...byReason.values()];
}

export function visibleStoredIdeas(ideas: readonly DIYIdea[]): DIYIdea[] {
  return ideas.filter((idea) => idea && typeof idea.title === 'string' && !idea.reported_example && !idea.chosen_snapshot);
}

export function applyIdeaReport(
  ideas: readonly DIYIdea[],
  ideaTitle: string,
  reason: ReportReason,
  details: string,
  reportedAt: string,
): { ideas: DIYIdea[]; found: boolean } {
  let found = false;
  const cleanDetails = cleanReportDetails(details);
  const next = ideas.map((idea) => {
    if (found || idea.reported_example || idea.chosen_snapshot || idea.title !== ideaTitle) return idea;
    found = true;
    const reports = cleanReports(idea.issue_reports).filter((report) => report.reason !== reason);
    reports.push({
      reason,
      ...(cleanDetails ? { details: cleanDetails } : {}),
      reported_at: reportedAt,
    });
    return { ...idea, issue_reports: reports };
  });
  return { ideas: next, found };
}

const MAX_REPORTED_EXAMPLES = 20;

export function preserveReportedExamples(
  oldIdeas: readonly DIYIdea[],
): DIYIdea[] {
  const preserved: DIYIdea[] = [];
  const seen = new Set<string>();
  for (const idea of oldIdeas) {
    const reports = cleanReports(idea.issue_reports);
    if (reports.length === 0) continue;
    const snapshot: DIYIdea = {
      ...idea,
      issue_reports: reports,
      reported_example: true,
    };
    const key = JSON.stringify([
      snapshot.title,
      snapshot.materials_needed,
      snapshot.tools_needed,
      snapshot.steps,
      reports,
    ]);
    if (seen.has(key)) continue;
    seen.add(key);
    preserved.push(snapshot);
    if (preserved.length >= MAX_REPORTED_EXAMPLES) break;
  }
  return preserved;
}

// Chosen ideas preserved across a refresh: if the user picked a
// project (diy_selected) and then refreshed ideas, the chosen idea
// stays as a hidden snapshot so its project page still opens.
// Skipped when the new set already has that title.
export function preserveChosenSnapshots(
  oldIdeas: readonly DIYIdea[],
  chosenTitles: readonly string[],
  newTitles: readonly string[] = [],
): DIYIdea[] {
  const chosen = new Set(chosenTitles);
  const fresh = new Set(newTitles);
  const preserved: DIYIdea[] = [];
  const seen = new Set<string>();
  for (const idea of oldIdeas) {
    if (!idea || typeof idea.title !== 'string') continue;
    if (!chosen.has(idea.title) || fresh.has(idea.title) || seen.has(idea.title)) continue;
    seen.add(idea.title);
    preserved.push({ ...idea, chosen_snapshot: true, reported_example: undefined });
  }
  return preserved;
}

export function chosenSnapshots(ideas: readonly DIYIdea[]): DIYIdea[] {
  return ideas.filter((idea) => idea && typeof idea.title === 'string' && idea.chosen_snapshot);
}
