export function feedback(expected: string, input: string, composing = false) {
  if (composing) return { kind: 'progress', message: '正在输入…' };
  if (!input) return { kind: 'progress', message: '请完整输入，区分大小写和空格' };
  if (input === expected) return { kind: 'ok', message: '完全匹配' };
  const target = Array.from(expected), current = Array.from(input);
  if (expected.startsWith(input)) return { kind: 'progress', message: '已匹配 ' + current.length + ' / ' + target.length + ' 个字符' };
  if (input.trimEnd() === expected) return { kind: 'bad', message: '末尾存在多余空格' };
  if (input.trimStart() === expected) return { kind: 'bad', message: '开头存在多余空格' };
  const i = current.findIndex((v,index) => target[index] !== v);
  const error = i >= target.length ? '存在多余字符' : current[i].toLowerCase() === target[i].toLowerCase()
    ? '大小写不匹配' : /\s/.test(current[i]) ? '存在多余空格' : '字符不匹配';
  return { kind: 'bad', message: '第 ' + (i + 1) + ' 位' + error };
}
