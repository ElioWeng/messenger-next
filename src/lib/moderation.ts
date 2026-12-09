// Moderation review — Phase 1A: human review queue only.
// Rules (per task): NEVER auto-ban on report count alone; distinguish
// distinct reporters + reporter credibility; combine content risk,
// account history and report quality; high-risk may be temporarily hidden
// pending manual review; every decision is written to audit_logs.
// No automatic content-moderation system is claimed or implemented.
export type RiskLevel = 'low' | 'medium' | 'high';

export interface ReportInput {
  reason: string; // spam|harassment|violence|pornography|fraud|illegal|other
  reporterCredibility: number; // 0..1, derived from reporter history (age, prior upheld reports)
  targetPriorReports: number; // distinct reporters who reported this target before
  distinctReporters: number; // distinct reporters in the current cluster
  targetAccountAgeDays: number;
  targetPriorViolations: number; // upheld violations on the target account
  descriptionLength: number; // report description quality proxy
}

const REASON_RISK: Record<string, number> = {
  spam: 20,
  harassment: 50,
  violence: 85,
  pornography: 70,
  fraud: 75,
  illegal: 90,
  other: 25,
};

/** Score 0..100. Pure function — covered by Vitest. */
export function scoreReport(r: ReportInput): { score: number; level: RiskLevel } {
  let score = REASON_RISK[r.reason] ?? 25;
  // Distinct reporters matter; a pile-on by one reporter does not.
  score += Math.min(20, Math.max(0, r.distinctReporters - 1) * 7);
  // Reporter credibility weights the signal up or down.
  score = score * (0.6 + 0.4 * Math.min(1, Math.max(0, r.reporterCredibility)));
  // Account history: prior upheld violations raise risk.
  score += Math.min(20, r.targetPriorViolations * 10);
  // Brand-new accounts reported for serious reasons are riskier.
  if (r.targetAccountAgeDays < 7 && (r.reason === 'fraud' || r.reason === 'illegal' || r.reason === 'violence'))
    score += 10;
  // A substantive description adds a little weight (quality signal).
  if (r.descriptionLength >= 20) score += 5;
  score = Math.max(0, Math.min(100, Math.round(score)));
  const level: RiskLevel = score >= 70 ? 'high' : score >= 40 ? 'medium' : 'low';
  return { score, level };
}

export type ReviewAction = 'dismiss' | 'hide_temporarily' | 'approve_manual_review';

/** Recommended action from the score. 'hide_temporarily' is a hold for human
 *  review, NOT a ban. A ban is a separate admin decision, never automatic. */
export function recommendAction(score: number): ReviewAction {
  if (score >= 70) return 'hide_temporarily';
  if (score >= 40) return 'approve_manual_review';
  return 'dismiss';
}
