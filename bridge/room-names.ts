const VALID_ROOM_LOCAL = /^[a-z0-9][a-z0-9_-]{0,79}$/;

export const roomCandidates = (channelId: string, channelName: string, mucService: string): string[] => {
  const id = channelId.toLowerCase();
  const name = channelName.toLowerCase();
  const locals = VALID_ROOM_LOCAL.test(name) ? [name, `${name}-${id}`] : [id];
  return locals.map((local) => `${local}@${mucService}`);
};
