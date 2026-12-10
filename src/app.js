// The Express app, without listening. server.js runs it; tests import it.
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const cookieParser = require('cookie-parser');
const db = require('./config/db');
const authRoutes = require('./routes/authRoutes');
const journalRoutes = require('./routes/journalRoutes');
const todoRoutes = require('./routes/todoRoutes');
const sessionRoutes = require('./routes/sessionRoutes');
const settingsRoutes = require('./routes/settingsRoutes');
const importRoutes = require('./routes/importRoutes');
const { apiLimiter } = require('./middleware/rateLimit');

const app = express();

// Hops between the client and this process. 1 = the host's load balancer.
// Proxying /api through Vercel adds one more, so set TRUST_PROXY=2 there;
// too low and every user shares one rate-limit bucket.
app.set('trust proxy', Number(process.env.TRUST_PROXY || 1));

const allowedOrigins = (process.env.FRONTEND_URL || '')
  .split(',')
  .map((o) => o.trim())
  .filter(Boolean);

app.use(helmet());
app.use(
  cors({
    origin: allowedOrigins.length ? allowedOrigins : false,
    credentials: true,
  })
);
app.use(express.json({ limit: '1mb' }));
app.use(cookieParser());
if (process.env.NODE_ENV !== 'test') {
  app.use(morgan(process.env.NODE_ENV === 'production' ? 'combined' : 'dev'));
}
app.use('/api', apiLimiter);

app.use('/api/auth', authRoutes);
app.use('/api/journal', journalRoutes);
app.use('/api/todos', todoRoutes);
app.use('/api/sessions', sessionRoutes);
app.use('/api/settings', settingsRoutes);
app.use('/api/import', importRoutes);

app.get('/', (req, res) => {
  res.send('Lumora Backend is running!');
});

// /ping keeps the host awake without waking a scale-to-zero database;
// /health checks the database too. Both live under /api so a same-origin
// proxy reaches them.
const ping = (req, res) => res.json({ status: 'ok' });
const health = async (req, res) => {
  try {
    await db.query('SELECT 1');
    res.json({ status: 'ok', database: 'up' });
  } catch {
    res.status(503).json({ status: 'degraded', database: 'down' });
  }
};
app.get(['/ping', '/api/ping'], ping);
app.get(['/health', '/api/health'], health);

app.use((req, res) => {
  res.status(404).json({ message: `No route for ${req.method} ${req.originalUrl}` });
});

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  console.error('Unhandled error:', err);
  if (err?.type === 'entity.too.large') {
    return res.status(413).json({ message: 'That request was too large.' });
  }
  res.status(500).json({ message: 'Something went wrong on our end.' });
});

module.exports = app;
