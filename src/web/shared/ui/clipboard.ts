export async function copyText(text: string) {
  if (navigator.clipboard?.writeText) return navigator.clipboard.writeText(text);
  const focused = document.activeElement;
  const input = document.createElement('textarea');
  input.className = 'json-copy-input';
  document.body.append(input);
  try {
    input.value = text; input.select();
    if (!document.execCommand('copy')) throw new Error('无法写入剪贴板');
  } finally {
    input.remove();
    if (focused instanceof HTMLElement) focused.focus({ preventScroll: true });
  }
}
