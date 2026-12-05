// Session cookies for the retailer console.
import { createHmac, randomBytes } from 'crypto';

const SECRET = process.env.SESSION_SECRET ?? 'dev-secret';

export function issue(userId: string): string {
  const id = randomBytes(8).toString('hex');
  const sig = createHmac('sha256', SECRET).update(`${userId}.${id}`).digest('hex');
  return `${userId}.${id}.${sig}`;
}

export function verify(token: string): string | null {
  const [userId, id, sig] = token.split('.');
  const want = createHmac('sha256', SECRET).update(`${userId}.${id}`).digest('hex');
  return sig === want ? userId : null;
}

export function cookie(token: string): string {
  return `session=${token}; Path=/; Max-Age=2592000`;
}
