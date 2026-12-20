const config = {
  appId: 'com.yubooks.reader',
  appName: 'YuBooks',
  webDir: 'dist',
  server: {
    url: 'https://ais-pre-xsmosav7u4mgt6tudpfjzl-54786197415.us-east5.run.app',
    cleartext: false,
    allowNavigation: [
      'ais-pre-xsmosav7u4mgt6tudpfjzl-54786197415.us-east5.run.app',
      '*.firebaseapp.com',
      'accounts.google.com',
    ],
  },
  android: {
    allowMixedContent: false,
    captureInput: true,
    webContentsDebuggingEnabled: false,
  },
  ios: {
    contentInset: 'never',
    allowsLinkPreview: false,
    scrollEnabled: false,
    preferredContentMode: 'mobile',
    backgroundColor: '#07070b',
    webContentsDebuggingEnabled: false,
  },
};

export default config;
