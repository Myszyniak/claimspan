import { Fragment, type ReactNode } from 'react';

type Block =
  | { type: 'paragraph' | 'quote'; text: string }
  | { type: 'heading'; level: number; text: string }
  | { type: 'code'; language: string; text: string }
  | { type: 'list'; ordered: boolean; items: string[] }
  | { type: 'table'; header: string[]; rows: string[][] };

export function FormattedMessage({ content }: { content: string }) {
  return <div className="formatted-message">{blocks(content).map((block, index) => renderBlock(block, index))}</div>;
}

function renderBlock(block: Block, key: number): ReactNode {
  if (block.type === 'heading') {
    const children = inline(block.text);
    if (block.level === 1) return <h4 key={key}>{children}</h4>;
    if (block.level === 2) return <h5 key={key}>{children}</h5>;
    return <h6 key={key}>{children}</h6>;
  }
  if (block.type === 'code') return <pre key={key} title={block.language || 'Code'}><code>{block.text}</code></pre>;
  if (block.type === 'quote') return <blockquote key={key}>{inline(block.text)}</blockquote>;
  if (block.type === 'list') {
    const items = block.items.map((item, index) => <li key={index}>{inline(item)}</li>);
    return block.ordered ? <ol key={key}>{items}</ol> : <ul key={key}>{items}</ul>;
  }
  if (block.type === 'table') return <div className="message-table-wrap" key={key}><table><thead><tr>{block.header.map((cell, index) => <th key={index}>{inline(cell)}</th>)}</tr></thead><tbody>{block.rows.map((row, rowIndex) => <tr key={rowIndex}>{block.header.map((_, cellIndex) => <td key={cellIndex}>{inline(row[cellIndex] ?? '')}</td>)}</tr>)}</tbody></table></div>;
  return <p key={key}>{inline(block.text)}</p>;
}

function blocks(content: string): Block[] {
  const lines = content.replace(/\r\n?/g, '\n').split('\n');
  const result: Block[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (!line.trim()) { index++; continue; }
    const fence = line.match(/^\s*```\s*([^\s`]*)/);
    if (fence) {
      const code: string[] = []; index++;
      while (index < lines.length && !/^\s*```/.test(lines[index])) code.push(lines[index++]);
      if (index < lines.length) index++;
      result.push({ type: 'code', language: fence[1], text: code.join('\n') }); continue;
    }
    const heading = line.match(/^\s*(#{1,3})\s+(.+)$/);
    if (heading) { result.push({ type: 'heading', level: heading[1].length, text: heading[2].trim() }); index++; continue; }
    if (looksLikeTable(lines, index)) {
      const header = cells(line); index += 2; const rows: string[][] = [];
      while (index < lines.length && lines[index].includes('|') && lines[index].trim()) rows.push(cells(lines[index++]));
      result.push({ type: 'table', header, rows }); continue;
    }
    const bullet = line.match(/^\s*[-*+]\s+(.+)$/);
    const numbered = line.match(/^\s*\d+[.)]\s+(.+)$/);
    if (bullet || numbered) {
      const ordered = Boolean(numbered); const items: string[] = [];
      while (index < lines.length) {
        const match = ordered ? lines[index].match(/^\s*\d+[.)]\s+(.+)$/) : lines[index].match(/^\s*[-*+]\s+(.+)$/);
        if (!match) break; items.push(match[1].trim()); index++;
      }
      result.push({ type: 'list', ordered, items }); continue;
    }
    if (/^\s*>/.test(line)) {
      const quote: string[] = [];
      while (index < lines.length && /^\s*>/.test(lines[index])) quote.push(lines[index++].replace(/^\s*>\s?/, ''));
      result.push({ type: 'quote', text: quote.join(' ') }); continue;
    }
    const paragraph: string[] = [line.trim()]; index++;
    while (index < lines.length && lines[index].trim() && !isBlockStart(lines, index)) paragraph.push(lines[index++].trim());
    result.push({ type: 'paragraph', text: paragraph.join(' ') });
  }
  return result;
}

function isBlockStart(lines: string[], index: number): boolean {
  const line = lines[index];
  return /^\s*(```|#{1,3}\s|>|[-*+]\s|\d+[.)]\s)/.test(line) || looksLikeTable(lines, index);
}

function looksLikeTable(lines: string[], index: number): boolean {
  return Boolean(lines[index]?.includes('|') && /^\s*\|?\s*:?-{3,}/.test(lines[index + 1] ?? '') && (lines[index + 1]?.match(/-/g)?.length ?? 0) >= 3);
}

function cells(line: string): string[] {
  return line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((value) => value.trim());
}

function inline(text: string): ReactNode[] {
  const pattern = /(\*\*[^*\n]+\*\*|__[^_\n]+__|`[^`\n]+`|\[[^\]\n]+\]\(https?:\/\/[^\s)]+\)|https?:\/\/[^\s<>()]+|\bSEG-\d{1,12}\b|@[A-Za-z0-9][A-Za-z0-9_-]{1,63})/g;
  const nodes: ReactNode[] = []; let cursor = 0; let match: RegExpExecArray | null;
  while ((match = pattern.exec(text))) {
    if (match.index > cursor) nodes.push(text.slice(cursor, match.index));
    const token = match[0]; const key = `${match.index}-${token}`;
    if ((token.startsWith('**') && token.endsWith('**')) || (token.startsWith('__') && token.endsWith('__'))) nodes.push(<strong key={key}>{inline(token.slice(2, -2))}</strong>);
    else if (token.startsWith('`')) nodes.push(<code key={key}>{token.slice(1, -1)}</code>);
    else if (token.startsWith('[')) {
      const link = token.match(/^\[([^\]]+)\]\((https?:\/\/[^)]+)\)$/)!;
      nodes.push(<button type="button" className="message-link" title={link[2]} key={key} onClick={() => void window.claimspanApi.open(link[2])}>{link[1]}</button>);
    } else if (token.startsWith('http')) nodes.push(<button type="button" className="message-link" title={token} key={key} onClick={() => void window.claimspanApi.open(token)}>{token}</button>);
    else if (token.startsWith('SEG-')) nodes.push(<span className="message-reference" title="claimspan segment reference" key={key}>{token}</span>);
    else nodes.push(<span className="message-mention" title="Mention" key={key}>{token}</span>);
    cursor = match.index + token.length;
  }
  if (cursor < text.length) nodes.push(text.slice(cursor));
  return nodes.map((node, index) => <Fragment key={index}>{node}</Fragment>);
}
