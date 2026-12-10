const jwt = require('jsonwebtoken');

// Always 401 for a missing or unusable access token: the client treats 401 as
// "refresh and retry", so an expired token must not come back as anything else.
const authenticateToken = (req, res, next) => {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];

  if (!token) {
    return res.status(401).json({ message: 'Sign in to continue', code: 'no_token' });
  }

  jwt.verify(token, process.env.JWT_SECRET, (err, user) => {
    if (err) {
      const expired = err.name === 'TokenExpiredError';
      if (!expired) console.warn('Rejected access token:', err.message);
      return res.status(401).json({
        message: expired ? 'Access token expired' : 'Access token invalid',
        code: expired ? 'token_expired' : 'token_invalid',
      });
    }
    req.user = user;
    next();
  });
};

module.exports = { authenticateToken };
