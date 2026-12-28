import { createServer } from 'node:http';

export type FixtureServer = Readonly<{
  url: string;
  close: () => Promise<void>;
}>;

const json = 'application/json';

/** Each user id other than `ada` triggers one failure mode. */
export const startFixtureServer = async (): Promise<FixtureServer> => {
  const server = createServer((request, response) => {
    const send = (status: number, body: string): void => {
      response.writeHead(status, { 'content-type': json }).end(body);
    };
    switch (request.url) {
      case '/users/ada':
        send(200, JSON.stringify({ id: 'ada', name: 'Ada Lovelace' }));
        return;
      case '/users/wrong-shape':
        send(200, JSON.stringify({ id: 42 }));
        return;
      case '/users/broken-json':
        send(200, '{"id":');
        return;
      case '/users/hangup':
        request.socket.destroy();
        return;
      case '/users/slow':
        // Never answers, so only the client's timeout can end the request.
        return;
      default:
        send(404, JSON.stringify({ message: 'not found' }));
    }
  });

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('fixture server has no TCP port');
  }

  return {
    url: `http://127.0.0.1:${String(address.port)}`,
    close: () =>
      new Promise((resolve, reject) => {
        server.close((error) => {
          if (error) reject(error);
          else resolve();
        });
        server.closeAllConnections();
      })
  };
};
