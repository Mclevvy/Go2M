export const environment = {
  production: true,
  firebase: {
    apiKey: 'AIzaSyDfNuwJKCo6qlz2EoUYv07CwHg0af5DuTw',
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
  // Same contract as environment.ts: HUMAN inserts the real Worker URL after
  // the Task 2 staging deploy. The Worker sends via FCM (GMS devices) and
  // Huawei Push Kit (Huawei devices without GMS).
  pushWorkerUrl: 'https://go2m-push.fermanotifier2026.workers.dev',
};