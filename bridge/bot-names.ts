import { randomBytes } from 'node:crypto';

export const MAX_USERNAME_LENGTH = 32;
export const MIN_PASSWORD_LENGTH = 12;
export const MAX_PASSWORD_LENGTH = 256;
const GENERATED_PASSWORD_BYTES = 24;

const USERNAME = /^[a-z0-9][a-z0-9._-]*$/;
const BARE_JID = /^([^\s@/<>:"&']+)@([a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+)$/;
const SLACK_MAILTO = /^<mailto:[^|>]+\|([^>]+)>$/;
const CONTROL_CHARACTERS = /\p{Cc}/u;

export type Checked<T> = { ok: true; value: T } | { ok: false; problem: string };

export const checkUsername = (input: string): Checked<string> => {
  const username = input.trim();
  if (!username) {
    return { ok: false, problem: 'Enter a username.' };
  }
  if (username.length > MAX_USERNAME_LENGTH) {
    return { ok: false, problem: `Use at most ${MAX_USERNAME_LENGTH} characters.` };
  }
  if (username !== username.toLowerCase()) {
    return { ok: false, problem: 'Use lowercase letters only.' };
  }
  if (!USERNAME.test(username) || /[._-]$/.test(username) || /[._-]{2}/.test(username)) {
    return {
      ok: false,
      problem:
        'Use lowercase letters, digits, dots, hyphens and underscores, starting and ending with a letter or digit.',
    };
  }
  return { ok: true, value: username };
};

export const checkPassword = (password: string): Checked<string> => {
  if (password.length < MIN_PASSWORD_LENGTH) {
    return { ok: false, problem: `Use at least ${MIN_PASSWORD_LENGTH} characters.` };
  }
  if (password.length > MAX_PASSWORD_LENGTH) {
    return { ok: false, problem: `Use at most ${MAX_PASSWORD_LENGTH} characters.` };
  }
  if (password.trim() !== password || CONTROL_CHARACTERS.test(password)) {
    return { ok: false, problem: 'Leave out spaces at the ends and control characters.' };
  }
  return { ok: true, value: password };
};

export const generatePassword = (): string => randomBytes(GENERATED_PASSWORD_BYTES).toString('base64url');

export const checkBotJid = (input: string, allowedDomains: ReadonlySet<string>): Checked<string> => {
  const trimmed = input.trim();
  const jid = (SLACK_MAILTO.exec(trimmed)?.[1] ?? trimmed).toLowerCase();
  const match = BARE_JID.exec(jid);
  if (!match) {
    return { ok: false, problem: `${jid || 'That'} is not a bare XMPP address such as bot@example.org.` };
  }
  if (!allowedDomains.has(match[2])) {
    return { ok: false, problem: `Bots must be on ${[...allowedDomains].join(' or ')}, not ${match[2]}.` };
  }
  return { ok: true, value: jid };
};

export const isBareJid = (jid: string): boolean => BARE_JID.test(jid);

export const localpartOf = (jid: string): string => jid.slice(0, jid.indexOf('@'));

export const domainOf = (jid: string): string => jid.slice(jid.indexOf('@') + 1);
