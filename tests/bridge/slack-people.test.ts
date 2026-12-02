import assert from 'node:assert';
import { describe, it } from 'node:test';
import type { SlackSender } from '../../bridge/puppets.js';
import { listWorkspaceAdmins, SlackPeople } from '../../bridge/slack-people.js';

const DOMAIN = 'user.slack.example.org';

const directory = (people: SlackSender[]) => {
  const calls = { count: 0 };
  return {
    calls,
    list: async () => {
      calls.count++;
      return people;
    },
  };
};

describe('SlackPeople', () => {
  it('finds a Slack person by their puppet localpart', async () => {
    const { list } = directory([
      { userId: 'U1', username: 'alice' },
      { userId: 'U0ABC', username: 'not valid' },
    ]);
    const people = new SlackPeople(list, DOMAIN);
    assert.equal((await people.find('Alice'))?.userId, 'U1');
    assert.equal((await people.find('u0abc'))?.userId, 'U0ABC');
    assert.equal(people.userFor(`alice@${DOMAIN}/slackjaw`), 'U1');
    assert.equal(people.byJid().get(`u0abc@${DOMAIN}`), 'U0ABC');
  });

  it('lists Slack again for an unknown name at most once a minute', async () => {
    let now = 0;
    const { list, calls } = directory([{ userId: 'U1', username: 'alice' }]);
    const people = new SlackPeople(list, DOMAIN, () => now);
    assert.equal(await people.find('nobody'), undefined);
    assert.equal(await people.find('nobody'), undefined);
    await people.find('alice');
    assert.equal(calls.count, 1);
    now = 60_000;
    await people.find('nobody');
    assert.equal(calls.count, 2);
  });

  it('lists Slack again after a profile change', async () => {
    const { list, calls } = directory([{ userId: 'U1', username: 'alice' }]);
    const people = new SlackPeople(list, DOMAIN, () => 0);
    await people.find('nobody');
    people.forget();
    await people.find('nobody');
    assert.equal(calls.count, 2);
  });
});

describe('listWorkspaceAdmins', () => {
  it('lists active people who are workspace admins or owners, across pages', async () => {
    const pages = [
      {
        members: [
          { id: 'U0ADMIN', is_admin: true },
          { id: 'U0MEMBER' },
          { id: 'U0GONE', is_admin: true, deleted: true },
        ],
      },
      {
        members: [
          { id: 'U0OWNER', is_owner: true },
          { id: 'B0BOT', is_admin: true, is_bot: true },
        ],
      },
    ];
    const client = {
      paginate: async function* () {
        yield* pages;
      },
    } as unknown as Parameters<typeof listWorkspaceAdmins>[0];
    assert.deepEqual(await listWorkspaceAdmins(client)(), ['U0ADMIN', 'U0OWNER']);
  });
});
