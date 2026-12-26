// K1 (#190): a spawned `node server.js` needs an explicit VET_MODE. Test servers run in development mode unless a
// test is about production mode, so every spawn site wraps its environment with devServerEnv().
export const DEV_SERVER_ENV = Object.freeze({ VET_MODE: "development" });
export const devServerEnv = (env = {}) => ({ ...DEV_SERVER_ENV, ...env });
