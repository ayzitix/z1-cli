({ action, selector, value }) => {
    const matches = document.querySelectorAll(selector);
    if (matches.length !== 1) return 'The selector must match exactly one element.';
    const element = matches[0];
    if (element.disabled) return 'The element is disabled.';
    if (action === 'click') {
        element.click();
        return true;
    }
    if (action === 'select') {
        if (element.localName !== 'select') return 'The element must be a select.';
        if (!Array.from(element.options).some((option) => option.value === value && !option.disabled)) {
            return 'The select has no enabled option with that value.';
        }
        element.value = value;
    } else {
        const editableInput = element.localName === 'input' &&
            ['text', 'search', 'email', 'url', 'tel', 'password', 'number'].includes(element.type);
        if (element.readOnly || (!editableInput && element.localName !== 'textarea')) {
            return 'The element must be an editable text field.';
        }
        element.value = value;
    }
    element.dispatchEvent(new Event('input', { bubbles: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
}
