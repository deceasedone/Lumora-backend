require('dotenv').config();
require('./config/env').checkEnv();
const db = require('./config/db');
const app = require('./app');
const { pruneExpiredSessions } = require('./services/tokenService');

const PORT = process.env.PORT || 3001;

const server = app.listen(PORT, () => {
  console.log(`Server is listening on port ${PORT}`);
});

// Expired refresh tokens can't be used again; clear them out once a day.
const prune = () =>
  pruneExpiredSessions()
    .then((n) => n && console.log(`Pruned ${n} expired refresh tokens`))
    .catch((err) => console.error('Refresh token cleanup failed:', err.message));
setTimeout(prune, 60 * 1000).unref();
setInterval(prune, 24 * 60 * 60 * 1000).unref();

const shutdown = (signal) => async () => {
  console.log(`${signal} received, draining connections...`);
  server.close(async () => {
    await db.close();
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10000).unref();
};

process.on('SIGTERM', shutdown('SIGTERM'));
process.on('SIGINT', shutdown('SIGINT'));
