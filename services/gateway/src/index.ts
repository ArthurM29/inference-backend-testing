// Starts the gateway (built in app.ts) on its port.
import { envInt, start } from '@lab/common';
import { app, pool, publisher, redis } from './app.js';

const PORT = envInt('PORT', 8080);

await start(app, PORT, async () => {
  await publisher.close();
  await pool.end();
  redis.disconnect();
});
