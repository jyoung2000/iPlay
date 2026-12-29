import { accountScope } from './engine/account-storage';
import { StrictMode } from 'react';
import { isDesktopShell } from './desktop-shell';
import { createRoot } from 'react-dom/client';
// The Airwave window kit (the same stylesheet the hub's admin GUI and the companion use), then the
// demo's own layout.
import '@now-playing/aqua-ui/airwave-window.css';
import './styles.css';
// FLAT-BTN-001: the kit's buttons, checkboxes and segments are Aqua drawings. This app shows flat ones
// instead, so the drawings are never installed.
import './flat-controls.css';
import { App } from './App';
// BTN-UNIFORM-001: the shared button contract goes in after every component's own sheet.
// TYPING-CLEAR-001: the docked player steps aside while a text field has the phone's keyboard (it brings typing.css).
import { watchTyping } from './typing-hides-player';
// PRESS-FEEL-001: every press is seen (and, on the phone's player, felt). It brings press-feel.css.
import { installPressFeel, nativeHaptic } from './press-feel';
import { bootMark } from './engine/boot-marks';
import { serviceClient } from './engine/service-client';
import { startGuest } from './engine/guest-start';
import './workspace.css';
import './listing-layout.css';
// ICON-ON-WHITE-001: an icon button that is on is the accent fill with a white glyph, everywhere.
import './icon-on.css';
import './button-contract.css';

const container = document.getElementById('root');
if (!container) throw new Error('jPlay needs a #root element');

// The Windows window is a desktop window: its labels stay visible at any width, not only on phones.
if (isDesktopShell(navigator.userAgent)) document.documentElement.classList.add('is-desktop-shell');

watchTyping();
installPressFeel(document, { haptic: nativeHaptic() });
bootMark('script');

const mount = () => createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
// Restore the linked library before auto-discovery can create a new queue.
if (window.AirwaveNative?.linked) {
  void import('./api').then(({ api }) => api.hubSync()).then(mount, () => {
    container.textContent = 'The linked library is unavailable. Reload to retry.';
  });
} else if (accountScope && !serviceClient() && localStorage.getItem('jplay.auto-sync.'+accountScope)!=='off') {
  // Restore the account before an empty database can start a new Discover queue.
  void import('./api').then(({ api })=>api.hubSync()).then(mount,mount);
} else if (window.AirwaveNative?.docker && window.AirwaveNative.hubMode==='guest') {
  // Set up a new guest before auto-discovery can replace the starter queue.
  void startGuest().then(mount,mount);
} else {
  // Android opens the scoped database in the media service. App's checkingLink
  // already gates automatic discovery while useHubSync restores the remote queue.
  mount();
}
requestAnimationFrame(() => bootMark('first-frame'));
