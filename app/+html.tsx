import { ScrollViewStyleReset } from 'expo-router/html';
import type { ReactNode } from 'react';

// This file is web-only and used to configure the root HTML for every
// web page during static rendering.
// The contents of this function only run in Node.js environments and
// do not have access to the DOM or browser APIs.
export default function Root({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      {/* Note: For full i18n, the lang attribute should be set dynamically based on user preference.
          This static file runs at build time. The app uses expo-localization for runtime detection. */}
      <head>
        <meta charSet="utf-8" />
        <meta httpEquiv="X-UA-Compatible" content="IE=edge" />
        <meta name="viewport" content="width=device-width, initial-scale=1, shrink-to-fit=no, viewport-fit=cover" />
        <meta name="color-scheme" content="light dark" />
        <title>IronBase</title>

        {/* PWA manifest */}
        <link rel="manifest" href="/pwa/manifest.json?v=2" crossOrigin="use-credentials" />
        <meta name="theme-color" media="(prefers-color-scheme: light)" content="#F4F5F8" />
        <meta name="theme-color" media="(prefers-color-scheme: dark)" content="#090B10" />
        <meta name="apple-mobile-web-app-capable" content="yes" />
        <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
        <meta name="apple-mobile-web-app-title" content="IronBase" />
        <link rel="icon" type="image/svg+xml" href="/pwa/favicon.svg?v=2" />
        <link rel="icon" type="image/png" sizes="48x48" href="/pwa/favicon-48.png?v=2" />
        <link rel="apple-touch-icon" sizes="180x180" href="/pwa/apple-touch-icon.png?v=2" />

        <script dangerouslySetInnerHTML={{ __html: initialColorSchemeScript }} />
        <ScrollViewStyleReset />
        <style dangerouslySetInnerHTML={{ __html: responsiveBackground }} />
      </head>
      <body>
        {children}
        <script dangerouslySetInnerHTML={{ __html: runtimeScripts }} />
      </body>
    </html>
  );
}

const responsiveBackground = `
html,
body {
  margin: 0;
  padding: 0;
  background-color: #F4F5F8;
  color-scheme: light dark;
  -webkit-font-smoothing: antialiased;
  font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
}
html,
body,
#root {
  min-height: 100%;
  height: 100%;
  height: 100dvh;
}
@media (display-mode: standalone), (display-mode: fullscreen) {
  html,
  body,
  #root {
    height: 100vh;
    min-height: 100vh;
  }
}
html.powerlog-standalone,
html.powerlog-standalone body,
html.powerlog-standalone #root {
  height: 100vh;
  min-height: 100vh;
}
@media (prefers-color-scheme: dark) {
  html:not(.powerlog-light),
  html:not(.powerlog-light) body,
  html:not(.powerlog-light) #root {
    background-color: #090B10;
  }
}
html.powerlog-dark,
html.powerlog-dark body,
html.powerlog-dark #root {
  background-color: #090B10;
}
@keyframes ironbaseTabEnter {
  from {
    opacity: 0;
    transform: translate3d(0, 8px, 0);
  }
  to {
    opacity: 1;
    transform: translate3d(0, 0, 0);
  }
}
@keyframes ironbasePushEnter {
  from {
    opacity: 0;
    transform: translate3d(24px, 0, 0);
  }
  to {
    opacity: 1;
    transform: translate3d(0, 0, 0);
  }
}
@keyframes ironbaseModalEnter {
  from {
    opacity: 0;
    transform: translate3d(0, 28px, 0);
  }
  to {
    opacity: 1;
    transform: translate3d(0, 0, 0);
  }
}
@keyframes ironbaseCelebrateEnter {
  from {
    opacity: 0;
    transform: scale(0.96);
  }
  to {
    opacity: 1;
    transform: scale(1);
  }
}
@keyframes ironbasePlateSlide {
  from {
    opacity: 0;
    transform: translate3d(22px, 0, 0) scale(0.94);
  }
  to {
    opacity: 1;
    transform: translate3d(0, 0, 0) scale(1);
  }
}
@keyframes ironbaseShimmer {
  0% {
    background-position: 140% 0;
  }
  100% {
    background-position: -60% 0;
  }
}
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after {
    animation-duration: 0.01ms !important;
    animation-iteration-count: 1 !important;
    transition-duration: 0.01ms !important;
  }
}
@supports (-webkit-touch-callout: none) {
  input,
  textarea,
  select {
    font-size: max(16px, 1em) !important;
  }
}`;

