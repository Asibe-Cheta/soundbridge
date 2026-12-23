/**
 * Short date label for event lists. Past events show their date ("29 Sep 2026"),
 * never a negative count such as "-84 days".
 */
export function formatEventDateLabel(dateString: string, now = new Date()): string {
  const date = new Date(dateString);
  // Whole calendar days, not 24-hour blocks: an event later today is "Today", not "Tomorrow".
  const midnight = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diffDays = Math.round((midnight(date) - midnight(now)) / (1000 * 60 * 60 * 24));

  if (diffDays < 0) {
    return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  }
  if (diffDays === 0) return 'Today';
  if (diffDays === 1) return 'Tomorrow';
  if (diffDays < 7) return `${diffDays} days`;
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}
