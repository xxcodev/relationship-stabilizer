/**
 * @file Database backend configuration & connectivity test routes (`/api/database*`).
 */
const dbConfig = require('../db-config');

module.exports = async function handleDatabaseRoutes(req, res, u, ctx) {
  const { send, readJsonBody, buildDatabasePatch, databaseRestartRequired } = ctx;

  if (u.pathname === '/api/database' && req.method === 'GET') {
    const configured = dbConfig.load();
    const active = require('../db').dialect;
    send(res, 200, {
      ok: true,
      active,
      config: dbConfig.publicConfig(configured),
      restartRequired: databaseRestartRequired(configured),
    });
    return true;
  }

  if (u.pathname === '/api/database' && req.method === 'POST') {
    const input = await readJsonBody(req);
    try {
      const current = dbConfig.load();
      const patch = buildDatabasePatch(input, current);
      const saved = dbConfig.save(patch);
      const active = require('../db').dialect;
      send(res, 200, { ok: true, config: saved, active, restartRequired: databaseRestartRequired(dbConfig.load()) });
    } catch (e) {
      send(res, 400, { ok: false, error: dbConfig.formatDbError(e) });
    }
    return true;
  }

  if (u.pathname === '/api/database/test' && req.method === 'POST') {
    const input = await readJsonBody(req);
    try {
      const current = dbConfig.load();
      const patch = buildDatabasePatch(input, current);
      const nextDriver = patch.driver || current.driver;
      const driverChanged = patch.driver != null && patch.driver !== current.driver;
      const testConfig = { ...current, ...patch };
      if (driverChanged && patch.port == null) {
        testConfig.port = dbConfig.defaultPortFor(nextDriver);
      }
      if (!input.password) testConfig.password = current.password;
      const result = await dbConfig.testConnection(testConfig);
      send(res, 200, { ok: true, ...result });
    } catch (e) {
      send(res, 502, { ok: false, error: dbConfig.formatDbError(e) });
    }
    return true;
  }

  return false;
};
