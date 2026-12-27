export function queryActiveTab() {
  return new Promise((resolve) => {
    try {
      chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
        resolve(chrome.runtime.lastError ? null : tabs?.[0] || null);
      });
    } catch (_) {
      resolve(null);
    }
  });
}

export function sendTabMessage(tabId, message) {
  return new Promise((resolve) => {
    try {
      chrome.tabs.sendMessage(tabId, message, (response) => {
        resolve(chrome.runtime.lastError ? null : response || null);
      });
    } catch (_) {
      resolve(null);
    }
  });
}

export function sendBackgroundMessage(message) {
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage(message, (response) => {
        resolve(chrome.runtime.lastError ? null : response || null);
      });
    } catch (_) {
      resolve(null);
    }
  });
}
