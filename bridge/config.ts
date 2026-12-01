import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { type AddressCommand, readAddressCommands } from './address-commands.js';
import type { CatchUpLimits } from './catch-up.js';
import type { UploadServiceLocation } from './http-upload.js';
import type { JoinPartConfig } from './join-part.js';
import type { AvatarLinks } from './occupants.js';
import { isTimeZone } from './slack-dates.js';
import { DEFAULT_MESSAGE_LENGTH, MIN_MESSAGE_LENGTH, SLACK_TEXT_LIMIT } from './split-message.js';
import { readXmppFormat, type XmppFormat } from './xmpp-format.js';

export type XmppConfig = {
  service: string;
  domain: string;
  password: string;
  nick: string;
  mucService: string;
  roomOwners: string[];
};

export type LegacyBridge = {
  channel: string;
  room: string;
};

export type DirectMessageConfig = {
  allowedDomains: ReadonlySet<string>;
  stateFile: string;
};

export type FileConfig = {
  maxBytes: number;
  upload: UploadServiceLocation;
  urlHosts: ReadonlySet<string>;
};

export type BridgeConfig = {
  xmpp: XmppConfig;
  files: FileConfig;
  stateFile: string;
  messageIdsFile: string;
  directMessages: DirectMessageConfig;
  positionsFile: string;
  catchUp: CatchUpLimits;
  avatarLinks?: AvatarLinks;
  legacyBridge?: LegacyBridge;
  mentions: MentionConfig;
  addressCommands: AddressCommand[];
  xmppFormat: XmppFormat;
  messageLength: number;
  joinPart?: JoinPartConfig;
};

export type MentionConfig = {
  timeZone: string;
  plainBroadcastChannels: ReadonlySet<string>;
};

type Env = Record<string, string | undefined>;

const requireEnv = (env: Env, name: string): string => {
  const value = env[name];
  if (!value) {
    throw new Error(`Missing environment variable ${name}`);
  }
  return value;
};

