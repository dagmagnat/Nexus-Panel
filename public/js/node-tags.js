'use strict';

document.querySelectorAll('[data-node-tags-open]').forEach(link => {
  link.addEventListener('click', event => {
    const manager = document.getElementById('node-tags-manager');
    if (!manager) return;
    event.preventDefault();
    manager.open = true;
    // Mobile node details cover the list; close them before opening its tag manager.
    document.querySelector('.node-mobile-back')?.click();
    const target = link.dataset.nodeTagsOpen === 'create'
      ? manager.querySelector('.node-tag-create input[name="name"]')
      : manager.querySelector('.node-tag-edit-list');
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: 'center', behavior: 'instant' });
  });
});
