/**
 * @file Ordered list of domain HTTP route handlers for the dashboard server.
 */
const handleRecordsRoutes = require('./records');
const handleSlowMailRoutes = require('./slow-mail');
const handleApiSessionRoutes = require('./api-session');
const handleDatabaseRoutes = require('./database');
const handleAiRoutes = require('./ai');
const handlePoolRoutes = require('./pools');
const handleFriendRoutes = require('./friends');
const handleAccountRoutes = require('./accounts');
const handlePlanVideoRoutes = require('./plan-videos');
const handleConfigAndRuntimeRoutes = require('./config');

// Order matters: friends handles `/api/accounts/mutual-friends` before accounts' `/api/accounts`.
const ROUTE_HANDLERS = [
  handleRecordsRoutes,
  handleSlowMailRoutes,
  handleApiSessionRoutes,
  handleDatabaseRoutes,
  handleAiRoutes,
  handlePoolRoutes,
  handleFriendRoutes,
  handleAccountRoutes,
  handlePlanVideoRoutes,
  handleConfigAndRuntimeRoutes,
];

module.exports = { ROUTE_HANDLERS };
