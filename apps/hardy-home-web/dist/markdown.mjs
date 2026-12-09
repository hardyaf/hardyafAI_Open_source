// Render supported Markdown with DOM text nodes. Raw HTML is ordinary text in chat.
export function safeLink(value) {
  try { const url = new URL(value); return ['https:', 'http:', 'mailto:'].includes(url.protocol) ? url.href : null; }
  catch { return null; }
}
const token = /(`[^`\n]+`|\*\*[^*\n]+\*\*|__[^_\n]+__|\*[^*\n]+\*|_[^_\n]+_|\[[^\]\n]+\]\([^\s)]+\)|https?:\/\/[^\s<>]+)/g;
function inline(parent, text) {
  let end = 0;
  for (const match of text.matchAll(token)) {
    parent.append(document.createTextNode(text.slice(end, match.index)));
    const value = match[0]; let node;
    if (value.startsWith('`')) { node = document.createElement('code'); node.textContent = value.slice(1, -1); }
    else if (value.startsWith('**') || value.startsWith('__')) { node = document.createElement('strong'); node.textContent = value.slice(2, -2); }
    else if (value.startsWith('*') || value.startsWith('_')) { node = document.createElement('em'); node.textContent = value.slice(1, -1); }
    else {
      const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(value);
      const href = safeLink(link?.[2] ?? value.replace(/[.,;!?]+$/, ''));
      node = document.createElement(href ? 'a' : 'span'); node.textContent = link?.[1] ?? value;
      if (href) { node.href = href; node.target = '_blank'; node.rel = 'noopener noreferrer'; }
    }
    parent.append(node); end = match.index + value.length;
  }
  parent.append(document.createTextNode(text.slice(end)));
}
const cells = line => line.trim().replace(/^\||\|$/g, '').split('|').map(s => s.trim());
const tableRule = line => /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(line);
export function renderMarkdown(text) {
  const root = document.createElement('div'); root.className = 'markdown';
  const lines = String(text).replaceAll('\r\n', '\n').split('\n');
  for (let i = 0; i < lines.length;) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    const fence = /^\s*(```+|~~~+)(.*)$/.exec(line);
    if (fence) {
      const pre = document.createElement('pre'), code = document.createElement('code'), content = [];
      i++; while (i < lines.length && !lines[i].trim().startsWith(fence[1])) content.push(lines[i++]);
      code.textContent = content.join('\n'); pre.append(code); root.append(pre); if (i < lines.length) i++; continue;
    }
    if (i + 1 < lines.length && line.includes('|') && tableRule(lines[i + 1])) {
      const wrap = document.createElement('div'); wrap.className = 'markdown-table'; const table = document.createElement('table');
      const addRow = (values, tag) => { const tr = document.createElement('tr'); for (const value of values) { const td = document.createElement(tag); inline(td, value); tr.append(td); } table.append(tr); };
      addRow(cells(line), 'th'); i += 2;
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) addRow(cells(lines[i++]), 'td');
      wrap.append(table); root.append(wrap); continue;
    }
    const heading = /^\s{0,3}(#{1,6})\s+(.*)$/.exec(line);
    if (heading) { const h = document.createElement('h' + heading[1].length); inline(h, heading[2].replace(/\s+#+$/, '')); root.append(h); i++; continue; }
    if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)) { root.append(document.createElement('hr')); i++; continue; }
    const list = /^\s*(?:([-+*])|(\d+)[.)])\s+(.*)$/.exec(line);
    if (list) {
      const ordered = Boolean(list[2]), ul = document.createElement(ordered ? 'ol' : 'ul');
      if (ordered) ul.start = Number(list[2]);
      while (i < lines.length) {
        const row = /^\s*(?:([-+*])|(\d+)[.)])\s+(.*)$/.exec(lines[i]);
        if (!row || Boolean(row[2]) !== ordered) break;
        const li = document.createElement('li'); inline(li, row[3].replace(/^\[([ xX])\]\s*/, (_, checked) => checked.trim() ? '☑ ' : '☐ ')); ul.append(li); i++;
      }
      root.append(ul); continue;
    }
    const quote = /^\s*>\s?(.*)$/.exec(line);
    if (quote) { const block = document.createElement('blockquote'); inline(block, quote[1]); root.append(block); i++; continue; }
    const paragraph = document.createElement('p'); inline(paragraph, line); root.append(paragraph); i++;
  }
  return root;
}
