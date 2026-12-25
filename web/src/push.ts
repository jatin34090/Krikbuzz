import { api } from "./api";

export const pushSupported = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

export async function currentSubscription(): Promise<PushSubscription | null> {
  const registration = await navigator.serviceWorker.getRegistration();
  return (await registration?.pushManager.getSubscription()) ?? null;
}

export async function turnOn(matchId: string) {
  if ((await Notification.requestPermission()) !== "granted") throw new Error("Allow notifications for this site in your browser settings, then try again.");
  const { publicKey } = await api<{ publicKey: string }>("/push/key");
  const registration = await navigator.serviceWorker.getRegistration();
  if (!registration) throw new Error("Alerts aren't ready yet. Reload the page and try again.");
  const existing = await registration.pushManager.getSubscription();
  const subscription = existing ?? (await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: publicKey }));
  await api(`/matches/${matchId}/push`, { body: subscription.toJSON() });
}

export async function turnOff() {
  const subscription = await currentSubscription();
  if (!subscription) return;
  await api("/push", { method: "DELETE", body: { endpoint: subscription.endpoint } });
  await subscription.unsubscribe();
}
