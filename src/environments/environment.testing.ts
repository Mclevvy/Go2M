// Test-only replacement for environment.ts (see angular.json "test" config).
// Firebase Auth rejects an empty API key even when all network calls are mocked,
// so unit tests use a local placeholder instead of a real key.
export const environment = {
  production: false,
  firebase: {
    apiKey: 'test-api-key',
    authDomain: 'go2m-71c83.firebaseapp.com',
    projectId: 'go2m-71c83',
    messagingSenderId: '949670134125',
    appId: '1:949670134125:web:9652dabdfb3654ae445a64',
  },
  supabase: {
    url: 'https://uehhmoxxzdnyorgibwva.supabase.co',
    publishableKey: 'sb_publishable_ObauBXhMh4m-WEMeY1hiEQ_y1DNQFVS',
    bucket: 'go2m-photos',
  },
  pushWorkerUrl: 'https://go2m-push.fermanotifier2026.workers.dev',
};
