import assert from 'node:assert';
import { describe, it } from 'node:test';
import { createXmppAdminApi, XmppApiError } from '../../bridge/xmpp-admin-api.js';

type Request = { url: string; method?: string; headers: Record<string, string>; body: Record<string, string> };

const fakeServer = (status = 200, reply: unknown = 0) => {
  const requests: Request[] = [];
  const fetcher = async (url: string | URL | globalThis.Request, init?: RequestInit) => {
    requests.push({
      url: String(url),
      method: init?.method,
      headers: init?.headers as Record<string, string>,
      body: JSON.parse(String(init?.body)),
    });
    return new Response(JSON.stringify(reply), { status });
  };
  return { requests, fetcher: fetcher as typeof fetch };
};

const CONFIG = { url: 'http://127.0.0.1:5280/api/', user: 'slackjaw-api@chat.example.org', password: 's3cret' };

describe('createXmppAdminApi', () => {
  it('posts register as JSON with basic auth', async () => {
    const { requests, fetcher } = fakeServer(200, 'User pingbot@chat.example.org successfully registered');
    await createXmppAdminApi(CONFIG, fetcher).register('pingbot', 'chat.example.org', 'hunter2hunter2');
    assert.deepEqual(requests, [
      {
        url: 'http://127.0.0.1:5280/api/register',
        method: 'POST',
        headers: {
          Authorization: `Basic ${Buffer.from('slackjaw-api@chat.example.org:s3cret').toString('base64')}`,
          'Content-Type': 'application/json',
        },
        body: { user: 'pingbot', host: 'chat.example.org', password: 'hunter2hunter2' },
      },
    ]);
  });

  it('forms unregister and change_password', async () => {
    const { requests, fetcher } = fakeServer();
    const api = createXmppAdminApi(CONFIG, fetcher);
    await api.unregister('pingbot', 'chat.example.org');
    await api.changePassword('pingbot', 'chat.example.org', 'newpassword123');
    assert.deepEqual(
      requests.map(({ url, body }) => ({ url, body })),
      [
        { url: 'http://127.0.0.1:5280/api/unregister', body: { user: 'pingbot', host: 'chat.example.org' } },
        {
          url: 'http://127.0.0.1:5280/api/change_password',
          body: { user: 'pingbot', host: 'chat.example.org', newpass: 'newpassword123' },
        },
      ],
    );
  });

  it('sets the vCard photo type and base64 data with set_vcard2', async () => {
    const { requests, fetcher } = fakeServer();
    await createXmppAdminApi(CONFIG, fetcher).setPhoto('pingbot', 'chat.example.org', 'image/png', Buffer.from('png!'));
    assert.deepEqual(
      requests.map(({ url, body }) => ({ url, body })),
      [
        {
          url: 'http://127.0.0.1:5280/api/set_vcard2',
          body: { user: 'pingbot', host: 'chat.example.org', name: 'PHOTO', subname: 'TYPE', content: 'image/png' },
        },
        {
          url: 'http://127.0.0.1:5280/api/set_vcard2',
          body: { user: 'pingbot', host: 'chat.example.org', name: 'PHOTO', subname: 'BINVAL', content: 'cG5nIQ==' },
        },
      ],
    );
  });

  const failure = async (status: number, reply: unknown) => {
    const { fetcher } = fakeServer(status, reply);
    try {
      await createXmppAdminApi(CONFIG, fetcher).register('pingbot', 'chat.example.org', 'hunter2hunter2');
    } catch (error) {
      assert.ok(error instanceof XmppApiError);
      assert.doesNotMatch(error.message, /hunter2/);
      return error.problem;
    }
    assert.fail('expected the call to fail');
  };

  it('tells ejabberd 26.09 refusals apart', async () => {
    assert.equal(
      await failure(409, { code: 10090, message: 'User pingbot@chat.example.org already registered', status: 'error' }),
      'exists',
    );
    assert.equal(await failure(404, 'unknown_user'), 'unknown-user');
    assert.equal(await failure(401, { code: 10, message: 'You are not authorized to call this command.' }), 'refused');
    assert.equal(await failure(403, { code: 32, message: 'AccessRules: Account does not have the right' }), 'refused');
    assert.equal(await failure(400, 'unknown_command'), 'unknown-command');
    assert.equal(
      await failure(500, { code: 10001, message: "Can't register user bad user@chat.example.org: Malformed username" }),
      'invalid',
    );
    assert.equal(await failure(502, 'Bad gateway'), 'failed');
  });
});
