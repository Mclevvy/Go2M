/// <reference types="@capacitor-firebase/authentication" />

import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.go2m.app',
  appName: 'Go2M',
  webDir: 'www',
  plugins: {
    SplashScreen: {
      launchShowDuration: 1500,
      launchAutoHide: true,
      backgroundColor: '#DA291C',
      showSpinner: false,
    },
    FirebaseAuthentication: {
      providers: ['google.com'],
    },
  },
};

export default config;
