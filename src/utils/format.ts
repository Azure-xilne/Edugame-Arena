export function formatScore(points: number): string {
  return new Intl.NumberFormat('en-US').format(Math.max(0, Math.round(points)));
}

export function formatSeconds(seconds: number): string {
  const clamped = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return mins > 0 ? `${mins}:${secs.toString().padStart(2, '0')}` : `${secs}s`;
}

export function formatAccuracy(correct: number, total: number): string {
  if (total <= 0) return '0%';
  return `${Math.round((correct / total) * 100)}%`;
}

export function formatShortDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return 'Unknown date';
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

export function formatGradeLevelLabel(grade: 'elementary' | 'junior_high' | 'senior_high'): string {
  switch (grade) {
    case 'elementary':
      return 'Elementary';
    case 'junior_high':
      return 'Junior High';
    case 'senior_high':
      return 'Senior High';
  }
}
