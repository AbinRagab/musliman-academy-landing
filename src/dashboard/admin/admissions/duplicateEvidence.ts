/** Evidence as one phrase: in English only the first item keeps its capital ("Same WhatsApp number, same name"). */
export function evidenceText(items: string[], language: string) {
  if (language !== 'en') return items.join('، ');
  return items.map((item, index) => (index ? item.charAt(0).toLowerCase() + item.slice(1) : item)).join(', ');
}
