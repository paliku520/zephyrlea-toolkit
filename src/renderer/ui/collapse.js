'use strict';

/**
 * 可折叠小节（disclosure）：给已有静态结构的「标题行 + 内容区」补上开合交互。
 *
 * 用法：
 *   <section class="ui-collapse" id="my-group">
 *     <button class="ui-collapse-toggle" type="button" aria-expanded="false" aria-controls="my-group-body">
 *       <span class="ui-collapse-chevron" aria-hidden="true"></span>
 *       <span class="ui-collapse-title">分组名</span>
 *       <span class="ui-collapse-hint">一句话摘要</span>
 *     </button>
 *     <div class="ui-collapse-body" id="my-group-body" hidden>…内容…</div>
 *   </section>
 *
 *   const collapse = window.UiCollapse.create(document.getElementById('my-group'), {
 *     open: false,
 *     onChange: (open) => { ... },   // 用户切换或 API 改变后触发
 *   });
 *   collapse.open() / collapse.close() / collapse.toggle() / collapse.setOpen(true);
 *   collapse.isOpen();
 *
 * 约定：HTML 负责结构与初始 hidden，脚本只维护 aria-expanded、.is-open 与 hidden；
 * 层级由页面自己组合（.ui-collapse 可以嵌套），各实例互相独立。
 */
(function () {
  function create(host, config = {}) {
    if (!host) throw new Error('UiCollapse.create: 缺少宿主元素');

    const toggle = host.querySelector(':scope > .ui-collapse-toggle');
    const body = host.querySelector(':scope > .ui-collapse-body');
    if (!toggle || !body) {
      throw new Error('UiCollapse.create: 宿主缺少直接子元素 .ui-collapse-toggle / .ui-collapse-body');
    }

    // 补全无障碍关联：没有 id 时自动分配一个，保证 aria-controls 可解析
    if (!body.id) body.id = `ui-collapse-${Math.random().toString(36).slice(2, 8)}`;
    toggle.setAttribute('aria-controls', body.id);
    toggle.setAttribute('aria-expanded', String(!body.hidden));

    function setOpen(open, { silent = false } = {}) {
      const next = Boolean(open);
      const changed = body.hidden === next;
      body.hidden = !next;
      toggle.setAttribute('aria-expanded', String(next));
      host.classList.toggle('is-open', next);
      if (!silent && changed && typeof config.onChange === 'function') {
        config.onChange(next);
      }
      return next;
    }

    const onToggle = () => setOpen(body.hidden);
    toggle.addEventListener('click', onToggle);

    setOpen(config.open !== undefined ? config.open : !body.hidden, { silent: true });

    const api = {
      element: host,
      toggle,
      body,

      isOpen() {
        return !body.hidden;
      },

      setOpen,

      open() {
        return setOpen(true);
      },

      close() {
        return setOpen(false);
      },

      toggle() {
        return setOpen(body.hidden);
      },

      destroy() {
        toggle.removeEventListener('click', onToggle);
        host.classList.remove('is-open');
      },
    };

    return api;
  }

  window.UiCollapse = { create };
})();
