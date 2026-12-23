/**
 * Preloaded into every Electron the specs launch (`helpers.ts`, `launch`): a window that another
 * window covers, or a locked screen hides, keeps drawing and keeps its timers.
 *
 * It is a preload and not an argument because Playwright's own preload appends a
 * `disable-features` list to the command line after the arguments are read, and the last one wins.
 * This runs after it and adds to its list, before the app is ready — which is when Electron takes a
 * switch from a script.
 */
const { app } = require('electron')

const FEATURES = 'disable-features'
app.commandLine.appendSwitch(
  FEATURES,
  [app.commandLine.getSwitchValue(FEATURES), 'CalculateNativeWinOcclusion'].filter(Boolean).join(',')
)
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows')
