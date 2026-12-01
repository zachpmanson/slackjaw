import { App, LogLevel } from '@slack/bolt';
import 'dotenv/config';
import { readBridgeConfig } from './bridge/config.js';
import { escapeForSlack } from './bridge/relay.js';
import { connectXmppRoom } from './bridge/xmpp-room.js';
import registerListeners from './listeners/index.js';

const config = readBridgeConfig();

const app = new App({
  token: process.env.SLACK_BOT_TOKEN,
  socketMode: true,
  appToken: process.env.SLACK_APP_TOKEN,
  logLevel: LogLevel.INFO,
});

(async () => {
  try {
    const room = await connectXmppRoom(
      config.xmpp,
      async ({ nick, body }) => {
        await app.client.chat.postMessage({
          channel: config.slackChannel,
          text: escapeForSlack(body),
          username: nick,
        });
      },
      app.logger,
    );
    registerListeners(app, room, config.slackChannel);
    await app.start();
    app.logger.info(`Bridging Slack ${config.slackChannel} <-> XMPP ${config.xmpp.room}`);
  } catch (error) {
    app.logger.error('Unable to start bridge', error);
    process.exitCode = 1;
  }
})();
