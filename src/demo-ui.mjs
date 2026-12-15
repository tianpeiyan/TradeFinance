import { backupIssue } from './demo-storage.mjs';
import { demoManagement, selectTeachingStages, teachingCard } from './teaching-views.mjs';
import { e } from './view-components.mjs';

const needsAttention = (status) => ['failed', 'recovery-failed'].includes(status.phase);

export function demoControls(status, owner) {
  return `<div class="demo-save" data-save-phase="${e(status.phase)}">
    <span class="demo-save-status" role="status" data-testid="demo-save-status" title="${e(status.detail)}">${e(status.label)}</span>
    <button type="button" class="button quiet" data-action="retry-demo"${status.phase === 'failed' ? '' : ' hidden'}>重试保存</button>
    ${owner && status.hasRejectedBackup ? '<button type="button" class="button quiet" data-action="download-rejected-demo">下载原始本地备份</button>' : ''}
  </div>
  <p class="demo-save-detail" data-save-detail role="alert"${needsAttention(status) ? '' : ' hidden'}>${e(status.detail)}</p>`;
}

export function updateDemoSaveStatus(app, status) {
  const control = app.querySelector('[data-save-phase]');
  if (!control) return;
  const label = control.querySelector('[role="status"]');
  control.dataset.savePhase = status.phase;
  label.textContent = status.label;
  label.title = status.detail;
  control.querySelector('[data-action="retry-demo"]').hidden = status.phase !== 'failed';
  const rejected = control.querySelector('[data-action="download-rejected-demo"]');
  if (rejected) rejected.hidden = !status.hasRejectedBackup;
  const detail = app.querySelector('[data-save-detail]');
  detail.hidden = !needsAttention(status);
  detail.textContent = status.detail;
}

export function createDemoUi(session, { openDialog, downloadFile, finishReplacement }) {
  const scenarios = session.listTeachingScenarios();

  async function useManagement(button, task) {
    const pane = button.closest('[data-demo-management]');
    const controls = pane.querySelectorAll('select, input, button');
    const alert = pane.querySelector('[role="alert"]');
    alert.hidden = true;
    for (const control of controls) control.disabled = true;
    pane.setAttribute('aria-busy', 'true');
    try {
      await task(pane);
    } catch (error) {
      if (pane.closest('dialog')?.open) {
        alert.textContent = error.userMessage ?? error.message;
        alert.hidden = false;
        alert.focus();
      }
    } finally {
      for (const control of controls) control.disabled = false;
      pane.removeAttribute('aria-busy');
      if (pane.closest('dialog')?.open && alert.hidden) button.focus();
    }
  }

  return {
    change(control) {
      if (control.matches('[data-demo-scenario]')) selectTeachingStages(control, scenarios);
    },
    actions: {
      'manage-demo'() {
        if (session.role === 'owner') openDialog('演示数据', demoManagement(scenarios, session.getTeachingStage()) +
          (session.getOriginalDemoBackup() ? '<button type="button" class="button quiet" data-action="download-upgrade-original">下载升级前备份</button>' : ''));
      },
      'view-teaching-card'() {
        openDialog('教学任务卡', teachingCard(session, scenarios));
      },
      'retry-demo'() { session.retryDemoSave(); },
      'download-upgrade-original'() {
        const original = session.getOriginalDemoBackup();
        if (original) downloadFile(new File([original], 'trade-finance-before-upgrade.json', { type: 'application/json' }));
      },
      'download-rejected-demo'() {
        const backup = session.getRejectedDemoBackup();
        if (backup !== null) {
          downloadFile(new File([backup], 'trade-finance-original-backup.json', { type: 'application/json' }));
        }
      },
      'export-demo'(button) {
        return useManagement(button, async () => {
          const archive = await session.exportDemoState();
          const date = archive.exportedAt.slice(0, 10);
          downloadFile(new File([JSON.stringify(archive, null, 2)], 'trade-finance-demo-' + date + '.json', { type: 'application/json' }));
        });
      },
      'import-demo'(button) {
        return useManagement(button, async (pane) => {
          const file = pane.querySelector('#demo-backup').files[0];
          if (!file) throw new Error('请选择要导入的演示备份文件。');
          let archive, raw;
          try {
            raw = await file.text();
            archive = JSON.parse(raw);
          } catch {
            throw new Error('导入失败，无法读取有效的 JSON 备份。');
          }
          if (!pane.closest('dialog')?.open) return;
          try {
            await session.importDemoState(archive, raw);
          } catch (error) {
            throw new Error(backupIssue(error) + '当前记录未改变，请选择有效备份。', { cause: error });
          }
          finishReplacement('已恢复备份，可继续办理业务。');
        });
      },
      'load-demo'(button) {
        return useManagement(button, async (pane) => {
          const scenarioId = pane.querySelector('[data-demo-scenario]').value;
          const stage = pane.querySelector('[data-demo-stage]').value;
          await session.loadTeachingScenario({ scenarioId, stage });
          finishReplacement('已载入样例。可打开教学任务卡查看步骤。');
        });
      },
    },
  };
}