const initialColorSchemeScript = `
(function() {
  try {
    var saved = window.localStorage && window.localStorage.getItem('ironbase-theme-mode');
    var isDark = saved === 'dark' || (saved !== 'light' && window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
    document.documentElement.classList.toggle('powerlog-dark', isDark);
    document.documentElement.classList.toggle('powerlog-light', saved === 'light');
    document.documentElement.style.colorScheme = isDark ? 'dark' : 'light';
    document.documentElement.style.backgroundColor = isDark ? '#090B10' : '#F4F5F8';
    var isStandalone = Boolean(
      (window.navigator && window.navigator.standalone === true) ||
      (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches)
    );
    document.documentElement.classList.toggle('powerlog-standalone', isStandalone);
  } catch (error) {}
})();`;

const runtimeScripts = `
var colorSchemeQuery = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)');
if (colorSchemeQuery) {
  var syncColorSchemeClass = function(event) {
    var saved = null;
    try { saved = window.localStorage && window.localStorage.getItem('ironbase-theme-mode'); } catch (e) {}
    var isDark = saved === 'dark' ? true : saved === 'light' ? false : (event && typeof event.matches === 'boolean' ? event.matches : colorSchemeQuery.matches);
    document.documentElement.classList.toggle('powerlog-dark', isDark);
    document.documentElement.classList.toggle('powerlog-light', saved === 'light');
    document.documentElement.style.colorScheme = isDark ? 'dark' : 'light';
    document.documentElement.style.backgroundColor = isDark ? '#090B10' : '#F4F5F8';
    var isStandalone = Boolean(
      (window.navigator && window.navigator.standalone === true) ||
      (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches)
    );
    document.documentElement.classList.toggle('powerlog-standalone', isStandalone);
  };
  syncColorSchemeClass();
  if (colorSchemeQuery.addEventListener) {
    colorSchemeQuery.addEventListener('change', syncColorSchemeClass);
  } else if (colorSchemeQuery.addListener) {
    colorSchemeQuery.addListener(syncColorSchemeClass);
  }
}

if ('serviceWorker' in navigator) {
  window.addEventListener('load', function() {
    var activeRegistration = null;
    var reloadingForUpdate = false;
    var lastUpdateCheckAt = Date.now();
    var notifyUpdateAvailable = function() {
      window.dispatchEvent(new CustomEvent('powerlog:update-available'));
    };

    navigator.serviceWorker.register('/sw.js').then(function(registration) {
      activeRegistration = registration;
      if (registration.waiting && navigator.serviceWorker.controller) {
        notifyUpdateAvailable();
      }
      registration.addEventListener('updatefound', function() {
        var worker = registration.installing;
        if (!worker) return;
        worker.addEventListener('statechange', function() {
          if (worker.state === 'installed' && navigator.serviceWorker.controller) {
            notifyUpdateAvailable();
          }
        });
      });
    }).catch(function() {});

    document.addEventListener('visibilitychange', function() {
      if (document.visibilityState !== 'visible' || !activeRegistration) return;
      var now = Date.now();
      if (now - lastUpdateCheckAt < 5 * 60 * 1000) return;
      lastUpdateCheckAt = now;
      activeRegistration.update().catch(function() {});
    });

    window.addEventListener('powerlog:apply-update', function() {
      if (activeRegistration && activeRegistration.waiting) {
        reloadingForUpdate = true;
        activeRegistration.waiting.postMessage({ type: 'SKIP_WAITING' });
        return;
      }
      window.location.reload();
    });

    var hadController = Boolean(navigator.serviceWorker.controller);
    navigator.serviceWorker.addEventListener('controllerchange', function() {
      if (reloadingForUpdate) {
        window.location.reload();
        return;
      }
      if (hadController) {
        notifyUpdateAvailable();
      }
    });
  });
}`;
