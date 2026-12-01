import { StringDecoder } from 'node:string_decoder';

export type SocketReader = {
  socket: object | null;
  parser: { write: (text: string) => void } | null;
  _onData: (data: Buffer) => void;
};

export const decodeUtf8AcrossReads = (connection: SocketReader): void => {
  const decoders = new WeakMap<object, StringDecoder>();
  const decoderFor = (socket: object) => {
    const known = decoders.get(socket);
    if (known) {
      return known;
    }
    const decoder = new StringDecoder('utf8');
    decoders.set(socket, decoder);
    return decoder;
  };
  connection._onData = (data) => {
    const text = connection.socket ? decoderFor(connection.socket).write(data) : data.toString('utf8');
    connection.parser?.write(text);
  };
};
