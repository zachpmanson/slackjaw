import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export type XmppConfig = {
  service: string;
  domain: string;
  username: string;
  password: string;
  nick: string;
  mucService: string;
  roomOwners: string[];
};

export type LegacyBridge = {
  channel: string;
  room: string;
};

export type BridgeConfig = {
  xmpp: XmppConfig;
  stateFile: string;
  legacyBridge?: LegacyBridge;
};

type Env = Record<string, string | undefined>;

const requireEnv = (env: Env, name: string): string => {
  const value = env[name];
  if (!value) {
    throw new Error(`Missing environment variable ${name}`);
  }
  return value;
};

const readXmppPassword = (env: Env): string => {
  const passwordFile = env.XMPP_PASSWORD_FILE;
  if (passwordFile) {
    return readFileSync(passwordFile, 'utf8').trim();
  }
  return requireEnv(env, 'XMPP_PASSWORD');
};

const readList = (value: string | undefined): string[] =>
  (value ?? '')
    .split(',')
    .map((item) => item.trim().toLowerCase())
    .filter((item) => item.length > 0);

const readStateFile = (env: Env): string => {
  if (env.SLACKJAW_STATE_FILE) {
    return env.SLACKJAW_STATE_FILE;
  }
  const stateDirectory = env.STATE_DIRECTORY?.split(':')[0];
  return join(stateDirectory || '.', 'bridges.json');
};

const readLegacyBridge = (env: Env): LegacyBridge | undefined => {
  const channel = env.SLACK_BRIDGE_CHANNEL;
  const room = env.XMPP_ROOM?.toLowerCase();
  if (!channel && !room) {
    return undefined;
  }
  if (!channel || !room) {
    throw new Error('Set both SLACK_BRIDGE_CHANNEL and XMPP_ROOM, or neither');
  }
  return { channel, room };
};

export const readBridgeConfig = (env: Env = process.env): BridgeConfig => {
  const domain = requireEnv(env, 'XMPP_DOMAIN');
  return {
    xmpp: {
      service: requireEnv(env, 'XMPP_SERVICE'),
      domain,
      username: requireEnv(env, 'XMPP_USERNAME'),
      password: readXmppPassword(env),
      nick: env.XMPP_NICK || 'slack',
      mucService: (env.XMPP_MUC_SERVICE || `muc.${domain}`).toLowerCase(),
      roomOwners: readList(env.XMPP_ROOM_OWNERS),
    },
    stateFile: readStateFile(env),
    legacyBridge: readLegacyBridge(env),
  };
};
