const form = document.querySelector('#meshForm');
const statusBox = document.querySelector('#status');
const resultBox = document.querySelector('#result');
const downloadLink = document.querySelector('#downloadLink');
const stats = document.querySelector('#stats');
const submitButton = document.querySelector('#submitButton');

function bindFileName(inputId, labelId) {
  const input = document.querySelector(inputId);
  const label = document.querySelector(labelId);
  input.addEventListener('change', () => {
    label.textContent = input.files[0]?.name || label.textContent;
  });
}

bindFileName('#original', '#originalName');
bindFileName('#depth', '#depthName');

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  resultBox.hidden = true;
  submitButton.disabled = true;
  statusBox.textContent = '正在上传并生成 GLB...';

  const data = new FormData(form);
  data.set('invertDepth', form.elements.invertDepth.checked ? 'true' : 'false');

  try {
    const response = await fetch('/api/generate', {
      method: 'POST',
      body: data,
    });
    const payload = await response.json();

    if (!response.ok) {
      throw new Error(payload.error || '生成失败');
    }

    statusBox.textContent = '生成完成';
    downloadLink.href = payload.downloadUrl;
    downloadLink.download = 'depth_face_simple.glb';
    stats.textContent = JSON.stringify(payload, null, 2);
    resultBox.hidden = false;
  } catch (error) {
    statusBox.textContent = error.message;
  } finally {
    submitButton.disabled = false;
  }
});
