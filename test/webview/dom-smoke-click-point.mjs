export async function domSmokeClickPoint(client, selector, options = {}) {
  const { result: global } = await client.send('Runtime.evaluate', { expression: 'globalThis' });
  try {
    const reply = await client.send('Runtime.callFunctionOn', {
      objectId: global.objectId,
      functionDeclaration: function (targetSelector, { scroll, requireHit, label, trimMenuPrefix }) {
        const target = label === undefined
          ? document.querySelector(targetSelector)
          : Array.from(document.querySelectorAll(targetSelector)).find((element) => {
            const text = element.textContent;
            return (trimMenuPrefix ? text.replace(/^[✓⌖ ]+/u, '') : text) === label;
          });
        if (!target) throw new Error('Missing click target');
        if (scroll) target.scrollIntoView(scroll);
        const rect = target.getBoundingClientRect();
        const x = rect.x + rect.width / 2;
        const y = rect.y + rect.height / 2;
        if (requireHit) {
          if (rect.width <= 0 || rect.height <= 0 || target.closest('[hidden],[inert]')) {
            throw new Error('Hidden target');
          }
          if (!target.contains(document.elementFromPoint(x, y))) throw new Error('Occluded target');
        }
        return { x, y };
      }.toString(),
      arguments: [{ value: selector }, { value: options }],
      returnByValue: true,
    });
    if (reply.exceptionDetails) throw new Error(reply.result?.description ?? reply.exceptionDetails.text);
    return reply.result.value;
  } finally {
    await client.send('Runtime.releaseObject', { objectId: global.objectId });
  }
}
