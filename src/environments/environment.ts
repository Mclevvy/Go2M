// This file can be replaced during build by using the `fileReplacements` array.
// `ng build` replaces `environment.ts` with `environment.prod.ts`.

export const environment = {
  production: false,
  firebase: {
    // Firebase web API key removed: set via your build/secret config; see README
    apiKey: '',
    authDomain: 'go2m-71c83.firebaseapp.com',
    projectId: 'go2m-71c83',
    messagingSenderId: '949670134125',
    appId: '1:949670134125:web:9652dabdfb3654ae445a64',
  },
  // Photos are hosted on Supabase because Firebase Storage requires the Blaze plan.
  // Supabase Project Settings -> API. The publishable key is public by design; the
  // Firebase ID token is forwarded with each request so Supabase policies can
  // verify the uploader. See supabase-storage-policies.sql.
  supabase: {
    url: 'https://uehhmoxxzdnyorgibwva.supabase.co',
    publishableKey: 'sb_publishable_ObauBXhMh4m-WEMeY1hiEQ_y1DNQFVS',
    bucket: 'go2m-photos',
  },
  // Cloudflare Worker that fans notify() out to FCM.
  // Empty in dev: push is skipped silently and the bell carries everything.
  // HUMAN inserts the real staging/prod Worker URL after deploy (never a secret).
  pushWorkerUrl: 'https://go2m-push.fermanotifier2026.workers.dev',
};