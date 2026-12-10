import { deviceKey } from '@/lib/staff-join';
import { isWorkerCode, readWorkerSession, workerAccessCode } from '@/lib/staff-session';

export function laundryEvidenceCredentials(accessCode: string) {
  if (!accessCode.trim()) return null;
  if (!isWorkerCode(accessCode)) return { accessCode };
  const session = readWorkerSession();
  if (!session?.storeRef || workerAccessCode(session.storeRef).toUpperCase() !== accessCode.toUpperCase()) return null;
  return { token: session.token, deviceKey: deviceKey() };
}
