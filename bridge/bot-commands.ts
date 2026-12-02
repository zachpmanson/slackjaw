export type BotsCommand =
  | { kind: 'list' }
  | { kind: 'create' }
  | { kind: 'add'; jid: string; here: boolean }
  | { kind: 'remove'; jid: string }
  | { kind: 'help'; problem?: string };

export const SLACKJAW_COMMAND = '/slackjaw';

export const botsUsage = [
  '`/slackjaw bots` or `/slackjaw bots list`: list the XMPP bots and manage them',
  '`/slackjaw bots create`: create a bot account',
  '`/slackjaw bots add <address>`: give an existing account access to every bridged channel',
  '`/slackjaw bots add <address> here`: give it access to this channel only',
  '`/slackjaw bots remove <address>`: take its access away',
].join('\n');

export const parseBotsCommand = (text: string): BotsCommand => {
  const [topic, action, ...rest] = text.trim().split(/\s+/).filter(Boolean);
  if (topic?.toLowerCase() !== 'bots') return { kind: 'help' };
  switch (action?.toLowerCase()) {
    case undefined:
    case 'list':
      return rest.length === 0 ? { kind: 'list' } : { kind: 'help', problem: 'list takes no arguments.' };
    case 'create':
      return rest.length === 0 ? { kind: 'create' } : { kind: 'help', problem: 'create takes no arguments.' };
    case 'add': {
      const [jid, where, ...extra] = rest;
      const here = where?.toLowerCase() === 'here';
      if (!jid || (where && !here) || extra.length > 0) {
        return { kind: 'help', problem: 'Use `/slackjaw bots add <address>` or `/slackjaw bots add <address> here`.' };
      }
      return { kind: 'add', jid, here };
    }
    case 'remove': {
      const [jid, ...extra] = rest;
      if (!jid || extra.length > 0) return { kind: 'help', problem: 'Use `/slackjaw bots remove <address>`.' };
      return { kind: 'remove', jid };
    }
    default:
      return { kind: 'help', problem: `I don't know \`bots ${action}\`.` };
  }
};

export type SlackAdminLookup = (userId: string) => Promise<{ isAdmin?: boolean; isOwner?: boolean } | undefined>;

export const mayManageBots = async (
  userId: string,
  admins: ReadonlySet<string>,
  lookup: SlackAdminLookup,
): Promise<boolean> => {
  if (admins.has(userId)) return true;
  const user = await lookup(userId);
  return user?.isAdmin === true || user?.isOwner === true;
};
