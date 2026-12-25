/** Keep server order within each match group and never normalize resource identifiers. */
export function nameSuggestions(names: readonly string[], input: string) {
  const unique = [...new Set(names)];
  const query = input.toLocaleLowerCase();
  const rank = (name: string) => name === input ? 0 : name.toLocaleLowerCase().startsWith(query) ? 1 : 2;
  const matches = unique.filter(name => name.toLocaleLowerCase().includes(query)).sort((a, b) => rank(a) - rank(b));
  return [
    ...(input && !unique.includes(input) ? [{ value: input, label: '使用输入值：' + input }] : []),
    ...matches.map(value => ({ value, label: value })),
  ];
}
