import { registerPlugin } from '@capacitor/core';

export interface HMSPushPlugin {
  getToken(): Promise<{ token: string }>;
  isAvailable(): Promise<{ value: boolean }>;
}

const HMSPush = registerPlugin<HMSPushPlugin>('HMSPush');

/** Returns an HMS push token, or null if HMS is not available on this device. */
export async function hmsGetToken(): Promise<string | null> {
  try {
    const avail = await HMSPush.isAvailable();
    if (!avail.value) return null;
    const { token } = await HMSPush.getToken();
    return token || null;
  } catch {
    return null;
  }
}
