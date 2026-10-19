// Pure validation helpers used by the advisory review runner.
export function validateInputs(id, sha, planPath) {
  if (!/^FIX-[A-Z]+-\d{3}$/.test(id ?? '')) throw new Error('Invalid requirement ID');
  if (!/^[a-f0-9]{40}$/.test(sha ?? '')) throw new Error('Invalid reviewed SHA');
  if (planPath !== `docs/implementation/${id}-plan.md`)
    throw new Error('Plan path does not match requirement');
  if (
    typeof planPath !== 'string' ||
    !/^docs\/implementation\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_.-]+)*\.md$/.test(planPath) ||
    planPath.split('/').some((p) => p === '..' || p === '.')
  ) {
    throw new Error('Invalid plan path');
  }
}
export function validateReview(review, id, sha) {
  if (!review || typeof review !== 'object' || Array.isArray(review))
    throw new Error('Review is not an object');
  const fields = [
    'requirement_id',
    'phase',
    'reviewed_sha',
    'recommendation',
    'summary',
    'findings',
    'human_decisions',
  ];
  if (Object.keys(review).sort().join('|') !== fields.sort().join('|'))
    throw new Error('Review fields mismatch');
  if (review.requirement_id !== id || review.reviewed_sha !== sha || review.phase !== 1)
    throw new Error('Review ID, SHA or phase mismatch');
  if (
    !['ready_for_human_review', 'changes_requested', 'blocked'].includes(review.recommendation) ||
    typeof review.summary !== 'string' ||
    !review.summary.trim() ||
    !Array.isArray(review.findings) ||
    !Array.isArray(review.human_decisions) ||
    !review.human_decisions.every((x) => typeof x === 'string')
  )
    throw new Error('Invalid review content');
  for (const finding of review.findings) {
    if (
      !finding ||
      typeof finding !== 'object' ||
      Array.isArray(finding) ||
      Object.keys(finding).sort().join('|') !==
        ['severity', 'source', 'issue', 'action'].sort().join('|') ||
      !['critical', 'major', 'minor'].includes(finding.severity) ||
      !['source', 'issue', 'action'].every(
        (k) => typeof finding[k] === 'string' && finding[k].trim(),
      )
    ) {
      throw new Error('Invalid finding');
    }
  }
  return review;
}
