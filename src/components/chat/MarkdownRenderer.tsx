import React, { useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { useLanguage } from '../../context/LanguageContext';

interface MarkdownRendererProps {
  content: string;
}

function isSafeUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl, 'https://example.invalid');
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function renderInline(text: string, keyPrefix: string): React.ReactNode[] {
  const tokens: React.ReactNode[] = [];
  // Safe tokenization for inline code, bold, italic, and markdown links
  const pattern = /(`[^`]+`|\*\*[^*]+\*\*|_[^_]+_|\[[^\]]+\]\([^)]+\))/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let idx = 0;

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      tokens.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    const key = `${keyPrefix}_${idx++}`;

    if (token.startsWith('`') && token.endsWith('`')) {
      tokens.push(
        <code
          key={key}
          className="px-1.5 py-0.5 rounded bg-slate-100 text-[#00875A] font-mono text-[12px] border border-slate-200"
        >
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith('**') && token.endsWith('**')) {
      const inner = token.slice(2, -2);
      const innerParts = inner.split(/(`[^`]+`)/g).map((part, pIdx) =>
        part.startsWith('`') && part.endsWith('`') ? (
          <code
            key={`${key}_c_${pIdx}`}
            className="px-1.5 py-0.5 rounded bg-slate-100 text-[#00875A] font-mono text-[12px] border border-slate-200 font-normal"
          >
            {part.slice(1, -1)}
          </code>
        ) : (
          part
        ),
      );
      tokens.push(
        <strong key={key} className="font-semibold text-slate-900">
          {innerParts}
        </strong>,
      );
    } else if (token.startsWith('_') && token.endsWith('_')) {
      tokens.push(
        <em key={key} className="italic text-slate-600">
          {token.slice(1, -1)}
        </em>,
      );
    } else if (token.startsWith('[')) {
      const m = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(token);
      if (m && isSafeUrl(m[2])) {
        tokens.push(
          <a
            key={key}
            href={m[2]}
            target="_blank"
            rel="noopener noreferrer"
            className="text-[#00875A] hover:text-[#00A971] underline underline-offset-2"
          >
            {m[1]}
          </a>,
        );
      } else {
        tokens.push(token);
      }
    }
    lastIndex = match.index + token.length;
  }

  if (lastIndex < text.length) {
    tokens.push(text.slice(lastIndex));
  }
  return tokens;
}

const CodeBlock: React.FC<{ language: string; code: string }> = ({ language, code }) => {
  const { language: uiLang } = useLanguage();
  const isZh = uiLang === 'zh';
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // ignore clipboard permission failure in restricted headless envs
    }
  };

  return (
    <div className="my-3 rounded-lg border border-slate-200 bg-[#14171C] overflow-hidden">
      <div className="flex items-center justify-between px-3 py-1.5 border-b border-[#232830] bg-[#1C2128] text-[11px] text-slate-400">
        <span className="font-mono">{language || 'text'}</span>
        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex items-center gap-1 text-slate-300 hover:text-white transition-colors"
        >
          {copied ? <Check className="w-3.5 h-3.5 text-[#00A971]" /> : <Copy className="w-3.5 h-3.5" />}
          <span>{copied ? (isZh ? '已复制' : 'Copied') : (isZh ? '复制' : 'Copy')}</span>
        </button>
      </div>
      <pre className="p-3 overflow-x-auto text-xs font-mono text-slate-100 leading-relaxed">
        <code>{code}</code>
      </pre>
    </div>
  );
};

export const MarkdownRenderer: React.FC<MarkdownRendererProps> = ({ content }) => {
  const lines = (content || '').replace(/\r\n/g, '\n').split('\n');
  const blocks: React.ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // 1. Fenced code block
    if (line.trim().startsWith('```')) {
      const lang = line.trim().slice(3).trim();
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i++;
      }
      i++; // skip closing ```
      blocks.push(<CodeBlock key={`code_${i}`} language={lang} code={codeLines.join('\n')} />);
      continue;
    }

    // 2. Markdown table (line with pipes followed by | --- | separator)
    if (line.includes('|') && i + 1 < lines.length && /^\s*\|?[\s:-]+\|/.test(lines[i + 1])) {
      const parseRow = (r: string) =>
        r
          .trim()
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((c) => c.trim());

      const headers = parseRow(line);
      i += 2; // skip header + divider
      const rows: string[][] = [];
      while (i < lines.length && lines[i].includes('|') && lines[i].trim() !== '') {
        rows.push(parseRow(lines[i]));
        i++;
      }

      blocks.push(
        <div key={`tbl_${i}`} className="my-3 overflow-x-auto rounded-lg border border-slate-200">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200">
                {headers.map((h, hIdx) => (
                  <th key={hIdx} className="px-3 py-2 font-semibold text-slate-800 whitespace-nowrap">
                    {renderInline(h, `th_${i}_${hIdx}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 bg-white">
              {rows.map((row, rIdx) => (
                <tr key={rIdx} className="hover:bg-slate-50">
                  {row.map((cell, cIdx) => (
                    <td key={cIdx} className="px-3 py-2 text-slate-700 tabular-nums">
                      {renderInline(cell, `td_${i}_${rIdx}_${cIdx}`)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }

    // 3. Headings
    const headingMatch = /^(#{1,3})\s+(.+)$/.exec(line);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const cls =
        level === 1
          ? 'text-base font-bold text-slate-900 mt-3 mb-1.5'
          : level === 2
          ? 'text-sm font-semibold text-slate-900 mt-3 mb-1'
          : 'text-[13px] font-semibold text-slate-800 mt-2.5 mb-1';
      blocks.push(
        <div key={`h_${i}`} className={cls}>
          {renderInline(headingMatch[2], `h_${i}`)}
        </div>,
      );
      i++;
      continue;
    }

    // 4. Blockquote
    if (line.trim().startsWith('> ')) {
      blocks.push(
        <blockquote
          key={`bq_${i}`}
          className="my-2 px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 text-xs text-slate-700"
        >
          {renderInline(line.trim().slice(2), `bq_${i}`)}
        </blockquote>,
      );
      i++;
      continue;
    }

    // 5. Unordered or ordered list
    if (/^\s*([-*]|\d+\.)\s+/.test(line)) {
      const isOrdered = /^\s*\d+\./.test(line);
      const listItems: string[] = [];
      while (i < lines.length && /^\s*([-*]|\d+\.)\s+/.test(lines[i])) {
        listItems.push(lines[i].replace(/^\s*([-*]|\d+\.)\s+/, ''));
        i++;
      }
      const ListTag = isOrdered ? 'ol' : 'ul';
      blocks.push(
        <ListTag
          key={`list_${i}`}
          className={`my-2 space-y-1 pl-5 text-sm text-slate-700 ${isOrdered ? 'list-decimal' : 'list-disc'}`}
        >
          {listItems.map((item, idx) => (
            <li key={idx} className="leading-relaxed">
              {renderInline(item, `li_${i}_${idx}`)}
            </li>
          ))}
        </ListTag>,
      );
      continue;
    }

    // 6. Blank line
    if (line.trim() === '') {
      i++;
      continue;
    }

    // 7. Paragraph
    blocks.push(
      <p key={`p_${i}`} className="text-sm text-slate-700 leading-relaxed my-1.5 break-words">
        {renderInline(line, `p_${i}`)}
      </p>,
    );
    i++;
  }

  return <div className="space-y-0.5 break-words">{blocks}</div>;
};
