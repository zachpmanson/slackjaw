import type { App } from '@slack/bolt';
import type { AddressCommand } from '../../bridge/address-commands.js';
import { type AddressCommandContext, answerAddressCommand } from './address-commands.js';

const register = (app: Pick<App, 'command'>, commands: readonly AddressCommand[], context: AddressCommandContext) => {
  for (const target of commands) {
    app.command(target.command, answerAddressCommand(target, context));
  }
};

export default { register };
