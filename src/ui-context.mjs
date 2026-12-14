const position = (element) => ({ top: element.scrollTop, left: element.scrollLeft });

function linkIdentity(link) {
  const href = link.getAttribute('href');
  const details = link.textContent.trim();
  const matches = () => [...document.querySelectorAll('#main-content a[href]')]
    .filter((item) => item.getAttribute('href') === href && item.textContent.trim() === details);
  return { href, details, occurrence: matches().indexOf(link) };
}

export function captureContext(anchor) {
  const documentPosition = position(document.scrollingElement);
  const result = { documentPosition };
  if (anchor instanceof HTMLAnchorElement && anchor.closest('main')) {
    result.link = linkIdentity(anchor);
  } else if (anchor instanceof HTMLButtonElement && anchor.dataset.action) {
    result.button = { action: anchor.dataset.action, id: anchor.dataset.id, text: anchor.textContent.trim() };
  }
  if (result.link || result.button) {
    const containers = [];
    for (let parent = anchor.parentElement; parent && parent !== document.scrollingElement; parent = parent.parentElement) {
      containers.push(position(parent));
    }
    result.containers = containers;
    result.viewportTop = anchor.getBoundingClientRect().top;
  }
  return result;
}

function findAnchor(context) {
  if (context.link) {
    const { href, details, occurrence } = context.link;
    return [...document.querySelectorAll('#main-content a[href]')]
      .filter((item) => item.getAttribute('href') === href && item.textContent.trim() === details)[occurrence];
  }
  if (context.button) {
    const { action, id, text } = context.button;
    return [...document.querySelectorAll('button[data-action]')]
      .find((item) => item.dataset.action === action && item.dataset.id === id && item.textContent.trim() === text);
  }
}

export function restoreContext(context, explicitFocus) {
  const main = document.querySelector('main');
  if (!context) {
    window.scrollTo(0, 0);
    (explicitFocus ?? main).focus({ preventScroll: !explicitFocus });
    return explicitFocus ?? main;
  }
  const anchor = findAnchor(context);
  const focus = explicitFocus ?? anchor ?? main;
  for (let group = focus.closest('details'); group; group = group.parentElement?.closest('details')) group.open = true;
  focus.focus({ preventScroll: !explicitFocus });
  if (explicitFocus) return explicitFocus;
  if (anchor) {
    let parent = anchor.parentElement;
    for (const { top, left } of context.containers) {
      if (!parent || parent === document.scrollingElement) break;
      parent.scrollTo({ top, left, behavior: 'instant' });
      parent = parent.parentElement;
    }
  }
  window.scrollTo({ ...context.documentPosition, behavior: 'instant' });
  if (anchor) window.scrollBy({ top: anchor.getBoundingClientRect().top - context.viewportTop, behavior: 'instant' });
  return focus;
}

export function sourceReturnLabel(fromHash, targetHash) {
  const [, page, id] = fromHash.split('/');
  const [, targetPage, targetId] = targetHash.split('/');
  if (!id || !targetId || fromHash === targetHash) return '';
  if (page === 'settlement' && !id.startsWith('tax-') &&
    (targetPage !== 'settlement' || targetId.startsWith('tax-'))) return '返回本次结算';
  if (targetPage === page) return '';
  return {
    sales: '返回订单', purchasing: '返回采购合同详情', receivables: '返回结汇单详情',
    receipts: '返回收款单详情', payments: '返回付款详情', shipping: '返回出运单详情',
  }[page] ?? '';
}
