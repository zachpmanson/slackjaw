import type { BridgeLogger, Bridges } from './bridges.js';
import type { RoomSubject } from './subjects.js';
import type { XmppRooms } from './xmpp-rooms.js';

export const SLACK_TOPIC_SUBTYPES = new Set(['channel_topic', 'group_topic', 'channel_purpose', 'group_purpose']);

export const SLACK_TOPIC_LIMIT = 250;

export type ChannelTopic = {
  topic?: string;
  purpose?: string;
};

export type SlackTopics = {
  topicOf: (channelId: string) => Promise<ChannelTopic>;
  setTopic: (channelId: string, topic: string) => Promise<void>;
};

export type TopicDeps = {
  bridges: Pick<Bridges, 'channelFor' | 'roomFor' | 'managedRoomFor'>;
  rooms: Pick<XmppRooms, 'setSubject' | 'subjectOf'>;
  slack: SlackTopics;
  toXmpp: (slackText: string, room: string) => Promise<string>;
  logger: BridgeLogger;
};

export const slackTopicFor = (subject: string): string =>
  Array.from(subject.replace(/\s+/g, ' ').trim()).slice(0, SLACK_TOPIC_LIMIT).join('');

export class Topics {
  private readonly queues = new Map<string, Promise<void>>();

  constructor(private readonly deps: TopicDeps) {}

  fromSlack(channelId: string, known?: ChannelTopic): Promise<void> {
    const room = this.deps.bridges.managedRoomFor(channelId);
    if (!room) {
      return Promise.resolve();
    }
    return this.serialize(room, async () => {
      const wanted = await this.wantedSubject(channelId, room, known);
      if (((await this.deps.rooms.subjectOf(room)) ?? '') !== wanted) {
        await this.setSubject(channelId, room, wanted);
      }
    });
  }

  reconcile(channelId: string, known?: ChannelTopic): Promise<void> {
    const managedRoom = this.deps.bridges.managedRoomFor(channelId);
    const room = managedRoom ?? this.deps.bridges.roomFor(channelId);
    if (!room) {
      return Promise.resolve();
    }
    return this.serialize(room, async () => {
      const wanted = await this.wantedSubject(channelId, room, known);
      const subject = (await this.deps.rooms.subjectOf(room)) ?? '';
      if (subject === wanted) {
        return;
      }
      if (!wanted) {
        await this.deps.slack.setTopic(channelId, slackTopicFor(subject));
        this.deps.logger.info(`Set the topic of ${channelId} from the subject of ${room}`);
      } else if (managedRoom) {
        await this.setSubject(channelId, room, wanted);
      }
    });
  }

  fromXmpp({ room, subject }: RoomSubject): Promise<void> {
    const channelId = this.deps.bridges.channelFor(room);
    if (!channelId) {
      return Promise.resolve();
    }
    return this.serialize(room, () => this.deps.slack.setTopic(channelId, slackTopicFor(subject)));
  }

  private async wantedSubject(channelId: string, room: string, known?: ChannelTopic): Promise<string> {
    const isKnown = known?.topic !== undefined || known?.purpose !== undefined;
    const { topic, purpose } = isKnown ? (known as ChannelTopic) : await this.deps.slack.topicOf(channelId);
    return this.deps.toXmpp(topic?.trim() || purpose?.trim() || '', room);
  }

  private async setSubject(channelId: string, room: string, subject: string): Promise<void> {
    await this.deps.rooms.setSubject(room, subject);
    this.deps.logger.info(`Set the subject of ${room} from the topic of ${channelId}`);
  }

  private serialize(room: string, task: () => Promise<void>): Promise<void> {
    const previous = this.queues.get(room) ?? Promise.resolve();
    const next = previous.then(task, task);
    const settled = next.catch(() => undefined);
    this.queues.set(room, settled);
    settled.then(() => {
      if (this.queues.get(room) === settled) {
        this.queues.delete(room);
      }
    });
    return next;
  }
}
