'use strict';

const els = {
  name: document.getElementById('name'),
  send: document.getElementById('send'),
  output: document.getElementById('output'),
  meta: document.getElementById('meta'),
};

async function greet() {
  els.send.disabled = true;
  els.output.textContent = '调用中…';
  els.meta.textContent = '';

  try {
    const result = await window.ToolBridge.call('hello.greet', { name: els.name.value });
    els.output.textContent = result.message;
    els.meta.textContent = `Python ${result.python} · pid ${result.pid} · ${result.timestamp}`;
  } catch (error) {
    els.output.textContent = `调用失败：${error.message}`;
  } finally {
    els.send.disabled = false;
  }
}

els.send.addEventListener('click', greet);
els.name.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') greet();
});

window.ToolBridge.ready.then((tool) => {
  if (tool && tool.name) document.title = tool.name;
});

greet();
