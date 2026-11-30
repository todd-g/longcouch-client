import * as Brand from './couch-mark.ts';

// The entry page loads only the small brand entry, under the same KNCore namespace.
window.KNCore = Object.assign(window.KNCore ?? {}, { Brand });

const container = document.getElementById('couch-mark');
if (container) {
  const mark = Brand.mountCouchMark(container);
  const updateRotation = () => mark.setRotating(!['up', 'stuck'].includes(document.body.dataset.server ?? 'checking'));
  updateRotation();
  document.addEventListener('longcouch-players', (event) => {
    if (event instanceof CustomEvent && typeof event.detail === 'number') mark.setPlayers(event.detail);
    updateRotation();
  });
}
