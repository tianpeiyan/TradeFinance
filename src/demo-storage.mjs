export const demoStorageKey = 'tradefinance.demo.state.v1';

export const beforeUpgradeKey = demoStorageKey + '.before-v5';

// Decoder messages can include property paths. Only the user-facing
// relationship error is suitable for both import and automatic recovery.
export function backupIssue(error) {
  if (error.userMessage && !/[a-zA-Z]|应为对象|应为列表|未知字段/.test(error.userMessage)) {
    return error.userMessage;
  }
  return '备份不完整、版本不兼容或单据关联有误。';
}

const statuses = {
  empty: { phase: 'empty', label: '尚无本地保存', detail: '完成一次业务操作后会自动保存。' },
  saving: { phase: 'saving', label: '保存中', detail: '请等待已保存后再关闭或刷新。' },
  saved: { phase: 'saved', label: '已保存', detail: '可在同一浏览器和站点重新打开。' },
  failed: { phase: 'failed', label: '保存失败', detail: '本页记录仍可继续查看。可重试保存，或由老板导出备份。' },
};

// Only one snapshot is encoded at a time. Skip a pending write if another
// operation has already changed the session while attachments were encoding.
export function createDemoStorage({ storage, prepare, replace, exportArchive, onStatus = () => {} }) {
  let status = statuses.empty;
  let revision = 0;
  let writing = false;
  let rejectedBackup = null;
  let originalBackup = null;
  let installedRevision = 0;

  function install({ candidate, archive, upgraded }, original) {
    const serialized = JSON.stringify(archive);
    let previous;
    let staged = false;
    try {
      if (upgraded) {
        previous = storage.getItem(beforeUpgradeKey);
        if (previous !== original) {
          storage.setItem(beforeUpgradeKey, original);
          staged = true;
        }
      }
      storage.setItem(demoStorageKey, serialized);
      if (upgraded) originalBackup = original;
    } catch (cause) {
      // The main key is still intact. Undo a staged side copy as well if
      // there was an earlier upgrade, e.g. a second import ran out of quota.
      if (staged) {
        if (previous === null) storage.removeItem?.(beforeUpgradeKey);
        else storage.setItem(beforeUpgradeKey, previous);
      }
      throw Object.assign(new Error('保存失败，未替换当前数据。', { cause }), { userMessage: '本地空间不足或无法写入。' });
    }
    installedRevision = ++revision;
    replace(candidate);
    rejectedBackup = null;
    status = statuses.saved;
  }

  function recoveryFailed(detail) {
    status = { phase: 'recovery-failed', label: '恢复失败', detail, hasRejectedBackup: rejectedBackup !== null };
  }

  function start() {
    let saved;
    try {
      saved = storage.getItem(demoStorageKey);
    } catch {
      recoveryFailed('无法读取本地保存。请导入有效备份或重置演示。');
      return;
    }
    if (saved === null) return;
    try {
      const prepared = prepare(JSON.parse(saved));
      if (prepared.upgraded) install(prepared, saved);
      else replace(prepared.candidate);
      status = statuses.saved;
    } catch (error) {
      const reason = error instanceof SyntaxError ? '本地保存的 JSON 已损坏。' : backupIssue(error);
      rejectedBackup = saved;
      recoveryFailed(reason + '请导入有效备份或重置演示。');
    }
  }

  function announce(phase) {
    status = statuses[phase];
    onStatus(status);
  }

  async function write() {
    let attempt;
    do {
      attempt = revision;
      if (attempt === installedRevision) break;
      let result;
      try {
        const serialized = JSON.stringify(await exportArchive());
        if (attempt !== revision) continue;
        storage.setItem(demoStorageKey, serialized);
        rejectedBackup = null;
        result = 'saved';
      } catch {
        result = 'failed';
      }
      if (attempt === revision) announce(result);
    } while (attempt !== revision);
    writing = false;
  }

  start();
  return {
    get status() { return { ...status }; },
    get rejectedBackup() { return rejectedBackup; },
    get originalBackup() {
      if (originalBackup !== null) return originalBackup;
      try {
        return storage.getItem(beforeUpgradeKey) ?? storage.getItem(demoStorageKey + '.before-v4') ??
          storage.getItem(demoStorageKey + '.before-v3') ?? storage.getItem(demoStorageKey + '.before-v2');
      } catch { return null; }
    },
    get revision() { return revision; },
    install(prepared, original) {
      install(prepared, original);
      onStatus(status);
    },
    schedule({ recovery = false } = {}) {
      if (status.phase === 'recovery-failed' && !recovery) return;
      revision += 1;
      if (writing) return;
      writing = true;
      announce('saving');
      queueMicrotask(() => void write());
    },
  };
}
