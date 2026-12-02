export type AddressCommand = {
  command: string;
  address: string;
};

const COMMAND_NAME = /^\/[^\s/=,]{1,31}$/;
const BARE_JID = /^[^\s@/<>:]+@[^\s@/<>:]+\.[^\s@/<>:]+$/;

export const addressLocalpart = (address: string): string => address.slice(0, address.indexOf('@'));

export const readAddressCommands = (
  value: string | undefined,
  allowedDomains: ReadonlySet<string>,
): AddressCommand[] => {
  const commands = new Map<string, string>();
  for (const entry of (value ?? '').split(',')) {
    if (!entry.trim()) {
      continue;
    }
    const equals = entry.indexOf('=');
    const command = (equals === -1 ? entry : entry.slice(0, equals)).trim().toLowerCase();
    const address = (equals === -1 ? '' : entry.slice(equals + 1)).trim().toLowerCase();
    if (!COMMAND_NAME.test(command) || !BARE_JID.test(address)) {
      throw new Error(`SLACKJAW_ADDRESS_COMMANDS entry "${entry.trim()}" is not /command=name@domain`);
    }
    if (!allowedDomains.has(address.slice(address.indexOf('@') + 1))) {
      throw new Error(`SLACKJAW_ADDRESS_COMMANDS address ${address} is not on an XMPP_DIRECT_MESSAGE_DOMAINS domain`);
    }
    if (command === '/slackjaw') {
      throw new Error('SLACKJAW_ADDRESS_COMMANDS cannot use /slackjaw, which slackjaw uses itself');
    }
    if (commands.has(command)) {
      throw new Error(`SLACKJAW_ADDRESS_COMMANDS sets ${command} twice`);
    }
    commands.set(command, address);
  }
  return [...commands].map(([command, address]) => ({ command, address }));
};
