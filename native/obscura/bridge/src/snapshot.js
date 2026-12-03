(() => {
    const ignored = 'script, style, template, noscript, [hidden], [aria-hidden="true"]';
    const pageText = () => {
        if (!document.body) return '';
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        let text = '';
        while (text.length < 8000 && walker.nextNode()) {
            const node = walker.currentNode;
            if (node.parentElement?.closest(ignored)) continue;
            const words = node.textContent.trim().replace(/\s+/g, ' ');
            if (words) text += (text ? ' ' : '') + words;
        }
        return text.slice(0, 8000);
    };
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
        text: pageText(),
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
})()
