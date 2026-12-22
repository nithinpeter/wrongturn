/** What an error says, or its name when it says nothing. */
export function messageOf(error: unknown): string {
  if (error instanceof Error) return (error.message || error.name).slice(0, 500);
  return String(error).slice(0, 500) || 'Unknown error';
}
