// Single owner for parent-local development defaults. Production/Compose
// defaults are owned by web-deploy-env/deploy/compose/.env.example; local dev ports
// are shell-only overrides around these values.
export const LOCAL_DEV_PORTS = Object.freeze({
  vite: 3000,
  appServer: 3001,
  media: 8081,
  auth: 8082,
  message: 8084,
  localPostgres: 55432,
});
