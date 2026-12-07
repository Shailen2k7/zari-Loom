// Zari & Loom sales assistant: service worker. One job: notifications.
// It shows a notification when the server sends one (new customer message, "needs you", new order),
// opens the right chat when it is tapped, and keeps the number on the app icon. It never caches pages or data.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

const windows = () => self.clients.matchAll({ type: "window", includeUncontrolled: true });

self.addEventListener("push", (e) => {
  let note = {};
  try { note = e.data ? e.data.json() : {}; } catch { note = { title: "Sales assistant", body: e.data ? e.data.text() : "" }; }
  e.waitUntil((async () => {
    const open = (await windows()).filter((c) => new URL(c.url).pathname.startsWith("/assistant"));
    const watching = open.some((c) => c.visibilityState === "visible" && c.focused);
    for (const c of open) c.postMessage({ type: "push", note });
    const urgent = note.kind === "needs" || note.kind === "order" || note.kind === "direct";
    await self.registration.showNotification(note.title || "Sales assistant", {
      body: note.body || "",
      tag: note.tag || "assistant",
      renotify: !watching,
      silent: watching,
      requireInteraction: urgent && !watching,
      icon: "/assistant/icon-192.png",
      badge: "/assistant/badge-96.png",
      vibrate: urgent ? [120, 60, 120, 60, 220] : [90],
      timestamp: Date.now(),
      data: { url: note.url || "/assistant" },
    });
    // The app is open and in front: it shows the message itself, so the banner is not needed.
    if (watching) {
      const shown = await self.registration.getNotifications({ tag: note.tag || "assistant" });
      setTimeout(() => shown.forEach((n) => n.close()), 400);
    } else if (self.navigator.setAppBadge) {
      const all = await self.registration.getNotifications();
      await self.navigator.setAppBadge(all.length).catch(() => {});
    }
  })());
});

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || "/assistant";
  e.waitUntil((async () => {
    const open = (await windows()).filter((c) => new URL(c.url).pathname.startsWith("/assistant"));
    if (open.length) {
      const c = open[0];
      c.postMessage({ type: "open", url });
      return c.focus();
    }
    return self.clients.openWindow(url);
  })());
});
