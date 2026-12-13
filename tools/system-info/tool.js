'use strict';

const els = {
  refresh: document.getElementById('refresh'),
  sections: document.getElementById('sections'),
  stamp: document.getElementById('stamp'),
};

/** 把后端返回的行数组渲染成一个卡片，纯展示，不做换算。 */
function renderSection(title, rows) {
  const card = document.createElement('div');
  card.className = 'card';

  const heading = document.createElement('h2');
  heading.textContent = title;
  card.appendChild(heading);

  const list = document.createElement('dl');
  list.className = 'kv';

  for (const row of rows) {
    const dt = document.createElement('dt');
    dt.textContent = row.label;
    const dd = document.createElement('dd');
    dd.textContent = row.value === null || row.value === undefined ? '—' : String(row.value);
    if (row.hint) dd.title = row.hint;
    list.append(dt, dd);
  }

  card.appendChild(list);
  els.sections.appendChild(card);
}

function buildSections(data) {
  const sections = [];

  sections.push([
    '操作系统',
    [
      { label: '系统', value: data.os.system },
      { label: '版本', value: `${data.os.release} (${data.os.machine})` },
      { label: '内部版本', value: data.os.version },
      { label: '主机名', value: data.os.hostname },
    ],
  ]);

  sections.push([
    'Python 运行时',
    [
      { label: '版本', value: data.python.version },
      { label: '实现', value: data.python.implementation },
      { label: '进程 PID', value: data.python.pid },
      { label: '解释器路径', value: data.python.executable },
      { label: '默认编码', value: data.python.defaultEncoding },
      { label: '文件系统编码', value: data.python.filesystemEncoding },
    ],
  ]);

  const cpuRows = [
    { label: '逻辑核心数', value: data.hardware.cpuLogical },
    { label: '处理器', value: data.hardware.cpuModel },
  ];
  const memory = data.hardware.memory;
  if (memory) {
    cpuRows.push(
      { label: '内存总量', value: memory.total },
      { label: '可用内存', value: memory.available },
      { label: '占用率', value: memory.usedPercent },
    );
  } else {
    cpuRows.push({ label: '内存', value: '未安装 psutil，无法读取', hint: 'pip install psutil' });
  }
  sections.push(['硬件', cpuRows]);

  if (data.disk) {
    sections.push([
      '磁盘',
      [
        { label: '挂载点', value: data.disk.mount },
        { label: '总容量', value: data.disk.total },
        { label: '已用', value: `${data.disk.used}（${data.disk.usedPercent}）` },
        { label: '可用', value: data.disk.free },
      ],
    ]);
  }

  sections.push([
    '时间',
    [
      { label: '当前时间', value: data.time.now },
      { label: '时区', value: data.time.timezone },
      { label: 'Unix 时间戳', value: data.time.epoch },
    ],
  ]);

  return sections;
}

async function refresh() {
  els.refresh.disabled = true;
  els.sections.textContent = '';
  els.stamp.textContent = '采集中…';

  try {
    const data = await window.ToolBridge.call('sys.info', {});
    for (const [title, rows] of buildSections(data)) renderSection(title, rows);
    els.stamp.textContent = `已刷新 ${data.time.now}`;
  } catch (error) {
    els.stamp.textContent = `采集失败：${error.message}`;
  } finally {
    els.refresh.disabled = false;
  }
}

els.refresh.addEventListener('click', refresh);

window.ToolBridge.ready.then((tool) => {
  if (tool && tool.name) document.title = tool.name;
});

refresh();
