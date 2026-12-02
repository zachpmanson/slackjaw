import type { Fetcher } from './downloads.js';

export type XmppAdminApiConfig = {
  url: string;
  user: string;
  password: string;
};

export type XmppApiProblem = 'exists' | 'unknown-user' | 'refused' | 'unknown-command' | 'invalid' | 'failed';

export class XmppApiError extends Error {
  constructor(
    readonly command: string,
    readonly problem: XmppApiProblem,
    readonly status: number,
    readonly detail: string,
  ) {
    super(`XMPP admin API ${command} failed with HTTP ${status} (${problem}): ${detail}`);
  }
}

export type XmppAdminApi = {
  register: (user: string, host: string, password: string) => Promise<void>;
  unregister: (user: string, host: string) => Promise<void>;
  changePassword: (user: string, host: string, password: string) => Promise<void>;
  setPhoto: (user: string, host: string, type: string, data: Buffer) => Promise<void>;
};

const REQUEST_TIMEOUT_MS = 2_500;
const PHOTO_TIMEOUT_MS = 15_000;
const ALREADY_REGISTERED = 10090;

const readDetail = (text: string): { code?: number; message: string } => {
  try {
    const parsed = JSON.parse(text) as unknown;
    if (typeof parsed === 'string') return { message: parsed };
    if (typeof parsed === 'object' && parsed !== null) {
      const { code, message } = parsed as { code?: unknown; message?: unknown };
      return { code: typeof code === 'number' ? code : undefined, message: String(message ?? text) };
    }
  } catch {}
  return { message: text.slice(0, 200) };
};

export const classifyApiFailure = (status: number, code: number | undefined, message: string): XmppApiProblem => {
  if (status === 409 || code === ALREADY_REGISTERED) return 'exists';
  if (status === 404 || message === 'unknown_user') return 'unknown-user';
  if (status === 401 || status === 403) return 'refused';
  if (message === 'unknown_command') return 'unknown-command';
  if (/malformed|unacceptable|invalid|not allowed/i.test(message)) return 'invalid';
  return 'failed';
};

export const createXmppAdminApi = (
  { url, user, password }: XmppAdminApiConfig,
  fetcher: Fetcher = fetch,
  timeoutMs = REQUEST_TIMEOUT_MS,
): XmppAdminApi => {
  const base = url.replace(/\/+$/, '');
  const authorization = `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`;
  const call = async (command: string, body: Record<string, string>, limitMs = timeoutMs): Promise<void> => {
    const response = await fetcher(`${base}/${command}`, {
      method: 'POST',
      headers: { Authorization: authorization, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(limitMs),
    });
    const text = await response.text();
    if (response.ok) return;
    const { code, message } = readDetail(text);
    throw new XmppApiError(command, classifyApiFailure(response.status, code, message), response.status, message);
  };
  return {
    register: (user, host, password) => call('register', { user, host, password }),
    unregister: (user, host) => call('unregister', { user, host }),
    changePassword: (user, host, newpass) => call('change_password', { user, host, newpass }),
    setPhoto: async (user, host, type, data) => {
      await call('set_vcard2', { user, host, name: 'PHOTO', subname: 'TYPE', content: type }, PHOTO_TIMEOUT_MS);
      await call(
        'set_vcard2',
        { user, host, name: 'PHOTO', subname: 'BINVAL', content: data.toString('base64') },
        PHOTO_TIMEOUT_MS,
      );
    },
  };
};
