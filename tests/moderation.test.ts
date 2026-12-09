import { describe, it, expect } from 'vitest';
import { scoreReport, recommendAction } from '../src/lib/moderation';

describe('举报评分（综合判断，绝不只看数量）', () => {
  it('单人举报低风险 spam 建议驳回', () => {
    const { score, level } = scoreReport({
      reason: 'spam',
      reporterCredibility: 0.5,
      targetPriorReports: 0,
      distinctReporters: 1,
      targetAccountAgeDays: 365,
      targetPriorViolations: 0,
      descriptionLength: 0,
    });
    expect(level).toBe('low');
    expect(recommendAction(score)).toBe('dismiss');
  });
  it('多人 distinct 举报 + 高可信度提高分数，但仍需人工判断', () => {
    const single = scoreReport({
      reason: 'harassment',
      reporterCredibility: 0.5,
      targetPriorReports: 0,
      distinctReporters: 1,
      targetAccountAgeDays: 365,
      targetPriorViolations: 0,
      descriptionLength: 0,
    });
    const multi = scoreReport({
      reason: 'harassment',
      reporterCredibility: 0.9,
      targetPriorReports: 0,
      distinctReporters: 5,
      targetAccountAgeDays: 365,
      targetPriorViolations: 0,
      descriptionLength: 80,
    });
    expect(multi.score).toBeGreaterThan(single.score);
  });
  it('同一举报者重复举报不叠加 distinct 加分', () => {
    const a = scoreReport({
      reason: 'fraud',
      reporterCredibility: 0.5,
      targetPriorReports: 0,
      distinctReporters: 1,
      targetAccountAgeDays: 30,
      targetPriorViolations: 0,
      descriptionLength: 0,
    });
    const b = scoreReport({
      reason: 'fraud',
      reporterCredibility: 0.5,
      targetPriorReports: 5, // 同一目标被同一人多次举报（distinct 仍为 1）
      distinctReporters: 1,
      targetAccountAgeDays: 30,
      targetPriorViolations: 0,
      descriptionLength: 0,
    });
    expect(a.score).toBe(b.score);
  });
  it('高风险（violence/新号/多次违规）建议临时隐藏待人工复核', () => {
    const { score, level } = scoreReport({
      reason: 'violence',
      reporterCredibility: 0.8,
      targetPriorReports: 0,
      distinctReporters: 2,
      targetAccountAgeDays: 2,
      targetPriorViolations: 2,
      descriptionLength: 100,
    });
    expect(level).toBe('high');
    expect(recommendAction(score)).toBe('hide_temporarily');
  });
  it('中风险建议人工审核通过流程（非自动封禁）', () => {
    const { score } = scoreReport({
      reason: 'harassment',
      reporterCredibility: 0.7,
      targetPriorReports: 0,
      distinctReporters: 2,
      targetAccountAgeDays: 100,
      targetPriorViolations: 1,
      descriptionLength: 50,
    });
    expect(score).toBeGreaterThanOrEqual(40);
    expect(score).toBeLessThan(70);
    expect(recommendAction(score)).toBe('approve_manual_review');
  });
  it('分数恒在 0–100 内', () => {
    const { score } = scoreReport({
      reason: 'illegal',
      reporterCredibility: 1,
      targetPriorReports: 0,
      distinctReporters: 10,
      targetAccountAgeDays: 1,
      targetPriorViolations: 5,
      descriptionLength: 500,
    });
    expect(score).toBeGreaterThanOrEqual(0);
    expect(score).toBeLessThanOrEqual(100);
  });
});
