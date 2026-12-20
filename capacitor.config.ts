const config = {
  appId: 'com.yubooks.reader',
  appName: 'YuBooks',
  webDir: 'dist',
  server: {
    hostname: 'localhost',
    androidScheme: 'https',
    iosScheme: 'capacitor',
    allowNavigation: [
      'ais-pre-xsmosav7u4mgt6tudpfjzl-54786197415.us-east5.run.app',
      '*.run.app',
      'accounts.google.com',
      '*.google.com',
      '*.googleusercontent.com',
      '*.firebaseapp.com',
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
