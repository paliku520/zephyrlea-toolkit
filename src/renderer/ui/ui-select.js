'use strict';

/**
 * 自绘下拉框（替代原生 <select>，原生弹层在 Windows 上无法跟随主题）。
 *
 * 用法：
 *   const select = window.UiSelect.create(document.getElementById('my-select'), {
 *     options: [{ value: '5', label: '5 分钟' }, ...],
 *     value: '5',
 *     onChange: (value, option) => { ... },   // 只有用户选择且值变化时才触发
 *   });
 *   select.setValue('15');   // 静默设置，不触发 onChange
 *   select.getValue();
 *
 * 结构：host 里放一个触发按钮 + 一个绝对定位的列表，host 自身 position: relative。
 * 交互：点击开合、方向键移动、Enter/Space 选中、Esc 关闭、点击外部关闭；
 * 空间不足时向上翻转（.flip），避免被窗口底部截断。
 */
(function () {
  /** 同一时刻只允许一个下拉展开。 */
  let openInstance = null;

  const CHEVRON =
    '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 4.5L6 8l3.5-3.5" /></svg>';

  function create(host, config) {
    if (!host) throw new Error('UiSelect.create: 缺少宿主元素');

    const options = [];
    let current = null;
    let activeIndex = -1;
    let isOpen = false;

    host.classList.add('ui-select');
    host.textContent = '';

    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = 'ui-select-trigger';
    trigger.setAttribute('role', 'combobox');
    trigger.setAttribute('aria-haspopup', 'listbox');
    trigger.setAttribute('aria-expanded', 'false');

    const valueText = document.createElement('span');
    valueText.className = 'ui-select-value';

    const arrow = document.createElement('span');
    arrow.className = 'ui-select-arrow';
    arrow.innerHTML = CHEVRON;

    trigger.append(valueText, arrow);

    const menu = document.createElement('ul');
    menu.className = 'ui-select-menu';
    menu.setAttribute('role', 'listbox');
    menu.tabIndex = -1;
    menu.hidden = true;

    host.append(trigger, menu);

    /* ---------------- 渲染 ---------------- */

    function paintValue() {
      const option = options.find((item) => item.value === current);
      valueText.textContent = option ? option.label : config.placeholder || '请选择';
      valueText.classList.toggle('is-placeholder', !option);
    }

    function paintOptions() {
      menu.textContent = '';
      options.forEach((option, index) => {
        const item = document.createElement('li');
        item.className = 'ui-select-option';
        item.setAttribute('role', 'option');
        item.dataset.value = option.value;
        item.setAttribute('aria-selected', String(option.value === current));
        item.classList.toggle('is-selected', option.value === current);
        item.classList.toggle('is-active', index === activeIndex);
        item.textContent = option.label;
        item.addEventListener('click', () => commit(option.value));
        item.addEventListener('mousemove', () => setActive(index, false));
        menu.appendChild(item);
      });
    }

    function setActive(index, scrollIntoView = true) {
      if (!options.length) return;
      activeIndex = Math.max(0, Math.min(options.length - 1, index));
      const items = [...menu.children];
      items.forEach((item, i) => item.classList.toggle('is-active', i === activeIndex));
      if (scrollIntoView && items[activeIndex]) {
        items[activeIndex].scrollIntoView({ block: 'nearest' });
      }
    }

    /* ---------------- 开合 ---------------- */

    function place() {
      // 先展开量高度，再决定朝上还是朝下
      menu.hidden = false;
      menu.classList.remove('flip');

      const rect = trigger.getBoundingClientRect();
      const height = menu.offsetHeight;
      const spaceBelow = window.innerHeight - rect.bottom;
      const spaceAbove = rect.top;
      menu.classList.toggle('flip', spaceBelow < height + 12 && spaceAbove > spaceBelow);
    }

    function open() {
      if (isOpen) return;
      if (openInstance && openInstance !== api) openInstance.close();

      isOpen = true;
      openInstance = api;
      host.classList.add('is-open');
      trigger.setAttribute('aria-expanded', 'true');

      const index = options.findIndex((option) => option.value === current);
      activeIndex = index >= 0 ? index : 0;
      paintOptions();
      place();
      setTimeout(() => setActive(activeIndex), 0);
      menu.focus({ preventScroll: true });
    }

    function close(focusTrigger = false) {
      if (!isOpen) return;
      isOpen = false;
      if (openInstance === api) openInstance = null;
      host.classList.remove('is-open');
      trigger.setAttribute('aria-expanded', 'false');
      menu.hidden = true;
      menu.classList.remove('flip');
      if (focusTrigger) trigger.focus({ preventScroll: true });
    }

    function commit(value) {
      const changed = value !== current;
      current = value;
      paintValue();
      close(true);
      if (changed && typeof config.onChange === 'function') {
        config.onChange(value, options.find((option) => option.value === value));
      }
    }

    /* ---------------- 事件 ---------------- */

    trigger.addEventListener('click', () => {
      if (isOpen) close();
      else open();
    });

    trigger.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        if (!isOpen) open();
      }
    });

    menu.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        setActive(activeIndex + 1);
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        setActive(activeIndex - 1);
      } else if (event.key === 'Home') {
        event.preventDefault();
        setActive(0);
      } else if (event.key === 'End') {
        event.preventDefault();
        setActive(options.length - 1);
      } else if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        const option = options[activeIndex];
        if (option) commit(option.value);
      } else if (event.key === 'Escape') {
        event.preventDefault();
        close(true);
      } else if (event.key === 'Tab') {
        close();
      }
    });

    const onDocumentPointerDown = (event) => {
      if (!host.contains(event.target)) close();
    };

    const onWindowBlur = () => close();

    const onResize = () => {
      if (isOpen) place();
    };

    document.addEventListener('mousedown', onDocumentPointerDown, true);
    document.addEventListener('touchstart', onDocumentPointerDown, true);
    window.addEventListener('blur', onWindowBlur);
    window.addEventListener('resize', onResize);

    /* ---------------- API ---------------- */

    const api = {
      element: host,

      getValue() {
        return current;
      },

      setValue(value) {
        current = value;
        paintValue();
        if (isOpen) {
          paintOptions();
          place();
        }
        return api;
      },

      setOptions(next) {
        options.length = 0;
        for (const item of next || []) {
          options.push({ value: String(item.value), label: String(item.label) });
        }
        if (!options.some((option) => option.value === current)) {
          current = options.length ? options[0].value : null;
        }
        paintValue();
        if (isOpen) {
          paintOptions();
          place();
        }
        return api;
      },

      open,
      close,

      destroy() {
        close();
        document.removeEventListener('mousedown', onDocumentPointerDown, true);
        document.removeEventListener('touchstart', onDocumentPointerDown, true);
        window.removeEventListener('blur', onWindowBlur);
        window.removeEventListener('resize', onResize);
        host.textContent = '';
        host.classList.remove('ui-select', 'is-open');
      },
    };

    api.setOptions(config.options || []);
    current = config.value !== undefined ? String(config.value) : current;
    paintValue();

    return api;
  }

  window.UiSelect = { create };
})();
