/** Shared policy for diagnostic gameplay-canvas capture (not WebRTC game video). */
(function () {
  'use strict';

  const KEY = 'kn-diagnostic-images';
  const params = new URLSearchParams(window.location.search);
  // Game screencaps are turned off by default; keep the piping intact so
  // troubleshooting can still opt in with ?screenshots=on.
  const forcedOn = params.get('screenshots') === 'on';
  const forcedOff = params.get('screenshots') === 'off' || params.get('knperf') === 'light';
  let enabled = false;
  if (forcedOn) {
    enabled = true;
    try {
      enabled = window.KNStorage?.get('localStorage', KEY) !== 'off';
    } catch (_) {}
  }
  let revision = 0;
  const allowed = () => enabled && !forcedOff;

  function update(value) {
    if (enabled === value) return;
    enabled = value;
    revision++;
    window.dispatchEvent(new CustomEvent('kn-capture-change'));
  }

  function setEnabled(value) {
    update(!!value);
    try {
      window.KNStorage?.set('localStorage', KEY, enabled ? 'on' : 'off');
    } catch (_) {
      // The current tab's choice still applies when persistence is unavailable.
    }
  }

  window.addEventListener('storage', (event) => {
    if (event.key !== KEY && event.key !== null) return;
    try {
      const storage = window.localStorage;
      if (event.storageArea !== storage) return;
      // Even if another tab has since re-enabled images, its queued opt-out
      // must invalidate images that were already being encoded here.
      if (event.newValue === 'off') revision++;
      // Storage events can be queued behind a newer change in this tab.
      // Never revive capture from an old 'on' event after a newer opt-out.
      const stored = storage.getItem(KEY);
      update(forcedOn ? stored !== 'off' : stored === 'on');
    } catch (_) {
      return;
    }
  });

  window.KNCapture = {
    allowed,
    setEnabled,
    forcedOff,
    forcedOn,
    get revision() {
      return revision;
    },
  };

  // The lobby and in-game menu share one setting; changing it never changes
  // the host's separate room-listing/live-preview consent.
  function wireControls() {
    const checkbox = document.getElementById('opt-diagnostic-images');
    const button = document.getElementById('toolbar-diagnostic-images');
    const status = document.getElementById('diagnostic-images-status');
    const hint = document.getElementById('toolbar-diagnostic-images-hint');
    function refresh() {
      if (checkbox) {
        checkbox.checked = allowed();
        checkbox.disabled = forcedOff;
      }
      if (button) {
        button.setAttribute('aria-checked', String(allowed()));
        button.disabled = forcedOff;
      }
      if (hint) {
        hint.textContent = forcedOff
          ? 'Off for this page: the link turns them off'
          : 'Screenshots that help us fix bugs';
      }
      if (status) {
        status.textContent = forcedOff
          ? 'Images are off for this page because screenshots=off or knperf=light is set in the URL.'
          : '';
        status.hidden = !forcedOff;
      }
    }
    checkbox?.addEventListener('change', () => setEnabled(checkbox.checked));
    button?.addEventListener('click', () => setEnabled(!allowed()));
    window.addEventListener('kn-capture-change', refresh);
    refresh();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', wireControls, { once: true });
  else wireControls();
})();
