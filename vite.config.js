import { loadEnv } from 'vite';
import {
  health,
  authLogin,
  authLogout,
  authPassword,
  authRecovery,
  authReset,
  authSession,
  authSignup,
  authVerify,
  accountDelete,
  userData,
} from './server/api.js';

const routes = new Map([
  ['GET /api/health', health],
  ['POST /api/auth/signup', authSignup],
  ['POST /api/auth/login', authLogin],
  ['POST /api/auth/verify', authVerify],
  ['POST /api/auth/recovery', authRecovery],
  ['GET /api/auth/session', authSession],
  ['POST /api/auth/session', authSession],
  ['POST /api/auth/logout', authLogout],
  ['POST /api/auth/password', authPassword],
  ['POST /api/auth/reset', authReset],
  ['DELETE /api/account', accountDelete],
  ['GET /api/data', userData],
  ['PUT /api/data', userData],
]);

function localApi() {
  const middleware = async (req, res, next) => {
    let pathname;
    try { pathname = new URL(req.url, 'http://localhost').pathname; }
    catch { return next(); }
    const handler = routes.get(`${req.method} ${pathname}`);
    if (!handler) return next();
    try { await handler(req, res); }
    catch (error) {
      console.error('Falha ao executar a API local:', error);
      if (!res.headersSent) {
        res.statusCode = 500;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify({ message: 'Não foi possível concluir a solicitação. Tente novamente.' }));
      }
    }
  };
  return {
    name: 'racash-local-api',
    configureServer(server) { server.middlewares.use(middleware); },
    configurePreviewServer(server) { server.middlewares.use(middleware); },
  };
}

export default function configure() {
  return {
    plugins: [localApi()],
    server: { host: '127.0.0.1' },
    async config(_, { mode }) {
      const env = loadEnv(mode, process.cwd(), '');
      for (const [key, value] of Object.entries(env)) {
        if (process.env[key] === undefined) process.env[key] = value;
      }
    },
  };
}
