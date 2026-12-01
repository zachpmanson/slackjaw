import { readFileSync } from 'node:fs';

export type BridgeConfig = {
  slackChannel: string;
  xmpp: {
    service: string;
    domain: string;
    username: string;
    password: string;
    room: string;
    nick: string;
  };
};

const readXmppPassword = (): string => {
  const passwordFile = process.env.XMPP_PASSWORD_FILE;
  if (passwordFile) {
    return readFileSync(passwordFile, 'utf8').trim();
  }
  return requireEnv('XMPP_PASSWORD');
};

const requireEnv = (name: string): string => {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing environment variable ${name}`);
  }
  return value;
};

export const readBridgeConfig = (): BridgeConfig => ({
  slackChannel: requireEnv('SLACK_BRIDGE_CHANNEL'),
  xmpp: {
    service: requireEnv('XMPP_SERVICE'),
    domain: requireEnv('XMPP_DOMAIN'),
    username: requireEnv('XMPP_USERNAME'),
    password: readXmppPassword(),
    room: requireEnv('XMPP_ROOM').toLowerCase(),
    nick: process.env.XMPP_NICK || 'slack',
  },
});
