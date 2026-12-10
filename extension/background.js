// The toolbar button opens the side panel. Nothing else runs here.
const open = () => chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {})
chrome.runtime.onInstalled.addListener(open)
chrome.runtime.onStartup.addListener(open)
