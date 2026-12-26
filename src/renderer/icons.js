'use strict';

/**
 * 内联 SVG 图标表。
 *
 * 为什么要内联而不是图片：图标用 currentColor 描边，能自动跟随深/浅主题
 * 与选中态，不需要为两套主题各准备一份图片，也不产生额外文件请求。
 *
 * 用法：
 *   const svg = window.Icons.create('home', 16);   // 返回 <svg>，未知名称返回 null
 *   navIcon.appendChild(svg);
 *
 * 新增图标：在 ICONS 里加一条，元素是 [标签, 属性] 的数组即可。
 */

(function () {
  const NS = 'http://www.w3.org/2000/svg';

  const ICONS = {
    // 房子
    home: [
      ['path', { d: 'M3.5 10.9 12 3.9l8.5 7' }],
      ['path', { d: 'M5.9 9.6v10.6h12.2V9.6' }],
      ['path', { d: 'M9.9 20.2v-5.2h4.2v5.2' }],
    ],

    // 三条滑杆
    sliders: [
      ['path', { d: 'M3.6 6.6h8.3' }],
      ['circle', { cx: '15.2', cy: '6.6', r: '2.3' }],
      ['path', { d: 'M17.5 6.6h3' }],
      ['path', { d: 'M3.6 12h2.6' }],
      ['circle', { cx: '9.5', cy: '12', r: '2.3' }],
      ['path', { d: 'M11.8 12h8.7' }],
      ['path', { d: 'M3.6 17.4h8.3' }],
      ['circle', { cx: '15.2', cy: '17.4', r: '2.3' }],
      ['path', { d: 'M17.5 17.4h3' }],
    ],

    // 双八分音符（BPM / 音频）
    music: [
      ['path', { d: 'M9.4 16.6V5.6l7.8-1.7v10.4' }],
      ['circle', { cx: '6.8', cy: '16.8', r: '2.6' }],
      ['circle', { cx: '14.6', cy: '15.1', r: '2.6' }],
    ],

    // 字幕框（歌词 / 字幕编辑）
    captions: [
      ['rect', { x: '3.5', y: '5.5', width: '17', height: '13', rx: '2.4' }],
      ['path', { d: 'M7 11.2h4.3' }],
      ['path', { d: 'M13.7 11.2h3.3' }],
      ['path', { d: 'M7 14.6h2.4' }],
      ['path', { d: 'M11.8 14.6h5.2' }],
    ],

    // 芯片（系统服务）
    cpu: [
      ['rect', { x: '7', y: '7', width: '10', height: '10', rx: '2' }],
      ['rect', { x: '10.6', y: '10.6', width: '2.8', height: '2.8', rx: '0.6' }],
      ['path', { d: 'M10 7V4.2' }],
      ['path', { d: 'M14 7V4.2' }],
      ['path', { d: 'M10 19.8V17' }],
      ['path', { d: 'M14 19.8V17' }],
      ['path', { d: 'M7 10H4.2' }],
      ['path', { d: 'M7 14H4.2' }],
      ['path', { d: 'M19.8 10H17' }],
      ['path', { d: 'M19.8 14H17' }],
    ],
  };

  const STROKE = {
    fill: 'none',
    stroke: 'currentColor',
    'stroke-width': '1.7',
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
  };

  function create(name, size = 18) {
    const definition = ICONS[name];
    if (!definition) return null;

    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', String(size));
    svg.setAttribute('height', String(size));
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    for (const [key, value] of Object.entries(STROKE)) svg.setAttribute(key, value);

    for (const [tag, attrs] of definition) {
      const el = document.createElementNS(NS, tag);
      for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, String(value));
      svg.appendChild(el);
    }
    return svg;
  }

  window.Icons = {
    create,
    has: (name) => Boolean(ICONS[name]),
    names: () => Object.keys(ICONS),
  };
})();
