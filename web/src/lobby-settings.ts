/** One disclosure, opened by the gear in the existing mic/video bar. */
export function mountLobbySettings(): void {
  const button = document.getElementById('room-settings-toggle');
  const panel = document.getElementById('room-options');
  if (!button || !(panel instanceof HTMLDetailsElement)) return;
  const update = () => {
    button.setAttribute('aria-expanded', String(panel.open));
    button.title = panel.open ? 'Hide room settings' : 'Show room settings';
    if (!panel.open && panel.contains(document.activeElement)) button.focus({ preventScroll: true });
  };
  button.addEventListener('click', () => {
    panel.open = !panel.open;
    update();
  });
  // Name hints can open the native disclosure too; keep the gear in sync.
  panel.addEventListener('toggle', update);
  update();
}
