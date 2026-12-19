'use strict';

/**
 * 数字输入框自绘步进器（替代系统原生 spinner）。
 *
 * 用法：页面引入 tool-base.css 后加载本脚本，页面里所有 <input type="number">
 * 会在加载时自动增强；之后动态插入的输入框调用
 *   window.NumberStepper.enhance(input)   或   window.NumberStepper.scan(root)
 *
 * 结构：
 *   <span class="number-stepper">
 *     <input type="number" ...>
 *     <span class="number-stepper-btns">
 *       <button class="number-stepper-btn" title="增加">▲</button>
 *       <button class="number-stepper-btn" title="减少">▼</button>
 *     </span>
 *   </span>
 *
 * 行为：
 *   - 读取输入框自己的 min / max / step，越界自动夹紧，到达边界时对应按钮置灰；
 *   - 点击一次走一步，按住 450ms 后每 60ms 连发；
 *   - 改完派发 input 与 change 事件，页面原有监听照常生效；
 *   - 按钮 tabindex=-1 且不抢焦点，键盘 ↑↓ 仍走原生行为。
 */

(function () {
  const NS = 'http://www.w3.org/2000/svg';
  const UP_PATH = 'M2 6.2 5.5 2.8 9 6.2';
  const DOWN_PATH = 'M2 3.8 5.5 7.2 9 3.8';
  const HOLD_DELAY = 450;
  const REPEAT_INTERVAL = 60;

  function chevron(path) {
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 11 10');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    const line = document.createElementNS(NS, 'path');
    line.setAttribute('d', path);
    svg.appendChild(line);
    return svg;
  }

  function parseNumber(value, fallback) {
    const number = Number.parseFloat(value);
    return Number.isFinite(number) ? number : fallback;
  }

  function decimals(text) {
    const dot = String(text).indexOf('.');
    return dot === -1 ? 0 : String(text).length - dot - 1;
  }

  function readBounds(input) {
    return {
      min: input.min === '' ? null : parseNumber(input.min, null),
      max: input.max === '' ? null : parseNumber(input.max, null),
      step: Math.abs(parseNumber(input.step, 1)) || 1,
    };
  }

  function enhance(input) {
    if (!input || input.dataset.stepper === '1' || input.closest('.number-stepper')) return null;

    const wrapper = document.createElement('span');
    wrapper.className = 'number-stepper';
    input.parentNode.insertBefore(wrapper, input);
    wrapper.appendChild(input);
    input.dataset.stepper = '1';

    const group = document.createElement('span');
    group.className = 'number-stepper-btns';

    const up = document.createElement('button');
    up.type = 'button';
    up.className = 'number-stepper-btn';
    up.tabIndex = -1;
    up.title = '增加';
    up.setAttribute('aria-label', '增加');
    up.appendChild(chevron(UP_PATH));

    const down = document.createElement('button');
    down.type = 'button';
    down.className = 'number-stepper-btn';
    down.tabIndex = -1;
    down.title = '减少';
    down.setAttribute('aria-label', '减少');
    down.appendChild(chevron(DOWN_PATH));

    group.append(up, down);
    wrapper.appendChild(group);

    function currentValue() {
      const parsed = parseNumber(input.value, null);
      if (parsed !== null) return parsed;
      const { min } = readBounds(input);
      return min === null ? 0 : min;
    }

    function syncDisabled() {
      const { min, max } = readBounds(input);
      const locked = input.disabled || input.readOnly;
      const value = parseNumber(input.value, null);
      up.disabled = locked || (max !== null && value !== null && value >= max);
      down.disabled = locked || (min !== null && value !== null && value <= min);
    }

    function apply(direction) {
      if (input.disabled || input.readOnly) return;
      const { min, max, step } = readBounds(input);

      let next = currentValue() + direction * step;
      if (min !== null) next = Math.max(min, next);
      if (max !== null) next = Math.min(max, next);

      // 按 step / min 的小数位取整，避免 0.1 + 0.2 这类浮点尾巴
      const precision = Math.min(6, Math.max(decimals(step), decimals(min ?? 0)));
      const text = String(Number(next.toFixed(precision)));

      if (input.value !== text) {
        input.value = text;
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
      }
      syncDisabled();
    }

    let holdTimer = null;
    let repeatTimer = null;

    function stopRepeat() {
      clearTimeout(holdTimer);
      clearInterval(repeatTimer);
      holdTimer = null;
      repeatTimer = null;
    }

    function bind(button, direction) {
      // 按下按钮不抢走输入框焦点，方便按完继续用键盘输入
      button.addEventListener('mousedown', (event) => event.preventDefault());

      button.addEventListener('pointerdown', (event) => {
        if (event.button !== 0) return;
        stopRepeat();
        apply(direction);
        holdTimer = setTimeout(() => {
          repeatTimer = setInterval(() => apply(direction), REPEAT_INTERVAL);
        }, HOLD_DELAY);
      });

      // 键盘 Enter / Space 触发的 click 没有指针事件，单独补上
      button.addEventListener('click', (event) => {
        if (event.detail === 0) apply(direction);
      });

      for (const type of ['pointerup', 'pointerleave', 'pointercancel', 'blur']) {
        button.addEventListener(type, stopRepeat);
      }
    }

    bind(up, 1);
    bind(down, -1);

    input.addEventListener('input', syncDisabled);
    input.addEventListener('change', syncDisabled);
    syncDisabled();

    return wrapper;
  }

  function scan(root) {
    const scope = root || document;
    for (const input of scope.querySelectorAll('input[type="number"]')) enhance(input);
  }

  window.NumberStepper = { enhance, scan };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => scan());
  } else {
    scan();
  }
})();
