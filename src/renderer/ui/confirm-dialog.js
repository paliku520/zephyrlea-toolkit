'use strict';

/**
 * 主题化确认对话框（共享控件，封装原生 <dialog>）。
 *
 * 用法：页面先引入 confirm-dialog.css，再加载本脚本
 *   const ok = await window.ConfirmDialog.open({
 *     title: '分析较长音频？',
 *     message: '说明文字',
 *     confirmLabel: '继续分析', // 可省略，默认「确认」
 *     cancelLabel: '取消',      // 可省略，默认「取消」
 *   });
 *
 * 行为：
 *   - 原生 showModal() 居中显示：自动锁定焦点、Esc 视为取消、点击遮罩视为取消；
 *   - 确认按钮复用 tool-base.css 的 button.primary，取消按钮使用本控件样式；
 *   - 返回 Promise<boolean>：确认 true；取消 / Esc / 点遮罩 false。
 */

(function () {
  function open(options) {
    const opts = options || {};

    return new Promise((resolve) => {
      const dialog = document.createElement('dialog');
      dialog.className = 'ui-confirm';

      const title = document.createElement('h2');
      title.className = 'ui-confirm-title';
      title.textContent = opts.title || '请确认';

      const message = document.createElement('p');
      message.className = 'ui-confirm-message';
      message.textContent = opts.message || '';
      message.hidden = !message.textContent;

      const actions = document.createElement('div');
      actions.className = 'ui-confirm-actions';

      const cancel = document.createElement('button');
      cancel.type = 'button';
      cancel.className = 'ui-confirm-cancel';
      cancel.textContent = opts.cancelLabel || '取消';

      const confirm = document.createElement('button');
      confirm.type = 'button';
      confirm.className = 'primary';
      confirm.textContent = opts.confirmLabel || '确认';

      actions.append(cancel, confirm);
      dialog.append(title, message, actions);
      document.body.appendChild(dialog);

      let settled = false;
      function finish(value) {
        if (settled) return;
        settled = true;
        if (dialog.open && typeof dialog.close === 'function') dialog.close();
        dialog.remove();
        resolve(value);
      }

      cancel.addEventListener('click', () => finish(false));
      confirm.addEventListener('click', () => finish(true));

      // Esc 走原生 cancel 事件：统一收口并归还焦点
      dialog.addEventListener('cancel', (event) => {
        event.preventDefault();
        finish(false);
      });

      // 点遮罩关闭；点在弹层内部空白处不关闭
      dialog.addEventListener('click', (event) => {
        if (event.target !== dialog) return;
        const rect = dialog.getBoundingClientRect();
        const inside =
          event.clientX >= rect.left &&
          event.clientX <= rect.right &&
          event.clientY >= rect.top &&
          event.clientY <= rect.bottom;
        if (!inside) finish(false);
      });

      if (typeof dialog.showModal === 'function') {
        dialog.showModal();
      } else {
        dialog.setAttribute('open', '');
      }
      // 默认焦点落在更安全的「取消」上
      cancel.focus();
    });
  }

  window.ConfirmDialog = { open };
})();
