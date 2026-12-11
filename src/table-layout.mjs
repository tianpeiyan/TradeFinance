const observed = new Set();

function updateScrollAccess(table) {
  const overflowing = table.scrollWidth > table.clientWidth + 1;
  table.toggleAttribute('data-horizontal-scroll', overflowing);
  if (overflowing) {
    const title = table.closest('.panel')?.querySelector('.panel-heading h2')?.textContent;
    table.tabIndex = 0;
    table.setAttribute('role', 'region');
    table.setAttribute('aria-label', title ? `${title}，表格可横向滚动` : '表格可横向滚动');
  } else {
    table.removeAttribute('tabindex');
    table.removeAttribute('role');
    table.removeAttribute('aria-label');
  }
}

const observer = new ResizeObserver((entries) => {
  for (const { target } of entries) updateScrollAccess(target);
});

export function markScrollableTables(scope) {
  for (const table of observed) {
    if (!table.isConnected) {
      observer.unobserve(table);
      observed.delete(table);
    }
  }
  for (const table of scope.querySelectorAll('.table-wrap')) {
    updateScrollAccess(table);
    if (!observed.has(table)) {
      observer.observe(table);
      observed.add(table);
    }
  }
}
