import type { BotAccess } from './bot-access.js';
import { readBotAvatar } from './bot-avatars.js';
import { domainOf, generatePassword, localpartOf } from './bot-names.js';
import type { BotScope } from './bot-store.js';
import type { BridgeLogger } from './bridges.js';
import type { Download } from './downloads.js';
import type { SlackFile } from './slack-files.js';
import { type XmppAdminApi, XmppApiError } from './xmpp-admin-api.js';

export type NewBot = {
  username: string;
  password?: string;
  scope: BotScope;
  avatar?: SlackFile;
};

export type Creation = { kind: 'created'; jid: string; password: string } | { kind: 'refused'; problem: string };

export type BotAccountsOptions = {
  api: XmppAdminApi;
  access: Pick<BotAccess, 'get' | 'setScope' | 'forget'>;
  domain: string;
  downloadAvatar: (file: SlackFile) => Promise<Download>;
  logger: BridgeLogger;
  generate?: () => string;
};

export class BotAccountError extends Error {}

const PERMISSION_HINT = "slackjaw's XMPP API user isn't allowed to do that. Check ejabberd's api_permissions.";

export const explainApiError = (error: unknown, jid: string): string => {
  if (!(error instanceof XmppApiError)) return "The XMPP server didn't answer. Try again in a moment.";
  switch (error.problem) {
    case 'exists':
      return `${jid} already exists. Pick another username, or add it with \`/slackjaw bots add ${jid}\`.`;
    case 'unknown-user':
      return `${jid} doesn't exist on the XMPP server.`;
    case 'invalid':
      return `The XMPP server refused it: ${error.detail}`;
    case 'refused':
    case 'unknown-command':
      return PERMISSION_HINT;
    default:
      return `The XMPP server failed with HTTP ${error.status}.`;
  }
};

export class BotAccounts {
  constructor(private readonly options: BotAccountsOptions) {}

  async create(bot: NewBot): Promise<Creation> {
    const jid = `${bot.username}@${this.options.domain}`;
    if (this.options.access.get(jid)) {
      return { kind: 'refused', problem: `${jid} is already on the bot list.` };
    }
    const password = bot.password ?? (this.options.generate ?? generatePassword)();
    try {
      await this.options.api.register(bot.username, this.options.domain, password);
    } catch (error) {
      this.options.logger.warn(`Unable to register ${jid}`, error);
      return { kind: 'refused', problem: explainApiError(error, jid) };
    }
    this.options.logger.info(`Registered XMPP bot ${jid}`);
    return { kind: 'created', jid, password };
  }

  async finishCreating(jid: string, bot: NewBot, tell: (text: string) => Promise<void>): Promise<void> {
    const granting = this.options.access.setScope(jid, bot.scope, true);
    if (bot.avatar) {
      try {
        const photo = readBotAvatar(await this.options.downloadAvatar(bot.avatar));
        await this.options.api.setPhoto(localpartOf(jid), domainOf(jid), photo.type, photo.data);
      } catch (error) {
        this.options.logger.warn(`Unable to set the avatar of ${jid}`, error);
        const reason = error instanceof XmppApiError ? explainApiError(error, jid) : (error as Error).message;
        await tell(`I couldn't set the avatar of ${jid}. ${reason}`).catch((tellError) =>
          this.options.logger.warn('Unable to report an avatar failure', tellError),
        );
      }
    }
    await granting.catch((error) => this.options.logger.error(`Unable to give ${jid} access`, error));
  }

  async resetPassword(jid: string): Promise<string> {
    this.requireCreated(jid);
    const password = (this.options.generate ?? generatePassword)();
    try {
      await this.options.api.changePassword(localpartOf(jid), domainOf(jid), password);
    } catch (error) {
      this.options.logger.warn(`Unable to reset the password of ${jid}`, error);
      throw new BotAccountError(explainApiError(error, jid));
    }
    this.options.logger.info(`Reset the password of XMPP bot ${jid}`);
    return password;
  }

  async delete(jid: string): Promise<void> {
    this.requireCreated(jid);
    try {
      await this.options.api.unregister(localpartOf(jid), domainOf(jid));
    } catch (error) {
      this.options.logger.warn(`Unable to delete ${jid}`, error);
      throw new BotAccountError(explainApiError(error, jid));
    }
    this.options.logger.info(`Deleted XMPP bot ${jid}`);
    await this.options.access.forget(jid);
  }

  private requireCreated(jid: string): void {
    if (!this.options.access.get(jid)?.createdBySlackjaw) {
      throw new BotAccountError(`slackjaw didn't create ${jid}, so it can't change that account.`);
    }
  }
}
