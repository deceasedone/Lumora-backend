// Fail at boot instead of on the first request that needs a missing value.
const REQUIRED = ['DATABASE_URL', 'JWT_SECRET'];

function checkEnv() {
  const missing = REQUIRED.filter((key) => !process.env[key]);
  if (missing.length) {
    console.error(`Missing required environment variables: ${missing.join(', ')}`);
    process.exit(1);
  }

  if (process.env.JWT_SECRET.length < 32) {
    console.warn('JWT_SECRET is shorter than 32 characters; use a long random value.');
  }

  if (process.env.NODE_ENV === 'production' && !process.env.FRONTEND_URL) {
    console.warn('FRONTEND_URL is not set; CORS will reject every browser request.');
  }
}

module.exports = { checkEnv };
