export type FileShareMessage = {
  channel?: string;
  ts?: string;
  subtype?: string;
  files?: { id?: string }[];
};

type Waiter = (ts: string | undefined) => void;

const KEPT_SHARES = 500;

const shareKey = (fileId: string, channel: string) => `${fileId} ${channel}`;

export class FileShares {
  private readonly seen = new Map<string, string>();
  private readonly waiting = new Map<string, Set<Waiter>>();

  constructor(private readonly kept: number = KEPT_SHARES) {}

  observe(message: FileShareMessage): void {
    const { channel, ts } = message;
    if (!channel || !ts || (message.subtype !== undefined && message.subtype !== 'file_share')) {
      return;
    }
    for (const file of message.files ?? []) {
      if (file.id) {
        this.shared(shareKey(file.id, channel), ts);
      }
    }
  }

  waitFor(fileId: string, channel: string, timeoutMs: number): Promise<string | undefined> {
    const key = shareKey(fileId, channel);
    const known = this.seen.get(key);
    if (known) {
      return Promise.resolve(known);
    }
    return new Promise((resolve) => {
      const waiters = this.waiting.get(key) ?? new Set<Waiter>();
      const done: Waiter = (ts) => {
        clearTimeout(timer);
        waiters.delete(done);
        if (waiters.size === 0) {
          this.waiting.delete(key);
        }
        resolve(ts);
      };
      const timer = setTimeout(() => done(undefined), timeoutMs);
      waiters.add(done);
      this.waiting.set(key, waiters);
    });
  }

  private shared(key: string, ts: string) {
    this.seen.delete(key);
    this.seen.set(key, ts);
    for (const oldest of this.seen.keys()) {
      if (this.seen.size <= this.kept) {
        break;
      }
      this.seen.delete(oldest);
    }
    for (const waiter of [...(this.waiting.get(key) ?? [])]) {
      waiter(ts);
    }
  }
}
