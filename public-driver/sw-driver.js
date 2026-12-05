// Bike Wala — driver app ka halka service worker (standalone deploy).
// Koi cache nahi karta (ride requests hamesha fresh hon), sirf install ke
// liye zaroori lifecycle events handle karta hai.
self.addEventListener("install", () => {
  self.skipWaiting();
});
self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});
self.addEventListener("fetch", () => {
  // Network-first: har request seedha server ko jati hai.
});
