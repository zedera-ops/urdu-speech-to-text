// Offline support + cross-origin isolation (lets the CPU engine use all cores).
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').then(() => {
    if (!crossOriginIsolated && navigator.serviceWorker.controller && !sessionStorage.getItem('coi-reload')) {
      sessionStorage.setItem('coi-reload', '1'); location.reload();
    }
  });
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!crossOriginIsolated && !sessionStorage.getItem('coi-reload')) { sessionStorage.setItem('coi-reload', '1'); location.reload(); }
  });
}
