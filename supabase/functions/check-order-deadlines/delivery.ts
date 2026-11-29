export function classifyReminderDelivery(
  subscriptions: readonly { id: string }[],
  results: readonly PromiseSettledResult<unknown>[],
): { sent: string[]; expired: string[]; pending: number } {
  const sent: string[] = [];
  const expired: string[] = [];
  let pending = 0;
  results.forEach((result, index) => {
    const id = subscriptions[index].id;
    if (result.status === 'fulfilled') {
      sent.push(id);
      return;
    }
    const code = result.reason?.statusCode ?? result.reason?.status;
    if (code === 404 || code === 410) expired.push(id);
    else pending++;
  });
  return { sent, expired, pending };
}

export function reminderIsComplete(previouslyAccepted: number, result: { sent: string[]; pending: number }): boolean {
  return result.pending === 0 && previouslyAccepted + result.sent.length > 0;
}
