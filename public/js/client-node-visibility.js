'use strict';
document.addEventListener('click', event => {
  const button = event.target.closest('[data-node-visibility-toggle]');
  if (!button || button.disabled) return;
  // The control sits next to the access checkbox inside the row label.
  // Toggling visibility must never toggle access or submit the editor.
  event.preventDefault();
  event.stopPropagation();
  const group = button.closest('.node-access-controls');
  const field = group.querySelector('[data-node-visibility-value]');
  const shown = button.getAttribute('aria-pressed') !== 'true';
  field.value = shown ? 'show' : 'hide';
  button.setAttribute('aria-pressed', String(shown));
  const description = shown ? 'Виден в подписке клиента. Нажмите, чтобы скрыть.' : 'Скрыт в подписке клиента. Нажмите, чтобы показать.';
  button.setAttribute('aria-label', description);
  button.title = description;
  button.querySelector('[data-visibility-open]').toggleAttribute('hidden', !shown);
  button.querySelector('[data-visibility-closed]').toggleAttribute('hidden', shown);
  field.dispatchEvent(new Event('input', { bubbles: true }));
  field.dispatchEvent(new Event('change', { bubbles: true }));
}, true);