const readComponentPassword = (env: Env): string => {
  const passwordFile =
    env.XMPP_COMPONENT_PASSWORD_FILE ||
    (env.CREDENTIALS_DIRECTORY && join(env.CREDENTIALS_DIRECTORY, 'component-password'));
  if (passwordFile) {
    return readFileSync(passwordFile, 'utf8').trim();
  }
  return requireEnv(env, 'XMPP_COMPONENT_PASSWORD');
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

const readAvatarLinks = (env: Env): AvatarLinks | undefined => {
  const urlBase = env.XMPP_AVATAR_URL_BASE?.trim().replace(/\/+$/, '');
  const domains = readList(env.XMPP_AVATAR_DOMAINS);
  if (!urlBase || domains.length === 0) {
    return undefined;
  }
  return { urlBase, domains: new Set(domains) };
};

const readCount = (env: Env, name: string, fallback: number): number => {
  const value = env[name]?.trim();
  if (!value) {
    return fallback;
  }
  const count = Number(value);
  if (!Number.isFinite(count) || count < 0) {
    throw new Error(`${name} must be a number of 0 or more`);
  }
  return count;
};

const readCatchUp = (env: Env): CatchUpLimits => ({
  maxAgeMs: readCount(env, 'SLACKJAW_CATCH_UP_HOURS', 24) * 3_600_000,
  maxMessages: Math.floor(readCount(env, 'SLACKJAW_CATCH_UP_MESSAGES', 100)),
});

const SWITCH_SPELLINGS: Record<string, boolean> = {
  '': false,
  '0': false,
  false: false,
  no: false,
  off: false,
  '1': true,
  true: true,
  yes: true,
  on: true,
};

const readSwitch = (env: Env, name: string): boolean => {
  const value = env[name]?.trim().toLowerCase() ?? '';
  const on = SWITCH_SPELLINGS[value];
  if (on === undefined) {
    throw new Error(`${name} must be on or off, not ${env[name]}`);
  }
  return on;
};

const DEFAULT_JOIN_PART_DELAY_SECONDS = 30;

const readJoinPart = (env: Env): JoinPartConfig | undefined =>
  readSwitch(env, 'SLACKJAW_SHOW_JOIN_PART')
    ? { delayMs: readCount(env, 'SLACKJAW_JOIN_PART_DELAY', DEFAULT_JOIN_PART_DELAY_SECONDS) * 1000 }
    : undefined;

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

const readMentionConfig = (env: Env): MentionConfig => {
  const timeZone = env.SLACKJAW_TIME_ZONE?.trim() || 'UTC';
  if (!isTimeZone(timeZone)) {
    throw new Error(`SLACKJAW_TIME_ZONE ${timeZone} is not a time zone`);
  }
  const channels = readList(env.SLACK_NO_BROADCAST_CHANNELS).map((channel) => channel.toUpperCase());
  return { timeZone, plainBroadcastChannels: new Set(channels) };
};

const DEFAULT_MAX_FILE_MB = 25;

const readMaxFileBytes = (env: Env): number => {
  const value = env.SLACKJAW_MAX_FILE_MB?.trim();
  if (!value) {
    return DEFAULT_MAX_FILE_MB * 1024 * 1024;
  }
  const megabytes = Number(value);
  if (!Number.isFinite(megabytes) || megabytes <= 0) {
    throw new Error(`SLACKJAW_MAX_FILE_MB must be a positive number of megabytes, not ${value}`);
  }
  return Math.floor(megabytes * 1024 * 1024);
};

const readMessageLength = (env: Env): number => {
  const value = env.SLACKJAW_MESSAGE_LENGTH?.trim();
  if (!value) {
    return DEFAULT_MESSAGE_LENGTH;
  }
  const length = Number(value);
  if (!Number.isInteger(length) || length < MIN_MESSAGE_LENGTH || length > SLACK_TEXT_LIMIT) {
    throw new Error(
      `SLACKJAW_MESSAGE_LENGTH must be a whole number from ${MIN_MESSAGE_LENGTH} to ${SLACK_TEXT_LIMIT}, not ${value}`,
    );
  }
  return length;
};

const readFileConfig = (env: Env, componentDomain: string): FileConfig => {
  const service = env.XMPP_UPLOAD_SERVICE?.trim().toLowerCase();
  return {
    maxBytes: readMaxFileBytes(env),
    upload: service ? { service } : { discoverOn: componentDomain.slice(componentDomain.indexOf('.') + 1) },
    urlHosts: new Set(readList(env.XMPP_FILE_URL_HOSTS)),
  };
};

const readDirectMessageConfig = (env: Env): DirectMessageConfig => {
  const configured = env.XMPP_DIRECT_MESSAGE_DOMAINS;
  const domains =
    configured === undefined
      ? readList(env.XMPP_ROOM_OWNERS)
          .filter((owner) => owner.includes('@'))
          .map((owner) => owner.slice(owner.indexOf('@') + 1))
      : readList(configured);
  return { allowedDomains: new Set(domains), stateFile: join(dirname(readStateFile(env)), 'direct-messages.json') };
};

export const readBridgeConfig = (env: Env = process.env): BridgeConfig => {
  const domain = requireEnv(env, 'XMPP_COMPONENT_DOMAIN').toLowerCase();
  const directMessages = readDirectMessageConfig(env);
  return {
    xmpp: {
      service: env.XMPP_COMPONENT_SERVICE || 'xmpp://127.0.0.1:5347',
      domain,
      password: readComponentPassword(env),
      nick: env.XMPP_NICK || 'slack',
      mucService: requireEnv(env, 'XMPP_MUC_SERVICE').toLowerCase(),
      roomOwners: readList(env.XMPP_ROOM_OWNERS),
    },
    files: readFileConfig(env, domain),
    stateFile: readStateFile(env),
    directMessages,
    messageIdsFile: join(dirname(readStateFile(env)), 'message-ids.json'),
    positionsFile: join(dirname(readStateFile(env)), 'catch-up.json'),
    catchUp: readCatchUp(env),
    avatarLinks: readAvatarLinks(env),
    legacyBridge: readLegacyBridge(env),
    mentions: readMentionConfig(env),
    addressCommands: readAddressCommands(env.SLACKJAW_ADDRESS_COMMANDS, directMessages.allowedDomains),
    xmppFormat: readXmppFormat(env.SLACKJAW_XMPP_FORMAT),
    messageLength: readMessageLength(env),
    joinPart: readJoinPart(env),
  };
};
