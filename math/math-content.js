(() => {
  'use strict';

  const displayPattern = /\$\$(?:\\[\s\S]|[^\\])*?\$\$|\\\[(?:\\[\s\S]|[^\\])*?\\\]/;
  const inlineDelimiterPattern = /\\\((?:\\[\s\S]|[^\\])*?\\\)|\$(?!\$)(?:\\[^\n]|[^\\$\n])+?\$/;
  const inlinePattern = new RegExp(displayPattern.source + '|' + inlineDelimiterPattern.source);
  const blockPattern = new RegExp(`^ {0,3}(${displayPattern.source})[ \\t]*(?:\\n|$)`);
  let markdown;

  function mathToken(type, raw, formula) {
    const display = formula.startsWith('$$') || formula.startsWith('\\[');
    return { type, raw, formula, display };
  }

  function mathPlaceholder(token) {
    const formula = token.formula.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
    const tag = token.type === 'zhixuDisplayMath' ? 'div' : 'span';
    return '<' + tag + ' data-zhixu-math="' + (token.display ? 'display' : 'inline') + '">' + formula + '</' + tag + '>';
  }

  function parser() {
    markdown ??= new window.marked.Marked({ extensions: [
      {
        name: 'zhixuDisplayMath',
        level: 'block',
        start(source) { return source.search(/^ {0,3}(?:\$\$|\\\[)/m); },
        tokenizer(source) {
          const match = blockPattern.exec(source);
          if (match) return mathToken('zhixuDisplayMath', match[0], match[1]);
        },
        renderer: mathPlaceholder
      },
      {
        name: 'zhixuInlineMath',
        level: 'inline',
        start(source) { return source.search(inlinePattern); },
        tokenizer(source) {
          const match = inlinePattern.exec(source);
          if (match?.index === 0) return mathToken('zhixuInlineMath', match[0], match[0]);
        },
        renderer: mathPlaceholder
      }
    ] });
    return markdown;
  }

  function render(target, value, { summary = false, empty = '' } = {}) {
    const source = String(value ?? '');
    const canRenderMarkdown = Boolean(window.marked?.Marked && window.DOMPurify?.sanitize);
    target.classList.add('math-content');
    target.classList.toggle('math-content-plain', !canRenderMarkdown);
    target.classList.toggle('math-content-summary', summary);

    if (!source.trim() || !canRenderMarkdown) {
      target.textContent = source.trim() ? source : empty;
      return;
    }

    const options = { USE_PROFILES: { html: true }, RETURN_DOM_FRAGMENT: true };
    if (summary) options.FORBID_TAGS = ['a', 'img', 'input', 'button', 'select', 'textarea', 'details', 'summary'];
    const content = window.DOMPurify.sanitize(parser().parse(source), options);
    for (const formula of content.querySelectorAll('[data-zhixu-math]')) {
      if (!window.katex?.render) continue;
      // Preserve the complete TeX token until after Markdown parsing and HTML sanitization.
      const source = formula.textContent;
      const delimiterLength = source.startsWith('$$') || source.startsWith('\\') ? 2 : 1;
      window.katex.render(source.slice(delimiterLength, -delimiterLength), formula, {
        displayMode: formula.dataset.zhixuMath === 'display',
        throwOnError: false,
        trust: false,
        maxExpand: 1000,
        maxSize: 20
      });
    }
    if (summary && !content.textContent.trim()) target.textContent = empty;
    else target.replaceChildren(content);
  }

  window.zhixuMathContent = { render };
})();
