const { CHANNELS } = require("../channels");

function registerNavigationHandlers({ ipcMain, getActiveView, navigateToView }) {
  ipcMain.handle(CHANNELS.NAVIGATE, (_event, viewKey) => navigateToView(viewKey));
  ipcMain.handle(CHANNELS.GET_ACTIVE_VIEW, () => ({ view: getActiveView() }));
}

module.exports = { registerNavigationHandlers };
