(offset) => {
    const textLimit = 8000;
    const ignored = 'script, style, template, noscript, [hidden], [aria-hidden="true"]';
    const pageText = () => {
        if (!document.body) return { text: '', truncated: false, nextOffset: null };
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        let skip = offset - 1;
        let remaining = textLimit;
        let seenText = false;
        let text = '';
        while (walker.nextNode()) {
            const node = walker.currentNode;
            if (node.parentElement?.closest(ignored)) continue;
            const words = node.textContent.trim().replace(/\s+/g, ' ');
            if (!words) continue;
            const segment = seenText ? ' ' + words : words;
            seenText = true;
            for (const character of segment) {
                if (skip > 0) {
                    skip--;
                    continue;
                }
                if (remaining === 0) {
                    return { text, truncated: true, nextOffset: offset + textLimit };
                }
                text += character;
                remaining--;
            }
        }
        return { text, truncated: false, nextOffset: null };
    };
    const { text, truncated, nextOffset } = pageText();
    const page = { offset, textLimit, truncated, nextOffset, text };
    if (offset !== 1) return page;

    const selectorFor = (element) => {
        const segments = [];
        for (let node = element; node.parentElement; node = node.parentElement) {
            const index = Array.prototype.indexOf.call(node.parentElement.children, node);
            segments.unshift(`${node.localName}:nth-child(${index + 1})`);
        }
        return ['html', ...segments].join(' > ');
    };
    const controls = Array.from(document.querySelectorAll(
        'a[href], button, input:not([type="hidden"]), textarea, select, [role="button"]'
    )).filter((element) => !element.closest(ignored));
    return {
        ...page,
        controls: controls.slice(0, 60).map((element) => ({
            tag: element.localName,
            label: (element.getAttribute('aria-label') || element.labels?.[0]?.textContent ||
                element.getAttribute('placeholder') || element.textContent ||
                element.getAttribute('name') || '').trim().slice(0, 150),
            selector: selectorFor(element),
            ...(element.localName === 'select' && {
                options: Array.from(element.options).slice(0, 30).map((option) => ({
                    value: option.value.slice(0, 200),
                    label: option.textContent.trim().slice(0, 150),
                })),
            }),
        })),
        remainingControls: Math.max(0, controls.length - 60),
    };
}
