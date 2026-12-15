/* global document, location, history, localStorage, navigator, window */
// The launcher passes a profile identity in a fragment. It never reaches HTTP.
const key = 'tradefinance.portable.profile';
const ledger = 'tradefinance.demo.state.v1';
const start = location.hash.match(/^#(init|open)-((book|test|restore)-[0-9a-f]{32})$/);
const captions = { book: '单机试用', test: '合成测试', restore: '隔离恢复' };

function stop(message) {
  const text = document.createElement('p');
  text.style.cssText = 'margin:10vh auto;max-width:32em;padding:2em;background:white;font-size:18px';
  text.textContent = message;
  document.body.replaceChildren(text);
}

function checkProfile() {
  let id = localStorage.getItem(key);
  if (start) {
    if (start[1] === 'init' && !id && localStorage.getItem(ledger) === null) {
      localStorage.setItem(key, start[2]);
      id = localStorage.getItem(key);
    }
    if (id !== start[2]) throw new Error();
    history.replaceState(null, '', '/');
  }
  return captions[id?.split('-')[0]] || '非快捷方式入口 · 仅供测试';
}

function protect(caption) {
  // Preserve the original export, validation and recovery paths.
  const blocked = '[data-action="load-demo"],[data-action="reset"]';
  document.addEventListener('click', event => {
    if (event.target.closest(blocked) || (event.target.closest('[data-action="import-demo"]') &&
        !window.confirm('导入成功将替换本配置中的全部记录和附件。请先导出备份，在空白隔离配置核对。确定继续吗？'))) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  }, true);
  const style = document.createElement('style');
  style.textContent = `
    .toolbox, [data-demo-management] > section:first-of-type, [data-demo-management] > p:first-child,
    ${blocked} { display:none !important }
    .sidebar-footer { font-size:0 }
    .sidebar-footer::after { content:"${caption}"; font-size:13px }
    [data-demo-management]::before { content:"恢复将替换当前全部记录和附件，请先导出备份。"; color:#913a0f }
  `;
  document.head.append(style);
}

async function enter(lock) {
  if (!lock) return stop('工作台已打开，请返回原窗口继续。若已关闭原窗口，请重新双击桌面快捷方式。');
  try {
    protect(checkProfile());
  } catch {
    return stop('无法确认原浏览器配置，已停止打开账本。请联系交付人员检查原入口和本地数据。');
  }
  await import('./APP_BUNDLE');
  // Hold the exclusive lock until this document is destroyed.
  await new Promise(() => {});
}

if (navigator.locks) {
  navigator.locks.request('tradefinance.portable', { ifAvailable: true }, enter)
    .catch(() => stop('工作台加载失败，请保留本地数据并联系交付人员。'));
} else {
  stop('浏览器无法锁定工作台，请联系交付人员检查原浏览器。');
}
