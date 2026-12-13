const express = require('express');
const cors = require('cors');
require('dotenv').config();

const { loadDb } = require('./db');

const app = express();

// --- 启动守卫：JWT 密钥必须存在且足够强，否则拒绝启动（生产） ---
const isProduction = process.env.NODE_ENV === 'production';
const jwtSecret = process.env.JWT_SECRET || '';
if (isProduction && jwtSecret.length < 32) {
  console.error(
    'FATAL: JWT_SECRET must be set to at least 32 characters in production. ' +
    'Refusing to start (tokens would be forgeable). Set JWT_SECRET in .env.'
  );
  process.exit(1);
}
if (!jwtSecret) {
  // 开发环境不再使用固定可预测密钥：每次启动生成随机密钥，重启后需重新登录。
  process.env.JWT_SECRET = require('crypto').randomBytes(32).toString('hex');
  console.warn('[DEV] JWT_SECRET not set — generated a random per-process secret. Tokens expire on restart.');
}

// --- CORS: dev origins by default; override via CORS_ORIGINS for deployment ---
const defaultOrigins = [
  'http://localhost:8080',
  'http://localhost:8081',
  'http://127.0.0.1:8080',
  'http://127.0.0.1:8081',
];
const allowedOrigins = process.env.CORS_ORIGINS
  ? process.env.CORS_ORIGINS.split(',').map((o) => o.trim()).filter(Boolean)
  : defaultOrigins;

app.use(cors({
  origin: allowedOrigins,
  credentials: true,
}));
app.use(express.json({ limit: '32kb' }));

// --- Request logging (production: drop query strings to avoid leaking sensitive params) ---
app.use((req, res, next) => {
  const url = process.env.NODE_ENV === 'production' ? req.path : req.originalUrl;
  console.log(`${new Date().toISOString()} - ${req.method} ${url}`);
  next();
});

// --- Persistence: load from JSON file so data survives restarts ---
const db = loadDb();

// Pass db to routes
app.use('/api/auth', (req, res, next) => {
  req.db = db;
  next();
}, require('./routes/auth'));

// Start server
const PORT = process.env.PORT || 5000;
app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
  console.log(`CORS allowed origins: ${allowedOrigins.join(', ') || '(none)'}`);
  console.log('Using file-backed database (survives restarts)');
});
